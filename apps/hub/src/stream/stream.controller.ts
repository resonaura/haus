/*
 * Haus — A thoughtful home
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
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
import { STREAM_SERVICE } from './tokens.js';
import type { StreamService } from './types.js';
import { rewritePlaylist } from './playlist.js';
import { ownerId } from '@haus/media/camera';

@ApiTags('Streams')
@Controller()
export class StreamController {
  constructor(@Inject(STREAM_SERVICE) private readonly streamService: StreamService) {}

  @Get('cluster/source/:token/:resource')
  @ApiOperation({ summary: 'Proxy opaque camera resource or playlist across cluster boundary' })
  @ApiParam({
    name: 'token',
    description: 'Cryptographic lease token (48-char hex)',
    example: 'a'.repeat(48),
  })
  @ApiParam({
    name: 'resource',
    description: 'Resource identifier (24-char hex with optional extension)',
    example: 'b'.repeat(24) + '.m3u8',
  })
  async getClusterSource(
    @Param('token') token: string,
    @Param('resource') resource: string,
    @Res() res: FastifyReply,
  ) {
    if (
      !/^[a-f0-9]{48}$/.test(token) ||
      !/^[a-f0-9]{24}(?:\.(?:m3u8|ts|m4s|mp4|aac|key))?$/.test(resource)
    ) {
      throw new BadRequestException({ error: 'invalid_resource' });
    }

    const upstream = await this.streamService.getSource(token, resource);
    if (upstream.status !== 200) {
      if (upstream.status === 404) {
        throw new NotFoundException({ error: 'source_not_found' });
      }
      if (upstream.status === 400) {
        throw new BadRequestException({ error: 'invalid_resource' });
      }
      throw new ServiceUnavailableException({ error: 'source_unavailable' });
    }

    const mime = upstream.mime ?? 'application/octet-stream';
    const isPlaylist = resource.endsWith('.m3u8') || /mpegurl/i.test(mime);

    if (isPlaylist) {
      let text: string;
      if (typeof upstream.body === 'string') {
        text = upstream.body;
      } else if (Buffer.isBuffer(upstream.body)) {
        text = upstream.body.toString('utf8');
      } else if (
        upstream.body &&
        typeof (upstream.body as ReadableStream).getReader === 'function'
      ) {
        const response = new Response(upstream.body as ReadableStream);
        text = await response.text();
      } else if (upstream.body instanceof Readable) {
        const chunks: Buffer[] = [];
        for await (const chunk of upstream.body) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        text = Buffer.concat(chunks).toString('utf8');
      } else {
        text = '';
      }

      const body = rewritePlaylist(
        text,
        upstream.baseUrl ?? 'http://haus.invalid',
        (val: string) => {
          const match = /\/([a-f0-9]{24}(?:\.(?:m3u8|ts|m4s|mp4|aac|key))?)(?:\?|$)/.exec(val);
          const targetResource = match ? match[1] : resource;
          return `/cluster/source/${token}/${targetResource}`;
        },
      );

      res.header('Content-Type', 'application/vnd.apple.mpegurl');
      res.header('Cache-Control', 'no-store');
      return res.code(200).send(body);
    }

    res.header('Content-Type', mime);
    res.header('Cache-Control', 'no-store');

    if (Buffer.isBuffer(upstream.body)) {
      return res.code(200).send(upstream.body);
    }
    if (typeof upstream.body === 'string') {
      return res.code(200).send(Buffer.from(upstream.body));
    }
    if (upstream.body && typeof (upstream.body as ReadableStream).getReader === 'function') {
      const nodeStream = Readable.fromWeb(
        upstream.body as import('node:stream/web').ReadableStream,
      );
      return res.code(200).send(nodeStream);
    }
    if (upstream.body instanceof Readable) {
      return res.code(200).send(upstream.body);
    }
    return res.code(200).send();
  }

  @Get('api/cameras/:id/live/index.m3u8')
  @ApiBearerAuth('bearer')
  @ServesCapability('camera.live')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Proxy active HLS live stream playlist for camera' })
  @ApiParam({ name: 'id', description: 'Camera entity ID', example: 'camera.porch' })
  async getLivePlaylist(@Param('id') id: string, @Res() res: FastifyReply) {
    const upstream = await this.streamService.getLivePlaylist(id);
    if (upstream.status === 404) {
      throw new NotFoundException({ error: 'stream_not_ready' });
    }
    if (upstream.status !== 200) {
      throw new ServiceUnavailableException({ error: 'stream_unavailable' });
    }
    res.header('Content-Type', 'application/vnd.apple.mpegurl');
    res.header('Cache-Control', 'no-store');
    if (typeof upstream.body === 'string' || Buffer.isBuffer(upstream.body)) {
      return res.code(200).send(upstream.body);
    }
    if (upstream.body instanceof Readable) {
      return res.code(200).send(upstream.body);
    }
    return res.code(200).send();
  }

  @Get('api/cameras/:id/live.ts')
  @ApiBearerAuth('bearer')
  @ServesCapability('camera.live')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Read original compressed video from an existing camera lease' })
  async getLiveStream(
    @Param('id') id: string,
    @Query('owner') owner: string,
    @Res() res: FastifyReply,
  ) {
    if (!/^camera\.[a-z0-9_]+$/.test(id) || !ownerId(owner)) {
      throw new BadRequestException({ error: 'invalid_warm_session' });
    }
    const lifetime = new AbortController();
    const close = () => lifetime.abort();
    res.raw.once('close', close);
    try {
      const upstream = await this.streamService.getLiveStream?.(id, owner, lifetime.signal);
      if (!upstream || [404, 405, 501].includes(upstream.status)) {
        await upstream?.body?.cancel();
        throw new NotFoundException({ error: 'stream_not_ready' });
      }
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel();
        throw new ServiceUnavailableException({ error: 'stream_unavailable' });
      }
      res.raw.socket?.setNoDelay?.(true);
      res.header('Content-Type', 'video/mp2t');
      res.header('Cache-Control', 'no-store');
      res.header('X-Accel-Buffering', 'no');
      return res
        .code(200)
        .send(Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream));
    } catch (error) {
      res.raw.removeListener('close', close);
      lifetime.abort();
      throw error;
    }
  }

  @Get('api/cameras/:id/live/:segment')
  @ApiBearerAuth('bearer')
  @ServesCapability('camera.live')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Proxy active HLS live stream video segment for camera' })
  @ApiParam({ name: 'id', description: 'Camera entity ID', example: 'camera.porch' })
  @ApiParam({ name: 'segment', description: 'HLS segment filename', example: 'segment-001.ts' })
  async getLiveSegment(
    @Param('id') id: string,
    @Param('segment') segment: string,
    @Res() res: FastifyReply,
  ) {
    const upstream = await this.streamService.getLiveSegment(id, segment);
    if (upstream.status === 404) {
      throw new NotFoundException({ error: 'segment_not_found' });
    }
    if (upstream.status !== 200) {
      throw new ServiceUnavailableException({ error: 'stream_unavailable' });
    }
    res.header('Content-Type', 'video/mp2t');
    res.header('Cache-Control', 'no-store');
    if (Buffer.isBuffer(upstream.body) || typeof upstream.body === 'string') {
      return res.code(200).send(upstream.body);
    }
    if (upstream.body instanceof Readable) {
      return res.code(200).send(upstream.body);
    }
    return res.code(200).send();
  }
}
