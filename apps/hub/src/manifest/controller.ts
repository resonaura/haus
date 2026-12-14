/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Controller, Get, Headers, Inject, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import type { CapabilityManifest } from '@haus/core/capabilities';
import { AuthGuard } from '../auth/auth.guard.js';
import { HUB_CAPABILITIES, type HubCapabilitySource } from '../capabilities/tokens.js';

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(',')
    .map((candidate) => candidate.trim().replace(/^W\//, ''))
    .some((candidate) => candidate === etag || candidate === '*');
}

@ApiTags('System')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/capabilities')
export class CapabilitiesController {
  constructor(@Inject(HUB_CAPABILITIES) private readonly source: HubCapabilitySource) {}

  @ApiOperation({ summary: 'Get the capability manifest this Hub serves' })
  @ApiResponse({ status: 200, description: 'Capability manifest (haus.capabilities.v1)' })
  @ApiResponse({ status: 304, description: 'Manifest revision unchanged' })
  @Get()
  manifest(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): CapabilityManifest | undefined {
    const manifest = this.source.manifest();
    const etag = `"${manifest.revision}"`;
    reply.header('etag', etag);
    reply.header('cache-control', 'private, no-cache');
    if (etagMatches(ifNoneMatch, etag)) {
      reply.status(304);
      return undefined;
    }
    return manifest;
  }
}
