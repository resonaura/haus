/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { EntityManager } from 'typeorm';
import { RecordingEventEntity } from '../../storage/events/entities.js';
import {
  CameraActivityHeatmapEntity,
  EventActivityObservationEntity,
  EventActivityTrackEntity,
} from '../../storage/activity/entities.js';
import { mapObservationRow, mapTrackRow } from './geometry.js';
import {
  ACTIVITY_MAP_GRID_COLS,
  ACTIVITY_MAP_GRID_ROWS,
  type ActivityHeatmapCell,
  type CameraActivityMap,
  type EventActivityMap,
  type EventActivitySummary,
} from './types.js';

export async function queryEventMap(
  manager: EntityManager,
  eventId: string,
): Promise<EventActivityMap | null> {
  const event = await manager.findOneBy(RecordingEventEntity, { id: eventId });
  if (!event) return null;
  const [trackRows, obsRows] = await Promise.all([
    manager.find(EventActivityTrackEntity, {
      where: { eventId },
      order: { firstSeenAt: 'ASC', trackIndex: 'ASC' },
    }),
    manager.find(EventActivityObservationEntity, {
      where: { eventId },
      order: { frameOffsetMs: 'ASC', frameIndex: 'ASC', trackIndex: 'ASC' },
    }),
  ]);

  const cellMap = new Map<
    string,
    { cellX: number; cellY: number; count: number; kinds: Set<string> }
  >();
  for (const obs of obsRows) {
    const key = `${obs.cellX}:${obs.cellY}`;
    const bucket = cellMap.get(key) ?? {
      cellX: Number(obs.cellX),
      cellY: Number(obs.cellY),
      count: 0,
      kinds: new Set<string>(),
    };
    bucket.count++;
    bucket.kinds.add(obs.kind);
    cellMap.set(key, bucket);
  }

  const heatmap: ActivityHeatmapCell[] = [...cellMap.values()].map((cell) => ({
    cellX: cell.cellX,
    cellY: cell.cellY,
    count: cell.count,
    kinds: [...cell.kinds],
  }));

  return {
    eventId: event.id,
    cameraId: event.cameraId,
    startAt: Number(event.startAt),
    endAt: Number(event.endAt),
    ...(event.mediaStartAt !== null ? { mediaStartAt: Number(event.mediaStartAt) } : {}),
    grid: { cols: ACTIVITY_MAP_GRID_COLS, rows: ACTIVITY_MAP_GRID_ROWS },
    tracks: trackRows.map(mapTrackRow),
    observations: obsRows.map(mapObservationRow),
    heatmap,
  };
}

export async function queryEventSummary(
  manager: EntityManager,
  eventId: string,
): Promise<EventActivitySummary> {
  const tracks = await manager.find(EventActivityTrackEntity, {
    where: { eventId },
    order: { bestConfidence: 'DESC' },
  });
  const labels = [...new Set(tracks.map((t) => t.label))];
  const peopleMap = new Map<
    string,
    { personId?: string; personName: string; bestConfidence: number; bestFrameOffsetMs: number }
  >();
  for (const track of tracks) {
    if (!track.personName) continue;
    const key = track.personId ?? track.personName;
    const prev = peopleMap.get(key);
    if (!prev || Number(track.bestConfidence) > prev.bestConfidence) {
      peopleMap.set(key, {
        ...(track.personId ? { personId: track.personId } : {}),
        personName: track.personName,
        bestConfidence: Number(track.bestConfidence),
        bestFrameOffsetMs: Math.max(0, Math.round(Number(track.bestFrameOffsetMs))),
      });
    }
  }
  return {
    hasMap: tracks.length > 0,
    trackCount: tracks.length,
    labels,
    people: [...peopleMap.values()],
  };
}

export async function queryCameraActivityMap(
  manager: EntityManager,
  cameraId: string,
  options: { kind?: string; personId?: string; from?: number; to?: number; limit?: number } = {},
): Promise<CameraActivityMap> {
  const normalizedKind = options.kind === 'animal' ? 'pet' : options.kind;
  const limit = Math.min(100, Math.max(1, options.limit ?? 40));

  const heatRows = await manager.find(CameraActivityHeatmapEntity, {
    where: {
      cameraId,
      ...(normalizedKind ? { kind: normalizedKind } : {}),
    },
    order: { hitCount: 'DESC' },
  });

  const qb = manager
    .createQueryBuilder(EventActivityTrackEntity, 'track')
    .where('track.cameraId = :cameraId', { cameraId });
  if (normalizedKind) qb.andWhere('track.kind = :kind', { kind: normalizedKind });
  if (options.personId) qb.andWhere('track.personId = :personId', { personId: options.personId });
  if (typeof options.from === 'number' && Number.isFinite(options.from)) {
    qb.andWhere('track.lastSeenAt >= :from', { from: options.from });
  }
  if (typeof options.to === 'number' && Number.isFinite(options.to)) {
    qb.andWhere('track.firstSeenAt <= :to', { to: options.to });
  }
  const tracks = await qb
    .orderBy('track.lastSeenAt', 'DESC')
    .addOrderBy('track.trackIndex', 'DESC')
    .take(limit)
    .getMany();

  const heatmap: ActivityHeatmapCell[] = heatRows.map((row) => ({
    cellX: Number(row.cellX),
    cellY: Number(row.cellY),
    count: Number(row.hitCount),
    kind: row.kind,
    lastSeenAt: Number(row.lastSeenAt),
    ...(row.lastEventId ? { lastEventId: row.lastEventId } : {}),
    ...(row.lastFrameIndex !== null ? { lastFrameIndex: Number(row.lastFrameIndex) } : {}),
    ...(row.lastBoxX1 !== null &&
    row.lastBoxY1 !== null &&
    row.lastBoxX2 !== null &&
    row.lastBoxY2 !== null
      ? {
          lastBox: [
            Number(row.lastBoxX1),
            Number(row.lastBoxY1),
            Number(row.lastBoxX2),
            Number(row.lastBoxY2),
          ],
        }
      : {}),
  }));

  return {
    cameraId,
    grid: { cols: ACTIVITY_MAP_GRID_COLS, rows: ACTIVITY_MAP_GRID_ROWS },
    heatmap,
    recentTracks: tracks.map(mapTrackRow),
  };
}
