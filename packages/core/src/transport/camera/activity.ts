/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { isRecord } from '../../record.js';

export type ActivityTargetKind = 'person' | 'pet' | 'vehicle' | 'package' | 'object' | 'motion';
export type ActivityPerformanceProfile = 'eco' | 'balanced' | 'accurate';

export interface CameraEventActivitySummaryPerson {
  readonly personId?: string;
  readonly personName: string;
  readonly bestConfidence: number;
  readonly bestFrameOffsetMs: number;
}

export interface CameraEventActivitySummary {
  readonly hasMap: boolean;
  readonly trackCount: number;
  readonly labels: string[];
  readonly people: CameraEventActivitySummaryPerson[];
}

export interface CameraEventTrackPathPoint {
  readonly x: number;
  readonly y: number;
  readonly offsetMs: number;
  readonly frameIndex: number;
}

export interface CameraEventTrack {
  readonly eventId: string;
  readonly trackIndex: number;
  readonly cameraId: string;
  readonly kind: string;
  readonly label: string;
  readonly personId?: string;
  readonly personName?: string;
  readonly personScore?: number;
  readonly bestConfidence: number;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly firstFrameIndex: number;
  readonly lastFrameIndex: number;
  readonly bestFrameIndex: number;
  readonly bestFrameAt: number;
  readonly bestFrameOffsetMs: number;
  readonly bestFrameUrl: string;
  readonly frameSize: [number, number];
  readonly bestBox: [number, number, number, number];
  readonly bestPixelBox: [number, number, number, number];
  readonly sampleCount: number;
  readonly path: CameraEventTrackPathPoint[];
}

export interface CameraEventObservation {
  readonly eventId: string;
  readonly frameIndex: number;
  readonly trackIndex: number;
  readonly cameraId: string;
  readonly capturedAt: number;
  readonly frameOffsetMs: number;
  readonly kind: string;
  readonly label: string;
  readonly confidence: number;
  readonly personId?: string;
  readonly personName?: string;
  readonly personScore?: number;
  readonly frameSize: [number, number];
  readonly box: [number, number, number, number];
  readonly pixelBox: [number, number, number, number];
  readonly cell: [number, number];
}

export interface CameraActivityHeatmapCell {
  readonly cellX: number;
  readonly cellY: number;
  readonly count: number;
  readonly kind?: string;
  readonly kinds?: string[];
  readonly lastSeenAt?: number;
  readonly lastEventId?: string;
  readonly lastFrameIndex?: number;
  readonly lastBox?: [number, number, number, number];
}

export interface CameraEventActivityMap {
  readonly eventId: string;
  readonly cameraId: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly mediaStartAt?: number;
  readonly grid: { readonly cols: number; readonly rows: number };
  readonly tracks: CameraEventTrack[];
  readonly observations: CameraEventObservation[];
  readonly heatmap: CameraActivityHeatmapCell[];
}

export interface CameraActivityMap {
  readonly cameraId: string;
  readonly grid: { readonly cols: number; readonly rows: number };
  readonly heatmap: CameraActivityHeatmapCell[];
  readonly recentTracks: CameraEventTrack[];
}

export interface ActivityKnownPerson {
  readonly id: string;
  readonly name: string;
  readonly notes?: string;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastSeenAt?: number;
  readonly lastCameraId?: string;
  readonly seenCount: number;
  readonly sampleCount: number;
  readonly models: string[];
}

export interface ActivityCapabilities {
  readonly ortAvailable: boolean;
  readonly objectModelLoaded: boolean;
  readonly faceDetectLoaded: boolean;
  readonly faceRecLoaded: boolean;
  readonly objectBackend: string;
  readonly personBackend: string;
}

const VALID_TARGETS = new Set<string>(['person', 'pet', 'vehicle', 'package', 'object', 'motion']);

export function parseActivityTargets(raw: unknown): ActivityTargetKind[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const targets = [
    ...new Set(
      raw
        .map((item) => (item === 'animal' ? 'pet' : item))
        .filter(
          (item): item is ActivityTargetKind => typeof item === 'string' && VALID_TARGETS.has(item),
        ),
    ),
  ];
  return targets.length ? targets : undefined;
}

export function parseActivityProfile(raw: unknown): ActivityPerformanceProfile | undefined {
  return raw === 'eco' || raw === 'balanced' || raw === 'accurate' ? raw : undefined;
}

