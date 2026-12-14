/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { EntitySchema } from 'typeorm';

export interface ActivityKnownPersonRow {
  id: string;
  name: string;
  notes: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number | null;
  lastCameraId: string | null;
  seenCount: number;
}

export interface ActivityPersonSampleRow {
  id: string;
  personId: string;
  model: string;
  dimensions: number;
  embedding: string;
  sourceEventId: string | null;
  sourceFrameIndex: number | null;
  sourceBox: string | null;
  createdAt: number;
}

export interface EventActivityTrackRow {
  eventId: string;
  trackIndex: number;
  cameraId: string;
  kind: string;
  label: string;
  personId: string | null;
  personName: string | null;
  personScore: number | null;
  bestConfidence: number;
  firstSeenAt: number;
  lastSeenAt: number;
  firstFrameIndex: number;
  lastFrameIndex: number;
  bestFrameIndex: number;
  bestFrameAt: number;
  bestFrameOffsetMs: number;
  frameWidth: number;
  frameHeight: number;
  bestBoxX1: number;
  bestBoxY1: number;
  bestBoxX2: number;
  bestBoxY2: number;
  bestPixelX1: number;
  bestPixelY1: number;
  bestPixelX2: number;
  bestPixelY2: number;
  sampleCount: number;
  pathPoints: string;
}

export interface EventActivityObservationRow {
  eventId: string;
  frameIndex: number;
  trackIndex: number;
  cameraId: string;
  capturedAt: number;
  frameOffsetMs: number;
  kind: string;
  label: string;
  confidence: number;
  personId: string | null;
  personName: string | null;
  personScore: number | null;
  frameWidth: number;
  frameHeight: number;
  boxX1: number;
  boxY1: number;
  boxX2: number;
  boxY2: number;
  pixelX1: number;
  pixelY1: number;
  pixelX2: number;
  pixelY2: number;
  cellX: number;
  cellY: number;
}

export interface CameraActivityHeatmapRow {
  cameraId: string;
  kind: string;
  cellX: number;
  cellY: number;
  hitCount: number;
  lastSeenAt: number;
  lastEventId: string | null;
  lastFrameIndex: number | null;
  lastBoxX1: number | null;
  lastBoxY1: number | null;
  lastBoxX2: number | null;
  lastBoxY2: number | null;
}

export const ActivityKnownPersonEntity = new EntitySchema<ActivityKnownPersonRow>({
  name: 'ActivityKnownPerson',
  tableName: 'activity_known_people',
  columns: {
    id: { type: 'text', primary: true },
    name: { type: 'text' },
    notes: { type: 'text', nullable: true },
    enabled: { type: 'boolean', default: true },
    createdAt: { type: 'integer', name: 'created_at' },
    updatedAt: { type: 'integer', name: 'updated_at' },
    lastSeenAt: { type: 'integer', name: 'last_seen_at', nullable: true },
    lastCameraId: { type: 'text', name: 'last_camera_id', nullable: true },
    seenCount: { type: 'integer', name: 'seen_count', default: 0 },
  },
  indices: [{ name: 'activity_known_people_name', columns: ['name'] }],
});

export const ActivityPersonSampleEntity = new EntitySchema<ActivityPersonSampleRow>({
  name: 'ActivityPersonSample',
  tableName: 'activity_person_samples',
  columns: {
    id: { type: 'text', primary: true },
    personId: { type: 'text', name: 'person_id' },
    model: { type: 'text' },
    dimensions: { type: 'integer' },
    embedding: { type: 'text' },
    sourceEventId: { type: 'text', name: 'source_event_id', nullable: true },
    sourceFrameIndex: { type: 'integer', name: 'source_frame_index', nullable: true },
    sourceBox: { type: 'text', name: 'source_box', nullable: true },
    createdAt: { type: 'integer', name: 'created_at' },
  },
  indices: [{ name: 'activity_person_samples_person', columns: ['personId', 'model'] }],
});

