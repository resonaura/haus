/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  Controller,
  Post,
  Get,
  Body,
  Headers,
  Req,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { ClientSession } from '@haus/core/auth';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { HubAuthService } from './service.js';
import { HUB_AUTH_SERVICE } from './tokens.js';
import { HubWebSessionService } from './web-session.js';
import { HubConnectionSecurity } from '../http/security.js';
import { HUB_CAPABILITIES, type HubCapabilitySource } from '../capabilities/tokens.js';
import {
  ChallengeRequestDto,
  ConfirmChallengeRequestDto,
  PairRequestDto,
  ResumeRequestDto,
  RefreshRequestDto,
  LogoutRequestDto,
} from './auth.dto.js';

function extractBearer(header?: string): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+([a-zA-Z0-9_-]+)$/.exec(header);
  return match ? match[1] : undefined;
}

@ApiTags('Authentication')
@Controller('api/auth')
export class AuthController {
  constructor(
    @Optional()
    @Inject(HUB_AUTH_SERVICE)
    private readonly authService?: HubAuthService,
    @Optional() private readonly connectionSecurity?: HubConnectionSecurity,
    @Optional() private readonly webSessions?: HubWebSessionService,
    @Optional()
    @Inject(HUB_CAPABILITIES)
    private readonly capabilities?: HubCapabilitySource,
  ) {}

  private async resolveCaller(
    req?: FastifyRequest,
    authHeader?: string,
  ): Promise<ClientSession | undefined> {
    const service = this.requireService();
    const token = extractBearer(authHeader);
    if (token) return (await service.authenticate(token)) ?? undefined;
    if (!authHeader && req && this.webSessions) {
      return this.webSessions.authenticateHttpRequest(req) ?? undefined;
    }
    return undefined;
  }

  private requireService(): HubAuthService {
    if (!this.authService) {
      throw new HttpException(
        { error: 'auth_service_unavailable' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.authService;
  }

  @ApiOperation({ summary: 'Retrieve Hub identity for standalone onboarding verification' })
  @ApiResponse({ status: 200, description: 'Hub identity' })
  @Get('identity')
  identity() {
    const service = this.requireService();
    const manifest = this.capabilities?.manifest();
    return {
      hub: service.getIdentity(),
      securityUpgrade: this.connectionSecurity?.offer(),
      // Revision only: the manifest itself is served to authenticated clients (Phase 78 §50.1).
      ...(manifest
        ? {
            capabilities: {
              schema: manifest.schema,
              schemaVersion: manifest.schemaVersion,
              revision: manifest.revision,
            },
          }
        : {}),
    };
  }

  @ApiOperation({ summary: 'Initiate standalone pairing challenge session' })
  @ApiResponse({ status: 201, description: 'Pairing challenge offer created' })
  @Post('challenge')
  async challenge(
    @Body() body: ChallengeRequestDto,
    @Headers('authorization') authHeader?: string,
    @Req() req?: FastifyRequest,
  ) {
    const service = this.requireService();
    const caller = await this.resolveCaller(req, authHeader);
    try {
      return service.openChallenge(
        { challengeCode: body?.challengeCode, ttlMs: body?.ttlMs },
        caller,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'invalid_pairing_code';
      throw new HttpException({ error: msg }, HttpStatus.BAD_REQUEST);
    }
  }

  @ApiOperation({ summary: 'Confirm client challenge code and issue pairing grant' })
  @ApiResponse({ status: 201, description: 'Pairing grant issued' })
  @Post('confirm')
  confirm(@Body() body: ConfirmChallengeRequestDto) {
    if (!body?.sessionId || !body?.client || !body?.challengeCode) {
      throw new HttpException({ error: 'invalid_request_payload' }, HttpStatus.BAD_REQUEST);
    }
    const service = this.requireService();
    try {
      const grant = service.confirmChallenge({
        sessionId: body.sessionId,
        client: body.client,
        challengeCode: body.challengeCode,
        expectedHomeId: body.expectedHomeId,
      });
      return { grant };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'pairing_rejected';
      const status =
        msg === 'wrong_home' || msg === 'spoofed_hub'
          ? HttpStatus.FORBIDDEN
          : HttpStatus.UNAUTHORIZED;
      throw new HttpException({ error: msg }, status);
    }
  }

  @ApiOperation({ summary: 'Exchange pairing grant for client session credentials' })
  @ApiResponse({ status: 200, description: 'Client session successfully established' })
  @ApiResponse({ status: 400, description: 'Invalid grant or request payload' })
  @ApiResponse({ status: 401, description: 'Grant expired, revoked or verification failed' })
  @Post('pair')
  async pair(@Body() body: PairRequestDto) {
    if (!body?.grant) {
      throw new HttpException({ error: 'invalid_request_payload' }, HttpStatus.BAD_REQUEST);
    }
    const service = this.requireService();
    try {
      const paired = await service.pair(body.grant);
      const cluster = service.getAuthenticatedClusterInfo?.();
      return cluster ? { ...paired, cluster } : paired;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'invalid_grant';
      throw new HttpException({ error: msg }, HttpStatus.UNAUTHORIZED);
    }
  }

  @ApiOperation({ summary: 'Resume established client session with bearer token' })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 200, description: 'Session is active' })
  @ApiResponse({ status: 401, description: 'Session expired or invalid credentials' })
  @Post('resume')
  async resume(@Body() body: ResumeRequestDto, @Headers('authorization') authHeader?: string) {
    const token = extractBearer(authHeader);
    if (!token || !body?.sessionId) {
      throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
    }
    const service = this.requireService();
    const result = await service.resume(body.sessionId, token);
    if (result.status === 'active' && result.session) {
      const cluster = service.getAuthenticatedClusterInfo?.();
      return {
        status: 'active',
        session: result.session,
        ...(cluster ? { cluster } : {}),
      };
    }
    throw new HttpException(
      { error: result.error ?? 'invalid_credentials' },
      HttpStatus.UNAUTHORIZED,
    );
  }

  @ApiOperation({ summary: 'Refresh client session bearer token' })
  @ApiResponse({ status: 200, description: 'Session renewed with fresh credentials' })
  @ApiResponse({ status: 400, description: 'Missing sessionId or refreshToken' })
  @ApiResponse({ status: 401, description: 'Reauth required or invalid refresh token' })
  @Post('refresh')
  async refresh(@Body() body: RefreshRequestDto) {
    if (!body?.sessionId || !body?.refreshToken) {
      throw new HttpException({ error: 'invalid_request_payload' }, HttpStatus.BAD_REQUEST);
    }
    const service = this.requireService();
    const result = await service.refresh(body.sessionId, body.refreshToken);
    if (result.status === 'renewed' && result.credentials) {
      return { status: 'renewed', credentials: result.credentials };
    }
    throw new HttpException({ error: result.error ?? 'reauth_required' }, HttpStatus.UNAUTHORIZED);
  }

  @ApiOperation({ summary: 'Terminate active client session (logout)' })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 200, description: 'Session logged out' })
  @Post('logout')
  async logout(@Body() body: LogoutRequestDto, @Headers('authorization') authHeader?: string) {
    const token = extractBearer(authHeader);
    let sessionId = body?.sessionId;

    if (!sessionId && !token) {
      return { status: 'logged_out' };
    }

    const service = this.requireService();
    if (!sessionId && token) {
      const session = await service.authenticate(token);
      sessionId = session?.sessionId;
    }

    if (sessionId) {
      await service.logout(sessionId, token);
    }

    return { status: 'logged_out' };
  }

