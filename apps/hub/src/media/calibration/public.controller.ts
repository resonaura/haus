/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  isValidMediaSafeId,
  type CalibrationCaptureMode,
  type CalibrationMicrophoneCapabilities,
} from '@haus/core/media';
import type { GccPhatMeasurementResult } from '@haus/media';
import { HUB_AUTH_SERVICE } from '../../auth/tokens.js';
import type { HubAuthService } from '../../auth/service.js';
import { HubConnectionSecurity } from '../../http/security.js';
import {
  encodePcmFloat32ToWavBuffer,
  generateSafeRoleChimePcm,
} from '../outputs/multi-output-router.js';
import { renderCalibrationBrowserHtml } from './browser.js';
import { HubCalibrationService } from './service.js';
import type { CalibrationSessionCoordinator, VerificationArrivalSample } from './session.js';
import { ServesCapability } from '../../capabilities/guard.js';

function extractBearer(req: object): string {
  const headers = (req as { headers?: Record<string, string | string[] | undefined> }).headers;
  const auth = headers?.authorization ?? headers?.Authorization;
  const raw = Array.isArray(auth) ? auth[0] : auth;
  if (!raw || !raw.toLowerCase().startsWith('bearer ')) return '';
  return raw.slice(7).trim();
}

const RATE_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 120;

/**
 * Isolated controller for QR-scanned mobile browser and mobile app calibration clients.
 * Enforces one-time QR token claim, bound participant credentials, rate limiting, framing
 * protection, and strict isolation from general Hub APIs.
 */
@ApiTags('Media Calibration Session')
@ServesCapability('media.audio.calibration')
@Controller('api/media/calibration')
export class MediaCalibrationPublicController {
  private readonly rateWindowBySession = new Map<
    string,
    { windowStartMs: number; count: number }
  >();

  constructor(
    @Optional()
    @Inject(HubCalibrationService)
    private readonly calibrationService?: HubCalibrationService,
    @Optional() @Inject(HUB_AUTH_SERVICE) private readonly authService?: HubAuthService,
    @Optional()
    @Inject(HubConnectionSecurity)
    private readonly connectionSecurity?: HubConnectionSecurity,
  ) {}

  private requireCoordinator(): CalibrationSessionCoordinator {
    if (!this.calibrationService)
      throw new NotFoundException({ error: 'calibration_service_unavailable' });
    return this.calibrationService.coordinator;
  }

