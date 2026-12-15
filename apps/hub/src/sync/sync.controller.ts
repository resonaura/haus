/*
 * Haus — A thoughtful home.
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
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SYNC_PROTOCOL_VERSION,
  parseSyncChangesQuery,
  parseSyncSnapshotQuery,
} from '@haus/core/sync';
import { AuthGuard } from '../auth/auth.guard.js';
import { ServesCapability } from '../capabilities/guard.js';
import { SyncService, SyncStreamUnavailable } from './sync.service.js';

async function served<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SyncStreamUnavailable)
      throw new NotFoundException({ error: error.message, stream: error.stream });
    throw error;
  }
}

/** Haus Sync Protocol endpoints (Phase 78 §25.2); wire types live in `@haus/core/sync`. */
@ApiTags('Sync')
@ApiBearerAuth('bearer')
@Controller('api/sync')
@ServesCapability('hub.storage', 'hub.live')
@UseGuards(AuthGuard)
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService) {}

  @Get('changes')
  @ApiOperation({ summary: 'Changes after a cursor, or resync_required with the reason' })
  changes(@Query() query: Record<string, unknown>) {
    const parsed = parseSyncChangesQuery(query);
    if (!parsed.ok)
      throw new BadRequestException({ error: 'invalid_sync_query', field: parsed.error });
    return served(() => this.sync.changes(parsed.query));
  }

  @Get('snapshot')
  @ApiOperation({ summary: 'Current records of one stream, paged by record id' })
  snapshot(@Query() query: Record<string, unknown>) {
    const parsed = parseSyncSnapshotQuery(query);
    if (!parsed.ok)
      throw new BadRequestException({ error: 'invalid_sync_query', field: parsed.error });
    return served(() => this.sync.snapshot(parsed.query));
  }

  @Get('heads')
  @ApiOperation({ summary: 'Current journal heads of the served streams' })
  async heads() {
    return { protocol: SYNC_PROTOCOL_VERSION, streams: await this.sync.heads() };
  }
}
