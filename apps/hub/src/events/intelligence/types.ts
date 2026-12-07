/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export const ACTIVITY_MAP_GRID_COLS = 16;
export const ACTIVITY_MAP_GRID_ROWS = 9;
export const MAX_OBSERVATIONS_PER_EVENT = 600;
export const MAX_TRACK_PATH_POINTS = 64;

export interface ActivityObservationInput {
  readonly kind: string;
  readonly label?: string;
  readonly confidence?: number;
  readonly trackId?: number;
  readonly frameIndex?: number;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
  readonly box?: [number, number, number, number];
  readonly normalizedBox?: [number, number, number, number];
  readonly personId?: string;
  readonly personName?: string;
  readonly personScore?: number;
  readonly capturedAt: number;
}

export interface ActivityTrackPathPoint {
  readonly x: number;
  readonly y: number;
  readonly offsetMs: number;
  readonly frameIndex: number;
}

export interface EventActivityTrack {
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
  readonly path: ActivityTrackPathPoint[];
}

export interface EventActivityObservation {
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

export interface ActivityHeatmapCell {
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

export interface EventActivityMap {
  readonly eventId: string;
  readonly cameraId: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly mediaStartAt?: number;
  readonly grid: { readonly cols: number; readonly rows: number };
  readonly tracks: EventActivityTrack[];
  readonly observations: EventActivityObservation[];
  readonly heatmap: ActivityHeatmapCell[];
}

export interface CameraActivityMap {
  readonly cameraId: string;
  readonly grid: { readonly cols: number; readonly rows: number };
  readonly heatmap: ActivityHeatmapCell[];
  readonly recentTracks: EventActivityTrack[];
}

export interface EventActivitySummary {
  readonly hasMap: boolean;
  readonly trackCount: number;
  readonly labels: string[];
  readonly people: Array<{
    readonly personId?: string;
    readonly personName: string;
    readonly bestConfidence: number;
    readonly bestFrameOffsetMs: number;
  }>;
}

export interface KnownPersonSampleRecord {
  readonly id: string;
  readonly personId: string;
  readonly model: string;
  readonly dimensions: number;
  readonly embedding: number[];
  readonly sourceEventId?: string;
  readonly sourceFrameIndex?: number;
  readonly sourceBox?: [number, number, number, number];
  readonly createdAt: number;
}

export interface KnownPersonRecord {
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
