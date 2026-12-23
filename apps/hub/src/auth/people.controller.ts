/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import type { ClientSession } from '@haus/core/auth';
import { AuthGuard } from './auth.guard.js';
import { isPersonRole, type PersonRole } from './people.js';
import { HubAuthService } from './service.js';
import { HUB_AUTH_SERVICE } from './tokens.js';

type SignedInRequest = FastifyRequest & { readonly session?: ClientSession };

/** Long enough to walk over with the phone, and no longer. */
const INVITATION_MS = 5 * 60_000;

@ApiTags('People')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/auth/people')
export class PeopleController {
  constructor(@Inject(HUB_AUTH_SERVICE) private readonly auth: HubAuthService) {}

  @Get()
  @ApiOperation({ summary: 'List the apps that are signed in to this home' })
  list(@Req() request: SignedInRequest) {
    const { sessionId } = administrator(request);
    return {
      people: this.auth.people.list().map((person) => ({
        ...person,
        self: person.sessionId === sessionId,
      })),
    };
  }

  @Post('invitations')
  @ApiOperation({ summary: 'Open the home once for somebody, with a role' })
  invite(@Req() request: SignedInRequest, @Body() body: { role?: unknown }) {
    administrator(request);
    const role = personRole(body?.role);
    const offer = this.auth.createChallenge({ ttlMs: INVITATION_MS });
    this.auth.people.invite(offer.sessionId, role);
    return {
      sessionId: offer.sessionId,
      code: offer.challengeCode,
      homeId: offer.hub.homeId,
      expiresAt: offer.expiresAt,
      role,
    };
  }

  @Delete('invitations/:id')
  @ApiOperation({ summary: 'Take an invitation back' })
  cancel(@Req() request: SignedInRequest, @Param('id') id: string) {
    administrator(request);
    // Only what was opened here. Other devices wait for a code of their own.
    if (!this.auth.people.roleOf(id))
      throw new NotFoundException({ error: 'invitation_not_found' });
    this.auth.pairing.cancelSession(id);
    return { cancelled: true };
  }

  @Post(':sessionId/role')
  @HttpCode(200)
  @ApiOperation({ summary: 'Change what a signed-in app may do' })
  async setRole(
    @Req() request: SignedInRequest,
    @Param('sessionId') sessionId: string,
    @Body() body: { role?: unknown },
  ) {
    administrator(request);
    const role = personRole(body?.role);
    await answered(this.auth.people.setRole(sessionId, role));
    return { sessionId, role };
  }

  @Delete(':sessionId')
  @ApiOperation({ summary: 'Sign an app out of this home' })
  async remove(@Req() request: SignedInRequest, @Param('sessionId') sessionId: string) {
    administrator(request);
    await answered(this.auth.people.remove(sessionId));
    return { removed: true, sessionId };
  }
}

function administrator({ session }: SignedInRequest): ClientSession {
  if (session?.clientRole !== 'admin') throw new ForbiddenException({ error: 'admin_required' });
  return session;
}

function personRole(value: unknown): PersonRole {
  if (!isPersonRole(value)) throw new BadRequestException({ error: 'invalid_role' });
  return value;
}

async function answered(work: Promise<void>): Promise<void> {
  try {
    await work;
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'session_not_found') throw new NotFoundException({ error: code });
    if (code === 'last_administrator') throw new ConflictException({ error: code });
    throw error;
  }
}
