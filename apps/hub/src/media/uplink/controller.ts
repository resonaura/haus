/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  Post,
  Param,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { isValidMediaSafeId } from '@haus/core/media';
import { AuthGuard } from '../../auth/auth.guard.js';
import { ServesCapability } from '../../capabilities/guard.js';
import { actorFromMediaRequest, mapMediaServiceError } from '../media-http.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from '../media.service.js';
import { NativeUplinkService } from './service.js';

@ServesCapability('media.systemAudioCapture')
@UseGuards(AuthGuard)
@Controller('api/media/routes')
export class NativeUplinkController {
  constructor(
    @Inject(HUB_MEDIA_SERVICE) private readonly media: HubMediaService,
    @Inject(NativeUplinkService) private readonly uplinks: NativeUplinkService,
  ) {}

  @Post(':routeId/uplink')
  issue(
    @Req() req: FastifyRequest,
    @Param('routeId') routeId: string,
    @Body() body?: { sampleRate?: unknown; channels?: unknown },
  ) {
    if (
      !isValidMediaSafeId(routeId) ||
      typeof body?.sampleRate !== 'number' ||
      typeof body.channels !== 'number'
    ) {
      throw new BadRequestException({ error: 'invalid_native_media_admission' });
    }
    try {
      const { actor, sessionId } = actorFromMediaRequest(req, this.media);
      return this.uplinks.issue({
        routeId,
        actor,
        clientSessionId: sessionId,
        sampleRate: body.sampleRate,
        channels: body.channels,
        socket: req.raw.socket,
      });
    } catch (error) {
      mapMediaServiceError(error);
    }
  }
}
