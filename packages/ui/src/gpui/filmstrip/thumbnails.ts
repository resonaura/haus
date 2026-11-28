/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';

interface Thumbnail {
  abort: AbortController;
  bitmap?: Canvas;
  loadedAt: number;
}

/** Visible-only native decoding; cancellation keeps occupying its slot until decoding finishes. */
export class NativeFilmstripThumbnails {
  private readonly entries = new Map<string, Thumbnail>();
  private readonly active = new Set<Thumbnail>();
  private visible = new Set<string>();
  private queue: string[] = [];
  private closed = false;
  constructor(
    private readonly source: (id: string, signal: AbortSignal) => string | Promise<string>,
    private readonly invalidate: () => void,
  ) {}

  setVisible(ids: string[]) {
    this.visible = new Set(ids.slice(0, 64));
    for (const [id, entry] of this.entries) {
      if (this.visible.has(id)) continue;
      entry.abort.abort();
      this.entries.delete(id);
    }
    this.queue = [...this.visible].filter((id) => !this.entries.has(id));
    this.pump();
  }

  private pump() {
    while (!this.closed && this.active.size < 4 && this.queue.length) {
      const id = this.queue.shift();
      if (!id || !this.visible.has(id) || this.entries.has(id)) continue;
      const entry: Thumbnail = { abort: new AbortController(), loadedAt: 0 };
      this.entries.set(id, entry);
      this.active.add(entry);
      void (async () => {
        try {
          const source = await this.source(id, entry.abort.signal);
          if (!source || entry.abort.signal.aborted) return;
          const image = await loadImage(source);
          if (entry.abort.signal.aborted || this.closed) return;
          const bitmap = createCanvas(172, 74);
          const scale = Math.max(172 / image.width, 74 / image.height);
          bitmap
            .getContext('2d')
            .drawImage(
              image,
              (172 - image.width * scale) / 2,
              (74 - image.height * scale) / 2,
              image.width * scale,
              image.height * scale,
            );
          entry.bitmap = bitmap;
          entry.loadedAt = performance.now();
        } catch {
          // A missing thumbnail remains a placeholder; it never fails video playback.
          entry.bitmap = undefined;
        } finally {
          this.active.delete(entry);
          if (!this.closed) {
            this.invalidate();
            this.pump();
          }
        }
      })();
    }
  }

  get(id: string, now: number) {
    const entry = this.entries.get(id);
    return entry?.bitmap
      ? {
          image: entry.bitmap,
          width: 172,
          height: 74,
          opacity: Math.min(1, (now - entry.loadedAt) / 180),
        }
      : undefined;
  }
  fading(now: number) {
    return [...this.entries.values()].some((entry) => entry.bitmap && now - entry.loadedAt < 180);
  }
  dispose() {
    this.closed = true;
    for (const entry of this.entries.values()) entry.abort.abort();
    this.entries.clear();
    this.queue = [];
  }
}
