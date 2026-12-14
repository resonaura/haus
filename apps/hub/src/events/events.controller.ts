/*
 * Haus — A thoughtful home
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Readable } from 'node:stream';
import { AuthGuard } from '../auth/auth.guard.js';
import { ServesCapability } from '../capabilities/guard.js';
import { EVENTS_SERVICE } from './tokens.js';
import type { EventsService, MediaResult } from './types.js';
import { CalendarQueryDto, EventFrameQueryDto, EventsQueryDto } from './events.dto.js';

@ApiTags('Events')
@ApiBearerAuth('bearer')
@ServesCapability('camera.recording')
@UseGuards(AuthGuard)
@Controller()
export class EventsController {
  constructor(@Inject(EVENTS_SERVICE) private readonly eventsService: EventsService) {}

  @Get('api/events')
  @ApiOperation({
    summary: 'Query recording events timeline with pagination and availability bounds',
  })
  async listEvents(@Query() query: EventsQueryDto) {
    return this.eventsService.list({
      cameraId: query.camera_id,
      from: query.from ?? 0,
      to: query.to ?? Date.now() + 60000,
      limit: query.limit ?? 60,
      direction: query.direction ?? 'older',
      kind: query.kind,
      personId: query.person_id,
      status: query.status,
      cursor: query.cursor,
    });
  }

  @Get('api/events/calendar')
  @ApiOperation({
    summary: 'Retrieve calendar summary of recorded days for camera within boundaries',
  })
  async calendar(@Query() query: CalendarQueryDto) {
    const boundaries = query.boundaries.split(',').map(Number);
    if (
      boundaries.length < 2 ||
      boundaries.length > 32 ||
      boundaries.some(
        (at, index) =>
          !Number.isSafeInteger(at) ||
          at < 0 ||
          (index > 0 && (at <= boundaries[index - 1] || at - boundaries[index - 1] > 48 * 3600000)),
      )
    ) {
      throw new BadRequestException({ error: 'invalid_calendar' });
    }
    return this.eventsService.recordedDays(query.camera_id, boundaries);
  }

  @Get('api/events/:id')
  @ApiOperation({ summary: 'Get recording event metadata' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async getEvent(@Param('id') id: string) {
    const event = await this.eventsService.get(id);
    if (!event) {
      throw new NotFoundException({ error: 'event_not_found' });
    }
    return event;
  }

  @Get('api/events/:id/map')
  @ApiOperation({
    summary: 'Get spatial object map, trajectories, exact frames and bounding boxes for an event',
  })
  @ApiParam({ name: 'id', description: 'Event UUID' })
  async getEventMap(@Param('id') id: string) {
    const map = await this.eventsService.getMap?.(id);
    if (!map) {
      throw new NotFoundException({ error: 'event_not_found' });
    }
    return map;
  }

  @Get('api/events/:id/frame')
  @ApiOperation({ summary: 'Extract an exact JPEG video frame for a recorded event detection' })
  @ApiParam({ name: 'id', description: 'Event UUID' })
  async getEventFrame(
    @Param('id') id: string,
    @Query() query: EventFrameQueryDto,
    @Res() res: FastifyReply,
  ) {
    if (!this.eventsService.getFrame) {
      throw new NotFoundException({ error: 'frame_not_found' });
    }
    const result = await this.eventsService.getFrame(id, {
      offsetMs: query.offset_ms,
      frameIndex: query.frame_index,
      width: query.width,
    });
    return this.sendMediaResult(result, res);
  }

  @Get('api/events/:id/source')
  @ApiOperation({ summary: 'Get cluster source metadata for event' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async getEventSource(@Param('id') id: string) {
    const source = await this.eventsService.getSource(id);
    return { source };
  }

  @Get('api/events/:id/thumbnail')
  @ApiOperation({ summary: 'Get JPEG thumbnail image for event' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async getThumbnail(
    @Param('id') id: string,
    @Headers('range') rangeHeader: string | undefined,
    @Res() res: FastifyReply,
  ) {
    const result = await this.eventsService.getMedia(id, 'thumbnail', rangeHeader);
    return this.sendMediaResult(result, res);
  }

  @Get('api/events/:id/video')
  @ApiOperation({ summary: 'Stream MP4 video playback for event with byte-range seeks' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async getVideo(
    @Param('id') id: string,
    @Headers('range') rangeHeader: string | undefined,
    @Res() res: FastifyReply,
  ) {
    const result = await this.eventsService.getMedia(id, 'video', rangeHeader);
    return this.sendMediaResult(result, res);
  }

  @Get('api/events/:id/original')
  @ApiOperation({ summary: 'Stream original unmodified MP4 video recording for event' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async getOriginal(
    @Param('id') id: string,
    @Headers('range') rangeHeader: string | undefined,
    @Res() res: FastifyReply,
  ) {
    const result = await this.eventsService.getMedia(id, 'original', rangeHeader);
    return this.sendMediaResult(result, res);
  }

  @Get('api/events/:id/prepare')
  @ApiOperation({ summary: 'Check playback preparation for event' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async getPrepare(
    @Param('id') id: string,
    @Headers('x-haus-async-prepare') asyncHeader: string | undefined,
    @Headers('x-haus-compatibility-repair') repairHeader: string | undefined,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await this.eventsService.prepare(id, 20, {
      async: asyncHeader === '1',
      forceCompatibility: repairHeader === '1',
    });
    return this.respondPreparation(result, asyncHeader === '1', res);
  }

  @Post('api/events/:id/prepare')
  @HttpCode(200)
  @ApiOperation({ summary: 'Trigger playback preparation for event' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async postPrepare(
    @Param('id') id: string,
    @Headers('x-haus-async-prepare') asyncHeader: string | undefined,
    @Headers('x-haus-compatibility-repair') repairHeader: string | undefined,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await this.eventsService.prepare(id, 20, {
      async: asyncHeader === '1',
      forceCompatibility: repairHeader === '1',
    });
    return this.respondPreparation(result, asyncHeader === '1', res);
  }

  @Get('api/events/:id/prepare-next')
  @ApiOperation({ summary: 'Check background preparation for sequential event playback' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async getPrepareNext(
    @Param('id') id: string,
    @Headers('x-haus-async-prepare') asyncHeader: string | undefined,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await this.eventsService.prepare(id, 0, {
      async: asyncHeader === '1',
    });
    return this.respondPreparation(result, asyncHeader === '1', res);
  }

  @Post('api/events/:id/prepare-next')
  @HttpCode(200)
  @ApiOperation({ summary: 'Pre-warm background preparation for sequential event playback' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async postPrepareNext(
    @Param('id') id: string,
    @Headers('x-haus-async-prepare') asyncHeader: string | undefined,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await this.eventsService.prepare(id, 0, {
      async: asyncHeader === '1',
    });
    return this.respondPreparation(result, asyncHeader === '1', res);
  }

  @Post('api/events/:id/repair')
  @HttpCode(200)
  @ApiOperation({ summary: 'Repair fragmented or timestamp-skewed event recording' })
  @ApiParam({
    name: 'id',
    description: 'Event UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  async repair(
    @Param('id') id: string,
    @Headers('x-haus-async-prepare') asyncHeader: string | undefined,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await (asyncHeader === '1'
      ? this.eventsService.repair(id, { async: true })
      : this.eventsService.repair(id));
    return this.respondPreparation(result, asyncHeader === '1', res);
  }

  private respondPreparation(result: unknown, asyncPrepare: boolean, res: FastifyReply) {
    if (
      asyncPrepare &&
      typeof result === 'object' &&
      result !== null &&
      'state' in result &&
      (result.state === 'preparing' || result.state === 'busy')
    ) {
      res.code(202);
    }
    return result;
  }

  private async sendMediaResult(result: MediaResult, res: FastifyReply) {
    if (result.status === 404) {
      throw new NotFoundException({ error: result.error ?? 'media_not_found' });
    }
    if (result.status === 409) {
      throw new ConflictException({ error: result.error ?? 'video_not_ready' });
    }
    if (result.status === 416) {
      res.header('Content-Range', `bytes */${result.size ?? 0}`);
      return res.code(416).send();
    }
    if (result.status === 503) {
      throw new ServiceUnavailableException({ error: result.error ?? 'media_unavailable' });
    }

    res.header('Content-Type', result.mime);
    res.header('Accept-Ranges', 'bytes');
    res.header('X-Content-Type-Options', 'nosniff');
    res.header('Cache-Control', 'private, max-age=3600');

    if (result.headers) {
      for (const [key, value] of Object.entries(result.headers)) {
        res.header(key, String(value));
      }
    }

    if (
      result.status === 206 &&
      result.start !== undefined &&
      result.end !== undefined &&
      result.size !== undefined
    ) {
      res.header('Content-Range', `bytes ${result.start}-${result.end}/${result.size}`);
      res.header('Content-Length', result.end - result.start + 1);
    } else if (result.size !== undefined && !res.getHeader('Content-Length')) {
      res.header('Content-Length', result.size);
    }

    res.raw.socket?.setNoDelay?.(true);
    res.code(result.status);

    if (Buffer.isBuffer(result.stream)) {
      return res.send(result.stream);
    }
    if (result.stream instanceof Readable) {
      return res.send(result.stream);
    }
    return res.send();
  }
}
