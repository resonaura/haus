/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  ACTIVITY_MAP_GRID_COLS,
  ACTIVITY_MAP_GRID_ROWS,
  MAX_TRACK_PATH_POINTS,
  type ActivityObservationInput,
  type ActivityTrackPathPoint,
  type EventActivityObservation,
  type EventActivityTrack,
} from './types.js';
import type { EventDetection } from '../recording.types.js';
import type {
  EventActivityObservationRow,
  EventActivityTrackRow,
} from '../../storage/activity/entities.js';

export function buildEventDetection(
  kind: string,
  at: number,
  sensorId?: string,
  obs?: ActivityObservationInput,
): EventDetection {
  if (!obs) return { kind, at, sensorId };
  return {
    kind,
    at,
    sensorId,
    ...(obs.label ? { label: obs.label } : {}),
    ...(obs.confidence !== undefined ? { confidence: obs.confidence } : {}),
    ...(obs.trackId !== undefined ? { trackId: obs.trackId } : {}),
    ...(obs.frameIndex !== undefined ? { frameIndex: obs.frameIndex } : {}),
    ...(obs.frameWidth && obs.frameHeight ? { frameSize: [obs.frameWidth, obs.frameHeight] } : {}),
    ...(obs.box ? { box: obs.box } : {}),
    ...(obs.normalizedBox ? { normalizedBox: obs.normalizedBox } : {}),
    ...(obs.personId ? { personId: obs.personId } : {}),
    ...(obs.personName ? { personName: obs.personName } : {}),
    ...(obs.personScore !== undefined ? { personScore: obs.personScore } : {}),
  };
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const round4 = (value: number): number => Math.round(value * 10000) / 10000;

export interface ResolvedBoxes {
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly box: [number, number, number, number];
  readonly pixelBox: [number, number, number, number];
  readonly cellX: number;
  readonly cellY: number;
  readonly centerX: number;
  readonly centerY: number;
}

export function resolveObservationBoxes(input: ActivityObservationInput): ResolvedBoxes {
  const frameWidth =
    typeof input.frameWidth === 'number' && input.frameWidth >= 16 && input.frameWidth <= 4096
      ? Math.round(input.frameWidth)
      : 320;
  const frameHeight =
    typeof input.frameHeight === 'number' && input.frameHeight >= 16 && input.frameHeight <= 4096
      ? Math.round(input.frameHeight)
      : 180;

  let x1 = 0,
    y1 = 0,
    x2 = 1,
    y2 = 1;
  let px1 = 0,
    py1 = 0,
    px2 = frameWidth,
    py2 = frameHeight;

  if (input.normalizedBox && input.normalizedBox.length === 4) {
    x1 = round4(clamp01(input.normalizedBox[0]));
    y1 = round4(clamp01(input.normalizedBox[1]));
    x2 = round4(clamp01(Math.max(x1, input.normalizedBox[2])));
    y2 = round4(clamp01(Math.max(y1, input.normalizedBox[3])));
    if (input.box && input.box.length === 4) {
      px1 = Math.max(0, Math.min(frameWidth, Math.round(input.box[0])));
      py1 = Math.max(0, Math.min(frameHeight, Math.round(input.box[1])));
      px2 = Math.max(px1, Math.min(frameWidth, Math.round(input.box[2])));
      py2 = Math.max(py1, Math.min(frameHeight, Math.round(input.box[3])));
    } else {
      px1 = Math.round(x1 * frameWidth);
      py1 = Math.round(y1 * frameHeight);
      px2 = Math.round(x2 * frameWidth);
      py2 = Math.round(y2 * frameHeight);
    }
  } else if (input.box && input.box.length === 4) {
    px1 = Math.max(0, Math.min(frameWidth, Math.round(input.box[0])));
    py1 = Math.max(0, Math.min(frameHeight, Math.round(input.box[1])));
    px2 = Math.max(px1, Math.min(frameWidth, Math.round(input.box[2])));
    py2 = Math.max(py1, Math.min(frameHeight, Math.round(input.box[3])));
    x1 = round4(clamp01(px1 / frameWidth));
    y1 = round4(clamp01(py1 / frameHeight));
    x2 = round4(clamp01(px2 / frameWidth));
    y2 = round4(clamp01(py2 / frameHeight));
  }

  const centerX = round4((x1 + x2) * 0.5);
  const centerY = round4((y1 + y2) * 0.5);
  const cellX = Math.min(
    ACTIVITY_MAP_GRID_COLS - 1,
    Math.max(0, Math.floor(centerX * ACTIVITY_MAP_GRID_COLS)),
  );
  const cellY = Math.min(
    ACTIVITY_MAP_GRID_ROWS - 1,
    Math.max(0, Math.floor(centerY * ACTIVITY_MAP_GRID_ROWS)),
  );

  return {
    frameWidth,
    frameHeight,
    box: [x1, y1, x2, y2],
    pixelBox: [px1, py1, px2, py2],
    cellX,
    cellY,
    centerX,
    centerY,
  };
}

export function normalizedBoxIou(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): number {
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[2], b[2]);
  const iy2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

export function parseTrackPath(raw: string): ActivityTrackPathPoint[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const points: ActivityTrackPathPoint[] = [];
    for (const item of parsed) {
      if (Array.isArray(item) && item.length >= 4) {
        points.push({
          x: Number(item[0]) || 0,
          y: Number(item[1]) || 0,
          offsetMs: Math.max(0, Math.round(Number(item[2]) || 0)),
          frameIndex: Math.max(0, Math.round(Number(item[3]) || 0)),
        });
      }
    }
    return points;
  } catch {
    return [];
  }
}