export function parseEventActivitySummary(raw: unknown): CameraEventActivitySummary | undefined {
  if (!isRecord(raw)) return undefined;
  const trackCount =
    typeof raw.trackCount === 'number' && Number.isFinite(raw.trackCount) ? raw.trackCount : 0;
  const labels = Array.isArray(raw.labels)
    ? raw.labels.filter((item): item is string => typeof item === 'string')
    : [];
  const people: CameraEventActivitySummaryPerson[] = [];
  if (Array.isArray(raw.people)) {
    for (const item of raw.people) {
      if (isRecord(item) && typeof item.personName === 'string') {
        people.push({
          ...(typeof item.personId === 'string' ? { personId: item.personId } : {}),
          personName: item.personName,
          bestConfidence: typeof item.bestConfidence === 'number' ? item.bestConfidence : 0,
          bestFrameOffsetMs:
            typeof item.bestFrameOffsetMs === 'number' ? item.bestFrameOffsetMs : 0,
        });
      }
    }
  }
  return {
    hasMap: raw.hasMap === true || trackCount > 0,
    trackCount,
    labels,
    people,
  };
}

function asBox4(raw: unknown): [number, number, number, number] | undefined {
  if (
    !Array.isArray(raw) ||
    raw.length !== 4 ||
    !raw.every((n): n is number => typeof n === 'number' && Number.isFinite(n))
  ) {
    return undefined;
  }
  return [raw[0], raw[1], raw[2], raw[3]];
}

function asPair(raw: unknown): [number, number] | undefined {
  if (
    !Array.isArray(raw) ||
    raw.length !== 2 ||
    !raw.every((n): n is number => typeof n === 'number' && Number.isFinite(n))
  ) {
    return undefined;
  }
  return [raw[0], raw[1]];
}

function parseTrack(raw: unknown): CameraEventTrack | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.eventId !== 'string' ||
    typeof raw.trackIndex !== 'number' ||
    typeof raw.cameraId !== 'string' ||
    typeof raw.kind !== 'string' ||
    typeof raw.label !== 'string'
  ) {
    return undefined;
  }
  const bestBox = asBox4(raw.bestBox) ?? [0, 0, 1, 1];
  const bestPixelBox = asBox4(raw.bestPixelBox) ?? [0, 0, 0, 0];
  const frameSize = asPair(raw.frameSize) ?? [320, 180];
  const path: CameraEventTrackPathPoint[] = [];
  if (Array.isArray(raw.path)) {
    for (const point of raw.path) {
      if (
        isRecord(point) &&
        typeof point.x === 'number' &&
        typeof point.y === 'number' &&
        typeof point.offsetMs === 'number' &&
        typeof point.frameIndex === 'number'
      ) {
        path.push({
          x: point.x,
          y: point.y,
          offsetMs: point.offsetMs,
          frameIndex: point.frameIndex,
        });
      }
    }
  }
  return {
    eventId: raw.eventId,
    trackIndex: raw.trackIndex,
    cameraId: raw.cameraId,
    kind: raw.kind,
    label: raw.label,
    ...(typeof raw.personId === 'string' ? { personId: raw.personId } : {}),
    ...(typeof raw.personName === 'string' ? { personName: raw.personName } : {}),
    ...(typeof raw.personScore === 'number' ? { personScore: raw.personScore } : {}),
    bestConfidence: typeof raw.bestConfidence === 'number' ? raw.bestConfidence : 0,
    firstSeenAt: typeof raw.firstSeenAt === 'number' ? raw.firstSeenAt : 0,
    lastSeenAt: typeof raw.lastSeenAt === 'number' ? raw.lastSeenAt : 0,
    firstFrameIndex: typeof raw.firstFrameIndex === 'number' ? raw.firstFrameIndex : 0,
    lastFrameIndex: typeof raw.lastFrameIndex === 'number' ? raw.lastFrameIndex : 0,
    bestFrameIndex: typeof raw.bestFrameIndex === 'number' ? raw.bestFrameIndex : 0,
    bestFrameAt: typeof raw.bestFrameAt === 'number' ? raw.bestFrameAt : 0,
    bestFrameOffsetMs: typeof raw.bestFrameOffsetMs === 'number' ? raw.bestFrameOffsetMs : 0,
    bestFrameUrl: typeof raw.bestFrameUrl === 'string' ? raw.bestFrameUrl : '',
    frameSize,
    bestBox,
    bestPixelBox,
    sampleCount: typeof raw.sampleCount === 'number' ? raw.sampleCount : 0,
    path,
  };
}

function parseObservation(raw: unknown): CameraEventObservation | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.eventId !== 'string' ||
    typeof raw.frameIndex !== 'number' ||
    typeof raw.trackIndex !== 'number' ||
    typeof raw.cameraId !== 'string' ||
    typeof raw.kind !== 'string'
  ) {
    return undefined;
  }
  return {
    eventId: raw.eventId,
    frameIndex: raw.frameIndex,
    trackIndex: raw.trackIndex,
    cameraId: raw.cameraId,
    capturedAt: typeof raw.capturedAt === 'number' ? raw.capturedAt : 0,
    frameOffsetMs: typeof raw.frameOffsetMs === 'number' ? raw.frameOffsetMs : 0,
    kind: raw.kind,
    label: typeof raw.label === 'string' ? raw.label : raw.kind,
    confidence: typeof raw.confidence === 'number' ? raw.confidence : 0,
    ...(typeof raw.personId === 'string' ? { personId: raw.personId } : {}),
    ...(typeof raw.personName === 'string' ? { personName: raw.personName } : {}),
    ...(typeof raw.personScore === 'number' ? { personScore: raw.personScore } : {}),
    frameSize: asPair(raw.frameSize) ?? [320, 180],
    box: asBox4(raw.box) ?? [0, 0, 1, 1],
    pixelBox: asBox4(raw.pixelBox) ?? [0, 0, 0, 0],
    cell: asPair(raw.cell) ?? [0, 0],
  };
}

