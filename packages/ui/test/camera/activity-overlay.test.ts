/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import type { CameraEventActivityMap } from '@haus/core/transport';
import { resolveOverlayDetections } from '../../src/components/cameras/activity/overlay.js';

const sampleMap: CameraEventActivityMap = {
  eventId: '11111111-2222-3333-4444-555555555555',
  cameraId: 'camera.porch',
  startAt: 10_000,
  endAt: 20_000,
  mediaStartAt: 9_000,
  grid: { cols: 16, rows: 9 },
  tracks: [
    {
      eventId: '11111111-2222-3333-4444-555555555555',
      trackIndex: 1,
      cameraId: 'camera.porch',
      kind: 'person',
      label: 'person',
      personId: '6a57c7e9-7923-458c-90ce-b29a78fa3565',
      personName: 'Анна',
      personScore: 0.88,
      bestConfidence: 0.91,
      firstSeenAt: 10_000,
      lastSeenAt: 14_000,
      firstFrameIndex: 10,
      lastFrameIndex: 18,
      bestFrameIndex: 14,
      bestFrameAt: 12_000,
      bestFrameOffsetMs: 3_000,
      bestFrameUrl: 'api/events/11111111-2222-3333-4444-555555555555/frame?offset_ms=3000',
      frameSize: [320, 180],
      bestBox: [0.2, 0.15, 0.45, 0.85],
      bestPixelBox: [64, 27, 144, 153],
      sampleCount: 3,
      path: [
        { x: 0.25, y: 0.5, offsetMs: 1_000, frameIndex: 10 },
        { x: 0.325, y: 0.5, offsetMs: 3_000, frameIndex: 14 },
      ],
    },
    {
      eventId: '11111111-2222-3333-4444-555555555555',
      trackIndex: 2,
      cameraId: 'camera.porch',
      kind: 'package',
      label: 'package',
      bestConfidence: 0.78,
      firstSeenAt: 15_000,
      lastSeenAt: 19_000,
      firstFrameIndex: 22,
      lastFrameIndex: 30,
      bestFrameIndex: 25,
      bestFrameAt: 16_000,
      bestFrameOffsetMs: 7_000,
      bestFrameUrl: 'api/events/11111111-2222-3333-4444-555555555555/frame?offset_ms=7000',
      frameSize: [320, 180],
      bestBox: [0.6, 0.65, 0.75, 0.85],
      bestPixelBox: [192, 117, 240, 153],
      sampleCount: 1,
      path: [{ x: 0.675, y: 0.75, offsetMs: 7_000, frameIndex: 25 }],
    },
  ],
  observations: [
    {
      eventId: '11111111-2222-3333-4444-555555555555',
      frameIndex: 10,
      trackIndex: 1,
      cameraId: 'camera.porch',
      capturedAt: 10_000,
      frameOffsetMs: 1_000,
      kind: 'person',
      label: 'person',
      confidence: 0.8,
      personId: '6a57c7e9-7923-458c-90ce-b29a78fa3565',
      personName: 'Анна',
      personScore: 0.85,
      frameSize: [320, 180],
      box: [0.1, 0.15, 0.35, 0.85],
      pixelBox: [32, 27, 112, 153],
      cell: [3, 4],
    },
    {
      eventId: '11111111-2222-3333-4444-555555555555',
      frameIndex: 14,
      trackIndex: 1,
      cameraId: 'camera.porch',
      capturedAt: 12_000,
      frameOffsetMs: 3_000,
      kind: 'person',
      label: 'person',
      confidence: 0.91,
      personId: '6a57c7e9-7923-458c-90ce-b29a78fa3565',
      personName: 'Анна',
      personScore: 0.88,
      frameSize: [320, 180],
      box: [0.2, 0.15, 0.45, 0.85],
      pixelBox: [64, 27, 144, 153],
      cell: [5, 4],
    },
  ],
  heatmap: [{ cellX: 5, cellY: 4, count: 2, kinds: ['person'] }],
};

describe('CameraActivityOverlay detection resolution', () => {
  it('returns best keyframes for every track when no playback offset is supplied', () => {
    const boxes = resolveOverlayDetections(sampleMap);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toMatchObject({
      trackIndex: 1,
      frameIndex: 14,
      personName: 'Анна',
      box: [0.2, 0.15, 0.45, 0.85],
    });
    expect(boxes[1]).toMatchObject({
      trackIndex: 2,
      frameIndex: 25,
      kind: 'package',
      box: [0.6, 0.65, 0.75, 0.85],
    });
  });

  it('selects the closest frame observation within the playback sync window', () => {
    const early = resolveOverlayDetections(sampleMap, 1_150, 1_200);
    expect(early).toHaveLength(1);
    expect(early[0]).toMatchObject({
      trackIndex: 1,
      frameIndex: 10,
      box: [0.1, 0.15, 0.35, 0.85],
    });

    const later = resolveOverlayDetections(sampleMap, 2_850, 1_200);
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({
      trackIndex: 1,
      frameIndex: 14,
      box: [0.2, 0.15, 0.45, 0.85],
    });
  });

  it('falls back to track keyframes when observations are outside window and hides far timestamps', () => {
    const pkg = resolveOverlayDetections(sampleMap, 7_200, 1_000);
    expect(pkg).toHaveLength(1);
    expect(pkg[0]).toMatchObject({ trackIndex: 2, kind: 'package', frameIndex: 25 });

    expect(resolveOverlayDetections(sampleMap, 45_000, 1_000)).toEqual([]);
  });
});
