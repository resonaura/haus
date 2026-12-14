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
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { probeVisionCapabilities } from '@haus/ai';
import { AuthGuard } from '../../auth/auth.guard.js';
import { ServesCapability } from '../../capabilities/guard.js';
import { Motion } from '../../camera/motion/motion.js';
import { LIVE_SERVICE } from '../../live/tokens.js';
import type { LiveService } from '../../live/types.js';
import { RecordingStore } from '../recording.store.js';
import { extractEmbeddingFromEvent, extractEmbeddingFromImageBase64 } from './enroll.js';

const UUID_RE = /^[a-f0-9-]{36}$/;
const CAMERA_RE = /^camera\.[a-z0-9_]+$/;
const ALLOWED_MAP_KINDS = new Set([
  'motion',
  'person',
  'pet',
  'animal',
  'vehicle',
  'package',
  'object',
]);

@ApiTags('Activity Intelligence')
@ApiBearerAuth('bearer')
@ServesCapability('camera.ai')
@UseGuards(AuthGuard)
@Controller()
export class ActivityIntelligenceController {
  constructor(
    @Optional() private readonly store?: RecordingStore,
    @Optional() @Inject(Motion) private readonly motion?: Motion,
    @Optional() @Inject(LIVE_SERVICE) private readonly live?: LiveService,
  ) {}

  @Get('api/activity/capabilities')
  @ApiOperation({ summary: 'Inspect local Activity Assist vision engine and model readiness' })
  async capabilities() {
    return probeVisionCapabilities();
  }

