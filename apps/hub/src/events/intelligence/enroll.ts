/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { stat } from 'node:fs/promises';
import { extractPersonEmbedding, type ExtractedEmbeddingResult } from '@haus/ai';
import { extractRawBgrFrame } from '@haus/media/pipeline';
import type { RecordingStore } from '../recording.store.js';

const MAX_UPLOAD_IMAGE_BYTES = 4 * 1024 * 1024;

function normalizedToPixelBox(
  box: readonly [number, number, number, number] | undefined,
  width: number,
  height: number,
): [number, number, number, number] | undefined {
  if (!box || box.length !== 4) return undefined;
  const nums = box.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  const isNormalized = nums.every((n) => n >= 0 && n <= 1.001);
  if (isNormalized) {
    const x1 = Math.max(0, Math.min(width - 1, Math.round(nums[0]! * width)));
    const y1 = Math.max(0, Math.min(height - 1, Math.round(nums[1]! * height)));
    const x2 = Math.max(x1 + 1, Math.min(width, Math.round(nums[2]! * width)));
    const y2 = Math.max(y1 + 1, Math.min(height, Math.round(nums[3]! * height)));
    return [x1, y1, x2, y2];
  }
  const x1 = Math.max(0, Math.min(width - 1, Math.round(nums[0]!)));
  const y1 = Math.max(0, Math.min(height - 1, Math.round(nums[1]!)));
  const x2 = Math.max(x1 + 1, Math.min(width, Math.round(nums[2]!)));
  const y2 = Math.max(y1 + 1, Math.min(height, Math.round(nums[3]!)));
  return [x1, y1, x2, y2];
}

export async function extractEmbeddingFromEvent(
  store: RecordingStore,
  input: {
    eventId: string;
    trackIndex?: number;
    frameIndex?: number;
    offsetMs?: number;
    box?: [number, number, number, number];
  },
): Promise<{
  extracted: ExtractedEmbeddingResult;
  frameIndex?: number;
  normalizedBox?: [number, number, number, number];
  trackIndex?: number;
}> {
  const event = await store.get(input.eventId);
  if (!event || event.status !== 'ready') throw Error('event_not_found');

  const map = await store.intelligence.getEventMap(input.eventId);
  let offsetMs = input.offsetMs;
  let box = input.box;
  let frameIndex = input.frameIndex;
  let trackIndex = input.trackIndex;

  if (map) {
    if (trackIndex !== undefined) {
      const track = map.tracks.find((t) => t.trackIndex === trackIndex);
      if (track) {
        offsetMs ??= track.bestFrameOffsetMs;
        frameIndex ??= track.bestFrameIndex;
        box ??= track.bestBox;
      }
    } else if (frameIndex !== undefined) {
      const obs = map.observations.find((o) => o.frameIndex === frameIndex);
      if (obs) {
        offsetMs ??= obs.frameOffsetMs;
        box ??= obs.box;
        trackIndex = obs.trackIndex;
      }
    } else {
      const personTrack = map.tracks.find((t) => t.kind === 'person') ?? map.tracks[0];
      if (personTrack) {
        offsetMs ??= personTrack.bestFrameOffsetMs;
        frameIndex ??= personTrack.bestFrameIndex;
        box ??= personTrack.bestBox;
        trackIndex = personTrack.trackIndex;
      }
    }
  }

  const ext = event.playbackBytes > 0 ? 'playback.mp4' : 'mp4';
  const videoPath = store.path(input.eventId, ext);
  const unpin = await store.pinMedia(input.eventId);
  try {
    await stat(videoPath);
    const bgrFrame = await extractRawBgrFrame({
      inputPath: videoPath,
      timestampSeconds: Math.max(0, (offsetMs ?? 0) / 1000),
      width: 320,
      height: 180,
    });
    const pixelBox = normalizedToPixelBox(box, 320, 180);
    const extracted = await extractPersonEmbedding({
      bgrFrame,
      width: 320,
      height: 180,
      box: pixelBox,
    });
    const normalizedBox: [number, number, number, number] | undefined = pixelBox
      ? [
          Math.round((pixelBox[0] / 320) * 10000) / 10000,
          Math.round((pixelBox[1] / 180) * 10000) / 10000,
          Math.round((pixelBox[2] / 320) * 10000) / 10000,
          Math.round((pixelBox[3] / 180) * 10000) / 10000,
        ]
      : undefined;
    return { extracted, frameIndex, normalizedBox, trackIndex };
  } finally {
    unpin();
  }
}

export async function extractEmbeddingFromImageBase64(
  imageBase64: string,
  box?: [number, number, number, number],
): Promise<{
  extracted: ExtractedEmbeddingResult;
  normalizedBox?: [number, number, number, number];
}> {
  const cleaned = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_UPLOAD_IMAGE_BYTES) {
    throw Error('invalid_person_image');
  }
  const bgrFrame = await extractRawBgrFrame({
    imageBuffer: buffer,
    width: 320,
    height: 180,
  });
  const pixelBox = normalizedToPixelBox(box, 320, 180);
  const extracted = await extractPersonEmbedding({
    bgrFrame,
    width: 320,
    height: 180,
    box: pixelBox,
  });
  const normalizedBox: [number, number, number, number] | undefined = pixelBox
    ? [
        Math.round((pixelBox[0] / 320) * 10000) / 10000,
        Math.round((pixelBox[1] / 180) * 10000) / 10000,
        Math.round((pixelBox[2] / 320) * 10000) / 10000,
        Math.round((pixelBox[3] / 180) * 10000) / 10000,
      ]
    : undefined;
  return { extracted, normalizedBox };
}
