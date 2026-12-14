/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { EntityManager } from 'typeorm';
import {
  ActivityKnownPersonEntity,
  CameraActivityHeatmapEntity,
  EventActivityObservationEntity,
  EventActivityTrackEntity,
  type CameraActivityHeatmapRow,
  type EventActivityObservationRow,
  type EventActivityTrackRow,
} from '../../storage/activity/entities.js';
import {
  normalizedBoxIou,
  parseTrackPath,
  resolveObservationBoxes,
  serializeTrackPath,
} from './geometry.js';
import { ActivityPeopleCatalog, type ActivityCatalogOps } from './people.js';
import { queryCameraActivityMap, queryEventMap, queryEventSummary } from './queries.js';
import {
  MAX_OBSERVATIONS_PER_EVENT,
  type ActivityObservationInput,
  type CameraActivityMap,
  type EventActivityMap,
  type EventActivitySummary,
} from './types.js';

/**
 * Persists frame-accurate bounding boxes, object tracks, spatial heatmaps and known people
 * in TypeORM transactions without mutating legacy `events` rows.
 */
export class ActivityIntelligenceStore {
  readonly people: ActivityPeopleCatalog;

  constructor(private readonly ops: ActivityCatalogOps) {
    this.people = new ActivityPeopleCatalog(ops);
  }

  async recordObservations(
    eventId: string,
    cameraId: string,
    mediaOriginAt: number,
    observations: readonly ActivityObservationInput[],
  ): Promise<void> {
    if (!observations.length) return;
    await this.ops.write(async (manager) => {
      await this.recordObservationsWith(manager, eventId, cameraId, mediaOriginAt, observations);
    });
  }