export function serializeTrackPath(points: readonly ActivityTrackPathPoint[]): string {
  const bounded =
    points.length <= MAX_TRACK_PATH_POINTS
      ? points
      : points.filter(
          (_pt, idx) =>
            idx === 0 ||
            idx === points.length - 1 ||
            idx % Math.ceil(points.length / (MAX_TRACK_PATH_POINTS - 2)) === 0,
        );
  return JSON.stringify(
    bounded
      .slice(0, MAX_TRACK_PATH_POINTS)
      .map((p) => [round4(p.x), round4(p.y), p.offsetMs, p.frameIndex]),
  );
}

export function mapTrackRow(row: EventActivityTrackRow): EventActivityTrack {
  const offsetMs = Math.max(0, Math.round(row.bestFrameOffsetMs));
  return {
    eventId: row.eventId,
    trackIndex: row.trackIndex,
    cameraId: row.cameraId,
    kind: row.kind,
    label: row.label,
    ...(row.personId ? { personId: row.personId } : {}),
    ...(row.personName ? { personName: row.personName } : {}),
    ...(row.personScore !== null ? { personScore: Number(row.personScore) } : {}),
    bestConfidence: Number(row.bestConfidence),
    firstSeenAt: Number(row.firstSeenAt),
    lastSeenAt: Number(row.lastSeenAt),
    firstFrameIndex: Number(row.firstFrameIndex),
    lastFrameIndex: Number(row.lastFrameIndex),
    bestFrameIndex: Number(row.bestFrameIndex),
    bestFrameAt: Number(row.bestFrameAt),
    bestFrameOffsetMs: offsetMs,
    bestFrameUrl: `api/events/${row.eventId}/frame?offset_ms=${offsetMs}`,
    frameSize: [Number(row.frameWidth), Number(row.frameHeight)],
    bestBox: [
      Number(row.bestBoxX1),
      Number(row.bestBoxY1),
      Number(row.bestBoxX2),
      Number(row.bestBoxY2),
    ],
    bestPixelBox: [
      Number(row.bestPixelX1),
      Number(row.bestPixelY1),
      Number(row.bestPixelX2),
      Number(row.bestPixelY2),
    ],
    sampleCount: Number(row.sampleCount),
    path: parseTrackPath(row.pathPoints),
  };
}

export function mapObservationRow(row: EventActivityObservationRow): EventActivityObservation {
  return {
    eventId: row.eventId,
    frameIndex: Number(row.frameIndex),
    trackIndex: Number(row.trackIndex),
    cameraId: row.cameraId,
    capturedAt: Number(row.capturedAt),
    frameOffsetMs: Math.max(0, Math.round(Number(row.frameOffsetMs))),
    kind: row.kind,
    label: row.label,
    confidence: Number(row.confidence),
    ...(row.personId ? { personId: row.personId } : {}),
    ...(row.personName ? { personName: row.personName } : {}),
    ...(row.personScore !== null ? { personScore: Number(row.personScore) } : {}),
    frameSize: [Number(row.frameWidth), Number(row.frameHeight)],
    box: [Number(row.boxX1), Number(row.boxY1), Number(row.boxX2), Number(row.boxY2)],
    pixelBox: [Number(row.pixelX1), Number(row.pixelY1), Number(row.pixelX2), Number(row.pixelY2)],
    cell: [Number(row.cellX), Number(row.cellY)],
  };
}