export const EventActivityTrackEntity = new EntitySchema<EventActivityTrackRow>({
  name: 'EventActivityTrack',
  tableName: 'event_activity_tracks',
  columns: {
    eventId: { type: 'text', name: 'event_id', primary: true },
    trackIndex: { type: 'integer', name: 'track_index', primary: true },
    cameraId: { type: 'text', name: 'camera_id' },
    kind: { type: 'text' },
    label: { type: 'text' },
    personId: { type: 'text', name: 'person_id', nullable: true },
    personName: { type: 'text', name: 'person_name', nullable: true },
    personScore: { type: 'real', name: 'person_score', nullable: true },
    bestConfidence: { type: 'real', name: 'best_confidence' },
    firstSeenAt: { type: 'integer', name: 'first_seen_at' },
    lastSeenAt: { type: 'integer', name: 'last_seen_at' },
    firstFrameIndex: { type: 'integer', name: 'first_frame_index' },
    lastFrameIndex: { type: 'integer', name: 'last_frame_index' },
    bestFrameIndex: { type: 'integer', name: 'best_frame_index' },
    bestFrameAt: { type: 'integer', name: 'best_frame_at' },
    bestFrameOffsetMs: { type: 'integer', name: 'best_frame_offset_ms' },
    frameWidth: { type: 'integer', name: 'frame_width' },
    frameHeight: { type: 'integer', name: 'frame_height' },
    bestBoxX1: { type: 'real', name: 'best_box_x1' },
    bestBoxY1: { type: 'real', name: 'best_box_y1' },
    bestBoxX2: { type: 'real', name: 'best_box_x2' },
    bestBoxY2: { type: 'real', name: 'best_box_y2' },
    bestPixelX1: { type: 'integer', name: 'best_pixel_x1' },
    bestPixelY1: { type: 'integer', name: 'best_pixel_y1' },
    bestPixelX2: { type: 'integer', name: 'best_pixel_x2' },
    bestPixelY2: { type: 'integer', name: 'best_pixel_y2' },
    sampleCount: { type: 'integer', name: 'sample_count', default: 1 },
    pathPoints: { type: 'text', name: 'path_points' },
  },
  indices: [
    { name: 'event_activity_tracks_camera_time', columns: ['cameraId', 'firstSeenAt'] },
    { name: 'event_activity_tracks_kind', columns: ['cameraId', 'kind', 'firstSeenAt'] },
    { name: 'event_activity_tracks_person', columns: ['personId', 'firstSeenAt'] },
  ],
});

export const EventActivityObservationEntity = new EntitySchema<EventActivityObservationRow>({
  name: 'EventActivityObservation',
  tableName: 'event_activity_observations',
  columns: {
    eventId: { type: 'text', name: 'event_id', primary: true },
    frameIndex: { type: 'integer', name: 'frame_index', primary: true },
    trackIndex: { type: 'integer', name: 'track_index', primary: true },
    cameraId: { type: 'text', name: 'camera_id' },
    capturedAt: { type: 'integer', name: 'captured_at' },
    frameOffsetMs: { type: 'integer', name: 'frame_offset_ms' },
    kind: { type: 'text' },
    label: { type: 'text' },
    confidence: { type: 'real' },
    personId: { type: 'text', name: 'person_id', nullable: true },
    personName: { type: 'text', name: 'person_name', nullable: true },
    personScore: { type: 'real', name: 'person_score', nullable: true },
    frameWidth: { type: 'integer', name: 'frame_width' },
    frameHeight: { type: 'integer', name: 'frame_height' },
    boxX1: { type: 'real', name: 'box_x1' },
    boxY1: { type: 'real', name: 'box_y1' },
    boxX2: { type: 'real', name: 'box_x2' },
    boxY2: { type: 'real', name: 'box_y2' },
    pixelX1: { type: 'integer', name: 'pixel_x1' },
    pixelY1: { type: 'integer', name: 'pixel_y1' },
    pixelX2: { type: 'integer', name: 'pixel_x2' },
    pixelY2: { type: 'integer', name: 'pixel_y2' },
    cellX: { type: 'integer', name: 'cell_x' },
    cellY: { type: 'integer', name: 'cell_y' },
  },
  indices: [
    { name: 'event_activity_obs_event_offset', columns: ['eventId', 'frameOffsetMs'] },
    { name: 'event_activity_obs_camera_cell', columns: ['cameraId', 'kind', 'cellX', 'cellY'] },
    { name: 'event_activity_obs_camera_time', columns: ['cameraId', 'capturedAt'] },
  ],
});

export const CameraActivityHeatmapEntity = new EntitySchema<CameraActivityHeatmapRow>({
  name: 'CameraActivityHeatmap',
  tableName: 'camera_activity_heatmap',
  columns: {
    cameraId: { type: 'text', name: 'camera_id', primary: true },
    kind: { type: 'text', primary: true },
    cellX: { type: 'integer', name: 'cell_x', primary: true },
    cellY: { type: 'integer', name: 'cell_y', primary: true },
    hitCount: { type: 'integer', name: 'hit_count', default: 0 },
    lastSeenAt: { type: 'integer', name: 'last_seen_at' },
    lastEventId: { type: 'text', name: 'last_event_id', nullable: true },
    lastFrameIndex: { type: 'integer', name: 'last_frame_index', nullable: true },
    lastBoxX1: { type: 'real', name: 'last_box_x1', nullable: true },
    lastBoxY1: { type: 'real', name: 'last_box_y1', nullable: true },
    lastBoxX2: { type: 'real', name: 'last_box_x2', nullable: true },
    lastBoxY2: { type: 'real', name: 'last_box_y2', nullable: true },
  },
  indices: [{ name: 'camera_activity_heatmap_cam', columns: ['cameraId', 'lastSeenAt'] }],
});

export const activityIntelligenceEntities = [
  ActivityKnownPersonEntity,
  ActivityPersonSampleEntity,
  EventActivityTrackEntity,
  EventActivityObservationEntity,
  CameraActivityHeatmapEntity,
];
