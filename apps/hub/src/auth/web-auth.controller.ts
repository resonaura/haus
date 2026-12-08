/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { HubWebSessionService } from './web-session.js';

export class WebCompletePairingDto {
  @ApiProperty({ description: 'Pairing session identifier from /api/web/auth/challenge' })
  @IsOptional()
  @IsString()
  pairingSessionId?: string;

  @ApiProperty({
    description: 'One-time pairing code displayed on an admin device',
    required: false,
  })
  @IsOptional()
  @IsString()
  challengeCode?: string;

  @ApiProperty({ description: 'Optional friendly browser label', required: false })
  @IsOptional()
  @IsString()
  clientName?: string;
}

function applyNoStoreHeaders(reply: FastifyReply): void {
  reply.header('Cache-Control', 'no-store');
  reply.header('Pragma', 'no-cache');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
}

@ApiTags('Authentication')
@Controller('api/web/auth')
export class WebAuthController {
  constructor(private readonly webSessions: HubWebSessionService) {}

  @Get('status')
  @ApiOperation({ summary: 'Check Hub web session status and active pairing state' })
  async status(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    applyNoStoreHeaders(reply);
    return this.webSessions.getStatus(req, reply);
  }

  @Post('challenge')
  @ApiOperation({ summary: 'Start session-bound web client pairing challenge' })
  challenge(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    applyNoStoreHeaders(reply);
    return this.webSessions.startPairing(req, reply);
  }

  @Post('complete')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify pairing code and bind HttpOnly browser session cookie' })
  async complete(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: WebCompletePairingDto,
  ) {
    applyNoStoreHeaders(reply);
    return this.webSessions.completePairing(req, reply, body ?? {});
  }

  @Post('cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an active web pairing challenge' })
  cancel(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    applyNoStoreHeaders(reply);
    return this.webSessions.cancelPairing(req, reply);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate web session token inside HttpOnly cookie' })
  async refresh(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    applyNoStoreHeaders(reply);
    return this.webSessions.refreshSession(req, reply);
  }

  @Post('logout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke active browser session and clear HttpOnly cookies' })
  async logout(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    applyNoStoreHeaders(reply);
    return this.webSessions.logout(req, reply);
  }

  @Post('live-ticket')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mint single-use short-lived WebSocket ticket for /api/live' })
  liveTicket(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    applyNoStoreHeaders(reply);
    return this.webSessions.issueLiveTicket(req);
  }
}