  async recordObservationsWith(
    manager: EntityManager,
    eventId: string,
    cameraId: string,
    mediaOriginAt: number,
    observations: readonly ActivityObservationInput[],
  ): Promise<void> {
    let existingObsCount = await manager.countBy(EventActivityObservationEntity, { eventId });
    const touchedPeople = new Map<string, { at: number; cameraId: string }>();

    for (const input of observations) {
      const kind = input.kind === 'animal' ? 'pet' : input.kind;
      const label = (input.label || kind).slice(0, 64);
      const confidence =
        typeof input.confidence === 'number' && Number.isFinite(input.confidence)
          ? Math.min(1, Math.max(0, input.confidence))
          : 1;
      const trackIndex =
        typeof input.trackId === 'number' && Number.isInteger(input.trackId) && input.trackId > 0
          ? input.trackId
          : 1;
      const frameIndex =
        typeof input.frameIndex === 'number' &&
        Number.isInteger(input.frameIndex) &&
        input.frameIndex >= 0
          ? input.frameIndex
          : Math.max(0, Math.round((input.capturedAt - mediaOriginAt) / 100));
      const frameOffsetMs = Math.max(0, Math.round(input.capturedAt - mediaOriginAt));
      const geom = resolveObservationBoxes(input);

      const existingTrack = await manager.findOneBy(EventActivityTrackEntity, {
        eventId,
        trackIndex,
      });

      // Pi SD-card write optimization: skip redundant stationary observation rows within 2s.
      let shouldInsertObs = existingObsCount < MAX_OBSERVATIONS_PER_EVENT;
      if (shouldInsertObs && existingTrack) {
        const lastObs = await manager.findOne(EventActivityObservationEntity, {
          where: { eventId, trackIndex },
          order: { frameIndex: 'DESC' },
        });
        if (
          lastObs &&
          Math.abs(input.capturedAt - Number(lastObs.capturedAt)) < 2000 &&
          lastObs.personId === (input.personId ?? null) &&
          normalizedBoxIou(geom.box, [
            Number(lastObs.boxX1),
            Number(lastObs.boxY1),
            Number(lastObs.boxX2),
            Number(lastObs.boxY2),
          ]) > 0.94
        ) {
          shouldInsertObs = false;
        }
      }

      if (shouldInsertObs) {
        const obsRow: EventActivityObservationRow = {
          eventId,
          frameIndex,
          trackIndex,
          cameraId,
          capturedAt: input.capturedAt,
          frameOffsetMs,
          kind,
          label,
          confidence,
          personId: input.personId ?? null,
          personName: input.personName ?? null,
          personScore:
            typeof input.personScore === 'number' && Number.isFinite(input.personScore)
              ? input.personScore
              : null,
          frameWidth: geom.frameWidth,
          frameHeight: geom.frameHeight,
          boxX1: geom.box[0],
          boxY1: geom.box[1],
          boxX2: geom.box[2],
          boxY2: geom.box[3],
          pixelX1: geom.pixelBox[0],
          pixelY1: geom.pixelBox[1],
          pixelX2: geom.pixelBox[2],
          pixelY2: geom.pixelBox[3],
          cellX: geom.cellX,
          cellY: geom.cellY,
        };
        await manager.upsert(EventActivityObservationEntity, obsRow, [
          'eventId',
          'frameIndex',
          'trackIndex',
        ]);
        existingObsCount++;
      }

      if (!existingTrack) {
        const trackRow: EventActivityTrackRow = {
          eventId,
          trackIndex,
          cameraId,
          kind,
          label,
          personId: input.personId ?? null,
          personName: input.personName ?? null,
          personScore:
            typeof input.personScore === 'number' && Number.isFinite(input.personScore)
              ? input.personScore
              : null,
          bestConfidence: confidence,
          firstSeenAt: input.capturedAt,
          lastSeenAt: input.capturedAt,
          firstFrameIndex: frameIndex,
          lastFrameIndex: frameIndex,
          bestFrameIndex: frameIndex,
          bestFrameAt: input.capturedAt,
          bestFrameOffsetMs: frameOffsetMs,
          frameWidth: geom.frameWidth,
          frameHeight: geom.frameHeight,
          bestBoxX1: geom.box[0],
          bestBoxY1: geom.box[1],
          bestBoxX2: geom.box[2],
          bestBoxY2: geom.box[3],
          bestPixelX1: geom.pixelBox[0],
          bestPixelY1: geom.pixelBox[1],
          bestPixelX2: geom.pixelBox[2],
          bestPixelY2: geom.pixelBox[3],
          sampleCount: 1,
          pathPoints: serializeTrackPath([
            { x: geom.centerX, y: geom.centerY, offsetMs: frameOffsetMs, frameIndex },
          ]),
        };
        await manager.insert(EventActivityTrackEntity, trackRow);
      } else {
        const path = parseTrackPath(existingTrack.pathPoints);
        const tail = path.at(-1);
        if (
          !tail ||
          Math.hypot(tail.x - geom.centerX, tail.y - geom.centerY) >= 0.015 ||
          Math.abs(frameOffsetMs - tail.offsetMs) >= 1500
        ) {
          path.push({ x: geom.centerX, y: geom.centerY, offsetMs: frameOffsetMs, frameIndex });
        }

        const betterConfidence = confidence >= Number(existingTrack.bestConfidence);
        const betterPerson =
          Boolean(input.personId) &&
          (existingTrack.personScore === null ||
            (input.personScore ?? 0) >= Number(existingTrack.personScore));

        await manager.update(
          EventActivityTrackEntity,
          { eventId, trackIndex },
          {
            lastSeenAt: Math.max(Number(existingTrack.lastSeenAt), input.capturedAt),
            firstSeenAt: Math.min(Number(existingTrack.firstSeenAt), input.capturedAt),
            firstFrameIndex: Math.min(Number(existingTrack.firstFrameIndex), frameIndex),
            lastFrameIndex: Math.max(Number(existingTrack.lastFrameIndex), frameIndex),
            sampleCount: Number(existingTrack.sampleCount) + 1,
            pathPoints: serializeTrackPath(path),
            ...(betterConfidence
              ? {
                  label,
                  bestConfidence: confidence,
                  bestFrameIndex: frameIndex,
                  bestFrameAt: input.capturedAt,
                  bestFrameOffsetMs: frameOffsetMs,
                  frameWidth: geom.frameWidth,
                  frameHeight: geom.frameHeight,
                  bestBoxX1: geom.box[0],
                  bestBoxY1: geom.box[1],
                  bestBoxX2: geom.box[2],
                  bestBoxY2: geom.box[3],
                  bestPixelX1: geom.pixelBox[0],
                  bestPixelY1: geom.pixelBox[1],
                  bestPixelX2: geom.pixelBox[2],
                  bestPixelY2: geom.pixelBox[3],
                }
              : {}),
            ...(betterPerson
              ? {
                  personId: input.personId ?? null,
                  personName: input.personName ?? null,
                  personScore: input.personScore ?? null,
                }
              : {}),
          },
        );
      }

      // Increment compact 16x9 camera heatmap cell (max 144 rows per camera x kind).
      const cell = await manager.findOneBy(CameraActivityHeatmapEntity, {
        cameraId,
        kind,
        cellX: geom.cellX,
        cellY: geom.cellY,
      });
      const heatRow: CameraActivityHeatmapRow = {
        cameraId,
        kind,
        cellX: geom.cellX,
        cellY: geom.cellY,
        hitCount: (cell ? Number(cell.hitCount) : 0) + 1,
        lastSeenAt: Math.max(cell ? Number(cell.lastSeenAt) : 0, input.capturedAt),
        lastEventId: eventId,
        lastFrameIndex: frameIndex,
        lastBoxX1: geom.box[0],
        lastBoxY1: geom.box[1],
        lastBoxX2: geom.box[2],
        lastBoxY2: geom.box[3],
      };
      await manager.upsert(CameraActivityHeatmapEntity, heatRow, [
        'cameraId',
        'kind',
        'cellX',
        'cellY',
      ]);

      if (input.personId) {
        const prev = touchedPeople.get(input.personId);
        if (!prev || input.capturedAt > prev.at) {
          touchedPeople.set(input.personId, { at: input.capturedAt, cameraId });
        }
      }
    }

    for (const [personId, seen] of touchedPeople) {
      const person = await manager.findOneBy(ActivityKnownPersonEntity, { id: personId });
      if (!person) continue;
      await manager.update(
        ActivityKnownPersonEntity,
        { id: personId },
        {
          lastSeenAt: Math.max(Number(person.lastSeenAt ?? 0), seen.at),
          lastCameraId: seen.cameraId,
          seenCount: Number(person.seenCount) + 1,
        },
      );
    }
  }