function parseHeatmapCell(raw: unknown): CameraActivityHeatmapCell | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.cellX !== 'number' ||
    typeof raw.cellY !== 'number' ||
    typeof raw.count !== 'number'
  ) {
    return undefined;
  }
  return {
    cellX: raw.cellX,
    cellY: raw.cellY,
    count: raw.count,
    ...(typeof raw.kind === 'string' ? { kind: raw.kind } : {}),
    ...(Array.isArray(raw.kinds)
      ? { kinds: raw.kinds.filter((item): item is string => typeof item === 'string') }
      : {}),
    ...(typeof raw.lastSeenAt === 'number' ? { lastSeenAt: raw.lastSeenAt } : {}),
    ...(typeof raw.lastEventId === 'string' ? { lastEventId: raw.lastEventId } : {}),
    ...(typeof raw.lastFrameIndex === 'number' ? { lastFrameIndex: raw.lastFrameIndex } : {}),
    ...(asBox4(raw.lastBox) ? { lastBox: asBox4(raw.lastBox) } : {}),
  };
}

export function parseEventActivityMap(raw: unknown): CameraEventActivityMap | undefined {
  if (!isRecord(raw) || typeof raw.eventId !== 'string' || typeof raw.cameraId !== 'string') {
    return undefined;
  }
  const grid = isRecord(raw.grid)
    ? {
        cols: typeof raw.grid.cols === 'number' ? raw.grid.cols : 16,
        rows: typeof raw.grid.rows === 'number' ? raw.grid.rows : 9,
      }
    : { cols: 16, rows: 9 };
  return {
    eventId: raw.eventId,
    cameraId: raw.cameraId,
    startAt: typeof raw.startAt === 'number' ? raw.startAt : 0,
    endAt: typeof raw.endAt === 'number' ? raw.endAt : 0,
    ...(typeof raw.mediaStartAt === 'number' ? { mediaStartAt: raw.mediaStartAt } : {}),
    grid,
    tracks: Array.isArray(raw.tracks)
      ? raw.tracks.flatMap((item) => {
          const parsed = parseTrack(item);
          return parsed ? [parsed] : [];
        })
      : [],
    observations: Array.isArray(raw.observations)
      ? raw.observations.flatMap((item) => {
          const parsed = parseObservation(item);
          return parsed ? [parsed] : [];
        })
      : [],
    heatmap: Array.isArray(raw.heatmap)
      ? raw.heatmap.flatMap((item) => {
          const parsed = parseHeatmapCell(item);
          return parsed ? [parsed] : [];
        })
      : [],
  };
}

export function parseCameraActivityMap(raw: unknown): CameraActivityMap | undefined {
  if (!isRecord(raw) || typeof raw.cameraId !== 'string') return undefined;
  const grid = isRecord(raw.grid)
    ? {
        cols: typeof raw.grid.cols === 'number' ? raw.grid.cols : 16,
        rows: typeof raw.grid.rows === 'number' ? raw.grid.rows : 9,
      }
    : { cols: 16, rows: 9 };
  return {
    cameraId: raw.cameraId,
    grid,
    heatmap: Array.isArray(raw.heatmap)
      ? raw.heatmap.flatMap((item) => {
          const parsed = parseHeatmapCell(item);
          return parsed ? [parsed] : [];
        })
      : [],
    recentTracks: Array.isArray(raw.recentTracks)
      ? raw.recentTracks.flatMap((item) => {
          const parsed = parseTrack(item);
          return parsed ? [parsed] : [];
        })
      : [],
  };
}

export function parseKnownPerson(raw: unknown): ActivityKnownPerson | undefined {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string') {
    return undefined;
  }
  return {
    id: raw.id,
    name: raw.name,
    ...(typeof raw.notes === 'string' ? { notes: raw.notes } : {}),
    enabled: raw.enabled !== false,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    ...(typeof raw.lastSeenAt === 'number' ? { lastSeenAt: raw.lastSeenAt } : {}),
    ...(typeof raw.lastCameraId === 'string' ? { lastCameraId: raw.lastCameraId } : {}),
    seenCount: typeof raw.seenCount === 'number' ? raw.seenCount : 0,
    sampleCount: typeof raw.sampleCount === 'number' ? raw.sampleCount : 0,
    models: Array.isArray(raw.models)
      ? raw.models.filter((item): item is string => typeof item === 'string')
      : [],
  };
}