  private enforceRateLimit(sessionId: string): void {
    const now = Date.now();
    const bucket = this.rateWindowBySession.get(sessionId);
    if (!bucket || now - bucket.windowStartMs >= RATE_WINDOW_MS) {
      this.rateWindowBySession.set(sessionId, { windowStartMs: now, count: 1 });
      return;
    }
    bucket.count += 1;
    if (bucket.count > MAX_REQUESTS_PER_WINDOW) {
      throw new HttpException(
        { error: 'calibration_rate_limit_exceeded' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async verifySessionAccess(req: object, sessionId: string): Promise<void> {
    if (!isValidMediaSafeId(sessionId))
      throw new BadRequestException({ error: 'invalid_session_id' });
    this.enforceRateLimit(sessionId);
    const token = extractBearer(req);
    const coord = this.requireCoordinator();
    if (token && coord.validateScopedToken(sessionId, token)) return;
    if (token && this.authService) {
      try {
        const session = this.authService.verifyToken(token);
        if (session) return;
      } catch {
        // Fall through to unauthorized
      }
    }
    throw new UnauthorizedException({ error: 'invalid_or_expired_calibration_token' });
  }

  @Get('cert.pem')
  @Header('Content-Type', 'application/x-pem-file')
  @Header('Content-Disposition', 'attachment; filename="haus-hub-local.pem"')
  @Header('Cache-Control', 'no-store')
  downloadLocalHttpsCert(): string {
    const info = this.connectionSecurity?.browserHttps();
    if (!info?.certPem) {
      throw new NotFoundException({ error: 'local_https_certificate_unavailable' });
    }
    return info.certPem;
  }

  @Get('test-tone.wav')
  @Header('Content-Type', 'audio/wav')
  @Header('Cache-Control', 'public, max-age=60')
  serveSafeTestChimeWav(
    @Query('role') role?: string,
    @Query('level') level?: string,
  ): StreamableFile {
    const safeRole = typeof role === 'string' && /^[A-Z0-9]{1,6}$/.test(role) ? role : 'MONO';
    const parsedLevel = Number(level);
    const levelDbfs = Number.isFinite(parsedLevel) ? parsedLevel : -24;
    const { pcm } = generateSafeRoleChimePcm({
      role: safeRole,
      levelDbfs,
      durationMs: 420,
      tailSilenceMs: 120,
      channels: 2,
    });
    return new StreamableFile(encodePcmFloat32ToWavBuffer(pcm, 48_000, 2));
  }

  @Get('web/:sessionId')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Frame-Options', 'DENY')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none';",
  )
  serveCalibrationWebApp(@Param('sessionId') sessionId: string): string {
    if (!isValidMediaSafeId(sessionId))
      throw new BadRequestException({ error: 'invalid_session_id' });
    const snap = this.requireCoordinator().getSnapshot(sessionId);
    if (!snap) throw new NotFoundException({ error: 'calibration_session_not_found' });
    return renderCalibrationBrowserHtml(sessionId);
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/claim')
  claimSession(
    @Req() req: object,
    @Param('sessionId') sessionId: string,
    @Body() body?: { clientKind?: string; deviceLabel?: string },
  ) {
    if (!isValidMediaSafeId(sessionId))
      throw new BadRequestException({ error: 'invalid_session_id' });
    this.enforceRateLimit(sessionId);
    const token = extractBearer(req);
    try {
      return this.requireCoordinator().claimParticipant(sessionId, token, body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'claim_failed';
      if (msg === 'calibration_session_already_claimed') {
        throw new ConflictException({ error: msg });
      }
      if (msg === 'invalid_or_expired_calibration_token' || msg === 'calibration_session_expired') {
        throw new UnauthorizedException({ error: msg });
      }
      if (msg === 'calibration_session_not_found') {
        throw new NotFoundException({ error: msg });
      }
      throw new BadRequestException({ error: msg });
    }
  }

  @Get('sessions/:sessionId')
  async getSession(@Req() req: object, @Param('sessionId') sessionId: string) {
    await this.verifySessionAccess(req, sessionId);
    const snap = this.requireCoordinator().getSnapshot(sessionId);
    if (!snap) throw new NotFoundException({ error: 'calibration_session_not_found' });
    return snap;
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/connect-mic')
  async connectMic(
    @Req() req: object,
    @Param('sessionId') sessionId: string,
    @Body()
    body?: {
      micLabel?: string;
      captureMode?: CalibrationCaptureMode;
      capabilities?: CalibrationMicrophoneCapabilities;
    },
  ) {
    await this.verifySessionAccess(req, sessionId);
    if (!body?.capabilities) throw new BadRequestException({ error: 'missing_mic_capabilities' });
    return this.requireCoordinator().connectMicrophone(sessionId, {
      micLabel: body.micLabel ?? 'Microphone',
      captureMode: body.captureMode,
      capabilities: body.capabilities,
    });
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/ambient')
  async reportAmbient(
    @Req() req: object,
    @Param('sessionId') sessionId: string,
    @Body() body?: { rmsDbfs?: number; acceptable?: boolean; reason?: string },
  ) {
    await this.verifySessionAccess(req, sessionId);
    if (typeof body?.rmsDbfs !== 'number' || !Number.isFinite(body.rmsDbfs)) {
      throw new BadRequestException({ error: 'invalid_ambient_noise' });
    }
    return this.requireCoordinator().reportAmbientNoise(sessionId, {
      rmsDbfs: body.rmsDbfs,
      acceptable: Boolean(body.acceptable),
      reason: body.reason,
    });
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/probe')
  async triggerProbe(
    @Req() req: object,
    @Param('sessionId') sessionId: string,
    @Body() body?: { speakerIndex?: number },
  ) {
    await this.verifySessionAccess(req, sessionId);
    return this.requireCoordinator().triggerSpeakerProbe(
      sessionId,
      typeof body?.speakerIndex === 'number' ? Math.round(body.speakerIndex) : 0,
    );
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/measurement')
  async submitMeasurement(
    @Req() req: object,
    @Param('sessionId') sessionId: string,
    @Body() body?: { endpointId?: string; measurement?: GccPhatMeasurementResult },
  ) {
    await this.verifySessionAccess(req, sessionId);
    if (!body?.endpointId || !body.measurement) {
      throw new BadRequestException({ error: 'invalid_measurement_payload' });
    }
    return this.requireCoordinator().recordClientTrialMeasurement(sessionId, {
      endpointId: body.endpointId,
      measurement: body.measurement,
    });
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/apply')
  async applyCalibration(@Req() req: object, @Param('sessionId') sessionId: string) {
    await this.verifySessionAccess(req, sessionId);
    return this.requireCoordinator().applyComputedCompensation(sessionId);
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/finalize')
  async finalizeSession(
    @Req() req: object,
    @Param('sessionId') sessionId: string,
    @Body()
    body?: {
      verificationResidualMs?: number;
      verificationArrivals?: VerificationArrivalSample[];
    },
  ) {
    await this.verifySessionAccess(req, sessionId);
    return this.requireCoordinator().finalizeAndApply(sessionId, {
      verificationResidualMs: body?.verificationResidualMs,
      verificationArrivals: body?.verificationArrivals,
    });
  }

  @HttpCode(200)
  @Post('sessions/:sessionId/cancel')
  async cancelSession(
    @Req() req: object,
    @Param('sessionId') sessionId: string,
    @Body() body?: { reason?: string },
  ) {
    await this.verifySessionAccess(req, sessionId);
    const snap = this.requireCoordinator().cancelSession(sessionId, body?.reason);
    if (!snap) throw new NotFoundException({ error: 'calibration_session_not_found' });
    return snap;
  }
}