  /** Re-aligns persisted frame offsets to exact finalized MP4 mediaStartAt inside finish(). */
  async alignEventMediaStartWith(
    manager: EntityManager,
    eventId: string,
    mediaStartAt: number,
  ): Promise<void> {
    if (!Number.isFinite(mediaStartAt)) return;
    const tracks = await manager.findBy(EventActivityTrackEntity, { eventId });
    for (const track of tracks) {
      const bestOffset = Math.max(0, Math.round(Number(track.bestFrameAt) - mediaStartAt));
      const obsForTrack = await manager.find(EventActivityObservationEntity, {
        where: { eventId, trackIndex: track.trackIndex },
        order: { frameIndex: 'ASC' },
      });
      const updatedPath = obsForTrack.map((obs) => ({
        x: (Number(obs.boxX1) + Number(obs.boxX2)) * 0.5,
        y: (Number(obs.boxY1) + Number(obs.boxY2)) * 0.5,
        offsetMs: Math.max(0, Math.round(Number(obs.capturedAt) - mediaStartAt)),
        frameIndex: Number(obs.frameIndex),
      }));
      for (const obs of obsForTrack) {
        const nextOffset = Math.max(0, Math.round(Number(obs.capturedAt) - mediaStartAt));
        if (nextOffset !== Number(obs.frameOffsetMs)) {
          await manager.update(
            EventActivityObservationEntity,
            { eventId, frameIndex: obs.frameIndex, trackIndex: obs.trackIndex },
            { frameOffsetMs: nextOffset },
          );
        }
      }
      await manager.update(
        EventActivityTrackEntity,
        { eventId, trackIndex: track.trackIndex },
        {
          bestFrameOffsetMs: bestOffset,
          ...(updatedPath.length > 0 ? { pathPoints: serializeTrackPath(updatedPath) } : {}),
        },
      );
    }
  }

  async deleteEventDataWith(manager: EntityManager, eventId: string): Promise<void> {
    await manager.delete(EventActivityObservationEntity, { eventId });
    await manager.delete(EventActivityTrackEntity, { eventId });
  }

  async tagTrackPerson(
    eventId: string,
    trackIndex: number,
    personId: string,
    personName: string,
    score = 1,
  ): Promise<void> {
    await this.ops.write(async (manager) => {
      await manager.update(
        EventActivityTrackEntity,
        { eventId, trackIndex },
        { personId, personName, personScore: score },
      );
      await manager.update(
        EventActivityObservationEntity,
        { eventId, trackIndex },
        { personId, personName, personScore: score },
      );
    });
  }

  getEventMap(eventId: string): Promise<EventActivityMap | null> {
    return this.ops.read((manager) => queryEventMap(manager, eventId));
  }

  getEventSummary(eventId: string): Promise<EventActivitySummary> {
    return this.ops.read((manager) => queryEventSummary(manager, eventId));
  }

  getCameraActivityMap(
    cameraId: string,
    options: { kind?: string; personId?: string; from?: number; to?: number; limit?: number } = {},
  ): Promise<CameraActivityMap> {
    return this.ops.read((manager) => queryCameraActivityMap(manager, cameraId, options));
  }
}
