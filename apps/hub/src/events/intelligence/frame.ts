/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import { readFile, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractVideoSnapshot } from '@haus/media';
import type { RecordingStore } from '../recording.store.js';

const MAX_CACHED_FRAMES = 48;

interface CachedFrame {
  readonly buffer: Buffer;
  readonly at: number;
}

/**
 * Extracts exact timestamped JPEG frames from recorded events via @haus/media with a bounded
 * in-memory LRU cache so Raspberry Pi CPU isn't repeatedly hit by repeated map inspections.
 */
export class EventFrameExtractor {
  private readonly cache = new Map<string, CachedFrame>();

  async extract(
    store: RecordingStore,
    eventId: string,
    options: { offsetMs?: number; frameIndex?: number; width?: number },
  ): Promise<{ buffer: Buffer; offsetMs: number } | null> {
    const event = await store.get(eventId);
    if (!event || event.status !== 'ready') return null;

    let offsetMs =
      typeof options.offsetMs === 'number' && Number.isFinite(options.offsetMs)
        ? Math.max(0, Math.round(options.offsetMs))
        : undefined;

    if (offsetMs === undefined && typeof options.frameIndex === 'number') {
      const map = await store.intelligence.getEventMap(eventId);
      const matchObs = map?.observations.find((obs) => obs.frameIndex === options.frameIndex);
      if (matchObs) {
        offsetMs = matchObs.frameOffsetMs;
      } else {
        const matchTrack = map?.tracks.find((t) => t.bestFrameIndex === options.frameIndex);
        if (matchTrack) offsetMs = matchTrack.bestFrameOffsetMs;
      }
    }

    const clampedOffsetMs = Math.min(
      Math.max(0, Math.round((event.duration || 0) * 1000)),
      offsetMs ?? 0,
    );
    const width =
      typeof options.width === 'number' && Number.isInteger(options.width)
        ? Math.min(1280, Math.max(160, options.width))
        : 640;

    // Quantize cache key to 100ms buckets for high hit rate on scrubbing/re-opens.
    const bucket = Math.round(clampedOffsetMs / 100) * 100;
    const cacheKey = `${eventId}:${bucket}:${width}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return { buffer: cached.buffer, offsetMs: clampedOffsetMs };
    }

    const extension = event.playbackBytes > 0 ? 'playback.mp4' : 'mp4';
    const videoPath = store.path(eventId, extension);
    const unpin = await store.pinMedia(eventId);
    const tempOutput = join(tmpdir(), `haus-frame-${randomUUID()}.jpg`);

    try {
      await stat(videoPath);
      await extractVideoSnapshot(videoPath, tempOutput, {
        timestamp: clampedOffsetMs / 1000,
        width,
        timeout: 12_000,
      });
      const buffer = await readFile(tempOutput);
      if (buffer.length === 0) return null;

      this.cache.set(cacheKey, { buffer, at: Date.now() });
      while (this.cache.size > MAX_CACHED_FRAMES) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      return { buffer, offsetMs: clampedOffsetMs };
    } catch {
      return null;
    } finally {
      unpin();
      await unlink(tempOutput).catch(() => {});
    }
  }
}
