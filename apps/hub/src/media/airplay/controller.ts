/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/auth.guard.js';
import { ServesCapability } from '../../capabilities/guard.js';
import { actorFromMediaRequest, mapMediaServiceError } from '../media-http.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from '../media.service.js';

@ApiTags('Media')
@ApiBearerAuth('bearer')
@ServesCapability('media.airplay.sender')
@UseGuards(AuthGuard)
@Controller('api/media/airplay')
export class MediaAirPlayPairingController {
  constructor(
    @Optional()
    @Inject(HUB_MEDIA_SERVICE)
    private readonly mediaService?: HubMediaService,
  ) {}

  private requireService(): HubMediaService {
    if (!this.mediaService) {
      throw new HttpException(
        { error: 'media_service_unavailable' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.mediaService;
  }

  @ApiOperation({
    summary: 'Start interactive AirPlay 2 / Apple TV PIN pairing (displays 4-digit PIN on TV)',
  })
  @HttpCode(200)
  @Post('pair/start')
  async startPairing(
    @Req() req: object,
    @Body() body?: { deviceId?: string; host?: string; port?: number },
  ) {
    const service = this.requireService();
    const { actor } = actorFromMediaRequest(req, service);
    const deviceId = typeof body?.deviceId === 'string' ? body.deviceId.trim() : undefined;
    const host = typeof body?.host === 'string' ? body.host.trim() : undefined;
    const port =
      typeof body?.port === 'number' &&
      Number.isInteger(body.port) &&
      body.port > 0 &&
      body.port <= 65535
        ? body.port
        : undefined;
    if (!deviceId && !host) {
      throw new BadRequestException({ error: 'invalid_airplay_pairing_target' });
    }
    try {
      service.syncHomeAndDiscoveryInventory();
      return await service.airplayPairing.authorizeAndStartPairing({
        actor,
        authoritativeHomeId: service.getAuthoritativeHomeId(),
        devices: service.listReconciledDevices(),
        deviceId,
        host,
        port,
      });
    } catch (err: unknown) {
      mapMediaServiceError(err);
    }
  }

  @ApiOperation({
    summary: 'Confirm AirPlay 2 / Apple TV pairing with the 4-digit PIN shown on screen',
  })
  @HttpCode(200)
  @Post('pair/confirm')
  async confirmPairing(@Req() req: object, @Body() body?: { sessionId?: string; pin?: string }) {
    const service = this.requireService();
    const { actor } = actorFromMediaRequest(req, service);
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
    if (!sessionId || !pin || pin.length > 32) {
      throw new BadRequestException({ error: 'invalid_airplay_pairing_pin' });
    }
    try {
      return await service.airplayPairing.authorizeAndConfirmPairing({
        actor,
        authoritativeHomeId: service.getAuthoritativeHomeId(),
        sessionId,
        pin,
      });
    } catch (err: unknown) {
      mapMediaServiceError(err);
    }
  }

  @ApiOperation({ summary: 'Cancel an active AirPlay 2 / Apple TV PIN pairing session' })
  @HttpCode(200)
  @Post('pair/cancel')
  async cancelPairing(@Req() req: object, @Body() body?: { sessionId?: string }) {
    const service = this.requireService();
    const { actor } = actorFromMediaRequest(req, service);
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!sessionId) throw new BadRequestException({ error: 'invalid_airplay_pairing_session' });
    try {
      return await service.airplayPairing.authorizeAndCancelPairing({
        actor,
        authoritativeHomeId: service.getAuthoritativeHomeId(),
        sessionId,
      });
    } catch (err: unknown) {
      mapMediaServiceError(err);
    }
  }
}