  @ApiOperation({ summary: 'Query authenticated client session details' })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 200, description: 'Session details' })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @Get('session')
  async session(@Headers('authorization') authHeader?: string, @Req() req?: FastifyRequest) {
    const service = this.requireService();
    const token = extractBearer(authHeader);
    let session: ClientSession | undefined;
    if (token) {
      session = await service.authenticate(token);
      if (!session) {
        throw new HttpException({ error: 'invalid_credentials' }, HttpStatus.UNAUTHORIZED);
      }
    } else if (!authHeader && req && this.webSessions) {
      session = this.webSessions.authenticateHttpRequest(req) ?? undefined;
    }
    if (!session) {
      throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
    }
    const view = await service.getSession(session.sessionId);
    const cluster = service.getAuthenticatedClusterInfo();
    return { session: view, ...(cluster ? { cluster } : {}) };
  }

  @ApiOperation({ summary: 'List pending pairing challenges for connected admin devices' })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 200, description: 'List of pending pairing requests' })
  @Get('pairing-requests')
  async pairingRequests(
    @Headers('authorization') authHeader?: string,
    @Req() req?: FastifyRequest,
  ) {
    const service = this.requireService();
    const session = await this.resolveCaller(req, authHeader);
    if (!session && !authHeader) {
      throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
    }
    if (!session || session.clientRole !== 'admin') {
      throw new HttpException({ error: 'admin_required' }, HttpStatus.FORBIDDEN);
    }
    return { requests: service.listPendingPairings() };
  }

  @ApiOperation({ summary: 'Dismiss a pending pairing challenge' })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 200, description: 'Pairing challenge dismissed' })
  @Post('pairing-requests/dismiss')
  async dismissPairingRequest(
    @Body() body: { sessionId?: string },
    @Headers('authorization') authHeader?: string,
    @Req() req?: FastifyRequest,
  ) {
    const service = this.requireService();
    const session = await this.resolveCaller(req, authHeader);
    if (!session && !authHeader) {
      throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
    }
    if (!session || session.clientRole !== 'admin') {
      throw new HttpException({ error: 'admin_required' }, HttpStatus.FORBIDDEN);
    }
    if (!body?.sessionId) {
      throw new HttpException({ error: 'missing_session_id' }, HttpStatus.BAD_REQUEST);
    }
    service.dismissPendingPairing(body.sessionId);
    return { dismissed: true };
  }
}