  @Get('api/cameras/:id/activity-map')
  @ApiOperation({
    summary: 'Get persisted spatial occupancy heatmap and object tracks for a camera',
  })
  @ApiParam({ name: 'id', description: 'Camera entity ID', example: 'camera.porch' })
  async cameraActivityMap(
    @Param('id') cameraId: string,
    @Query('kind') kind?: string,
    @Query('person_id') personId?: string,
    @Query('from') fromRaw?: string,
    @Query('to') toRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    if (!CAMERA_RE.test(cameraId)) throw new BadRequestException({ error: 'invalid_camera' });
    if (kind !== undefined && !ALLOWED_MAP_KINDS.has(kind)) {
      throw new BadRequestException({ error: 'invalid_kind' });
    }
    if (personId !== undefined && !UUID_RE.test(personId)) {
      throw new BadRequestException({ error: 'invalid_person' });
    }
    const from = fromRaw !== undefined ? Number(fromRaw) : undefined;
    const to = toRaw !== undefined ? Number(toRaw) : undefined;
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    if (
      (from !== undefined && (!Number.isSafeInteger(from) || from < 0)) ||
      (to !== undefined && (!Number.isSafeInteger(to) || to < 0)) ||
      (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))
    ) {
      throw new BadRequestException({ error: 'invalid_filter' });
    }
    if (!this.store) {
      return { cameraId, grid: { cols: 16, rows: 9 }, heatmap: [], recentTracks: [] };
    }
    return this.store.intelligence.getCameraActivityMap(cameraId, {
      kind,
      personId,
      from,
      to,
      limit,
    });
  }

  @Get('api/activity/people')
  @ApiOperation({ summary: 'List enrolled known people stored in the Hub database' })
  async listPeople() {
    const store = this.requireStore();
    return { people: await store.intelligence.people.list() };
  }

  @Get('api/activity/people/:id')
  @ApiOperation({ summary: 'Get one known person with enrolled recognition samples' })
  async getPerson(@Param('id') id: string) {
    if (!UUID_RE.test(id)) throw new BadRequestException({ error: 'invalid_person' });
    const person = await this.requireStore().intelligence.people.get(id);
    if (!person) throw new NotFoundException({ error: 'person_not_found' });
    return person;
  }

  @Post('api/activity/people')
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a known person profile for Activity Assist recognition' })
  async createPerson(@Body() body: Record<string, unknown>) {
    const store = this.requireStore();
    try {
      const created = await store.intelligence.people.create({
        name: body?.name as string,
        notes: body?.notes as string | null | undefined,
        enabled: body?.enabled as boolean | undefined,
        samples: Array.isArray(body?.samples)
          ? (body.samples as Array<{
              model: string;
              embedding: number[];
              sourceEventId?: string;
              sourceFrameIndex?: number;
              sourceBox?: [number, number, number, number];
            }>)
          : undefined,
      });
      await this.motion?.refreshKnownPeople().catch(() => {});
      this.live?.publish('cameras');
      return created;
    } catch (error) {
      this.handleError(error);
    }
  }

  @Patch('api/activity/people/:id')
  @ApiOperation({ summary: 'Rename or update a known person profile' })
  async updatePerson(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    if (!UUID_RE.test(id)) throw new BadRequestException({ error: 'invalid_person' });
    const store = this.requireStore();
    try {
      const updated = await store.intelligence.people.update(id, {
        ...(body?.name !== undefined ? { name: body.name as string } : {}),
        ...(body?.notes !== undefined ? { notes: body.notes as string | null } : {}),
        ...(body?.enabled !== undefined ? { enabled: body.enabled as boolean } : {}),
      });
      if (!updated) throw new NotFoundException({ error: 'person_not_found' });
      await this.motion?.refreshKnownPeople().catch(() => {});
      this.live?.publish('cameras');
      return updated;
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      this.handleError(error);
    }
  }

  @Delete('api/activity/people/:id')
  @ApiOperation({ summary: 'Delete a known person and all their recognition samples' })
  async deletePerson(@Param('id') id: string) {
    if (!UUID_RE.test(id)) throw new BadRequestException({ error: 'invalid_person' });
    const removed = await this.requireStore().intelligence.people.remove(id);
    if (!removed) throw new NotFoundException({ error: 'person_not_found' });
    await this.motion?.refreshKnownPeople().catch(() => {});
    this.live?.publish('cameras');
    return { deleted: true, id };
  }

  @Post('api/activity/people/:id/samples')
  @HttpCode(201)
  @ApiOperation({
    summary:
      'Enroll a person sample from a recorded event frame, uploaded photo, or direct embedding',
  })
  async addPersonSample(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    if (!UUID_RE.test(id)) throw new BadRequestException({ error: 'invalid_person' });
    const store = this.requireStore();
    const person = await store.intelligence.people.get(id);
    if (!person) throw new NotFoundException({ error: 'person_not_found' });

    try {
      let model: string;
      let embedding: number[];
      let sourceEventId: string | undefined;
      let sourceFrameIndex: number | undefined;
      let sourceBox: [number, number, number, number] | undefined;
      let taggedTrackIndex: number | undefined;

      const box =
        Array.isArray(body?.box) && body.box.length === 4
          ? (body.box.map((n) => Number(n)) as [number, number, number, number])
          : undefined;

      if (typeof body?.eventId === 'string') {
        if (!UUID_RE.test(body.eventId)) throw Error('invalid_event');
        const extracted = await extractEmbeddingFromEvent(store, {
          eventId: body.eventId,
          trackIndex: typeof body.trackIndex === 'number' ? body.trackIndex : undefined,
          frameIndex: typeof body.frameIndex === 'number' ? body.frameIndex : undefined,
          offsetMs: typeof body.offsetMs === 'number' ? body.offsetMs : undefined,
          box,
        });
        model = extracted.extracted.model;
        embedding = extracted.extracted.embedding;
        sourceEventId = body.eventId;
        sourceFrameIndex = extracted.frameIndex;
        sourceBox = extracted.normalizedBox;
        taggedTrackIndex = extracted.trackIndex;
      } else if (typeof body?.imageBase64 === 'string') {
        const extracted = await extractEmbeddingFromImageBase64(body.imageBase64, box);
        model = extracted.extracted.model;
        embedding = extracted.extracted.embedding;
        sourceBox = extracted.normalizedBox;
      } else {
        model = String(body?.model ?? '');
        embedding = body?.embedding as number[];
        sourceEventId = typeof body?.sourceEventId === 'string' ? body.sourceEventId : undefined;
        sourceFrameIndex =
          typeof body?.sourceFrameIndex === 'number' ? body.sourceFrameIndex : undefined;
        sourceBox = box;
      }

      const sample = await store.intelligence.people.addSample(id, {
        model,
        embedding,
        sourceEventId,
        sourceFrameIndex,
        sourceBox,
      });

      if (body?.tagTrack !== false && sourceEventId && taggedTrackIndex !== undefined) {
        await store.intelligence.tagTrackPerson(
          sourceEventId,
          taggedTrackIndex,
          person.id,
          person.name,
        );
      }
      await this.motion?.refreshKnownPeople().catch(() => {});
      this.live?.publish('cameras');
      return sample;
    } catch (error) {
      this.handleError(error);
    }
  }

  @Delete('api/activity/people/:id/samples/:sampleId')
  @ApiOperation({ summary: 'Remove one recognition sample from a known person' })
  async deletePersonSample(@Param('id') id: string, @Param('sampleId') sampleId: string) {
    if (!UUID_RE.test(id) || !UUID_RE.test(sampleId)) {
      throw new BadRequestException({ error: 'invalid_person' });
    }
    const removed = await this.requireStore().intelligence.people.removeSample(id, sampleId);
    if (!removed) throw new NotFoundException({ error: 'sample_not_found' });
    await this.motion?.refreshKnownPeople().catch(() => {});
    return { deleted: true, sampleId };
  }

  private requireStore(): RecordingStore {
    if (!this.store)
      throw new ServiceUnavailableException({ error: 'recording_store_unavailable' });
    return this.store;
  }

  private handleError(error: unknown): never {
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'person_not_found' || message === 'event_not_found') {
      throw new NotFoundException({ error: message });
    }
    if (
      message.startsWith('invalid_') ||
      message === 'known_people_limit_reached' ||
      message === 'person_samples_limit_reached'
    ) {
      throw new BadRequestException({ error: message });
    }
    throw new ServiceUnavailableException({ error: message });
  }
}
