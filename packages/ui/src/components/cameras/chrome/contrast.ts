/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostPixelSample } from '../../../renderers/host-media.js';

export type CameraChromeRegion = 'view' | 'date' | 'tools';
type Fit = 'cover' | 'contain' | 'fill';
interface Region {
  anchor: 'left' | 'center' | 'right';
  inset: number;
  width: number;
  height: number;
}

const linear = Float64Array.from({ length: 256 }, (_, value) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Small, local luminance map; full-resolution frames are never retained. */
export class CameraChromeContrast {
  private readonly listeners = new Set<() => void>();
  private readonly regions = new Map<CameraChromeRegion, Region>();
  private readonly dark = new Map<CameraChromeRegion, boolean>();
  private readonly pending = new Map<CameraChromeRegion, number>();
  private size = { width: 0, height: 0 };
  private image?: { values: Float64Array; aspect: number; fit: Fit; ambient: boolean };
  private source?: symbol;
  private sampledAt = -Infinity;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  isDark(region: CameraChromeRegion): boolean { return this.dark.get(region) ?? false; }
  hasSample(): boolean { return this.image !== undefined; }

  setSize(size: { width: number; height: number }): void {
    if (this.size.width === size.width && this.size.height === size.height) return;
    this.size = size;
    this.evaluate(performance.now(), true);
  }

  setRegion(name: CameraChromeRegion, region: Region): void {
    const old = this.regions.get(name);
    if (old?.width === region.width && old.height === region.height && old.anchor === region.anchor) return;
    this.regions.set(name, region);
    this.evaluate(performance.now(), true);
  }

  clear(source: symbol): void {
    if (this.source !== source) return;
    this.image = undefined;
    this.source = undefined;
    this.sampledAt = -Infinity;
    this.dark.clear();
    this.pending.clear();
    for (const listener of this.listeners) listener();
  }

  sample(source: symbol, frame: HostPixelSample, fit: Fit, ambient: boolean, now = performance.now()): void {
    const fresh = source !== this.source;
    if (!fresh && now - this.sampledAt < 250) return;
    if (frame.width < 1 || frame.height < 1 || frame.pixels.length < frame.width * frame.height * 4) return;
    const values = new Float64Array(64 * 36);
    for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) {
      const sx = Math.min(frame.width - 1, Math.floor((x + 0.5) * frame.width / 64));
      const sy = Math.min(frame.height - 1, Math.floor((y + 0.5) * frame.height / 36));
      const p = (sy * frame.width + sx) * 4;
      const red = frame.pixels[p + (frame.format === 'bgra' ? 2 : 0)] ?? 0;
      const green = frame.pixels[p + 1] ?? 0;
      const blue = frame.pixels[p + (frame.format === 'bgra' ? 0 : 2)] ?? 0;
      values[y * 64 + x] = (linear[red] ?? 0) * 0.2126 + (linear[green] ?? 0) * 0.7152 + (linear[blue] ?? 0) * 0.0722;
    }
    this.source = source;
    this.sampledAt = now;
    this.image = { values, aspect: (frame.sourceWidth ?? frame.width) / (frame.sourceHeight ?? frame.height), fit, ambient };
    this.evaluate(now, fresh);
  }

  private luminance(x: number, y: number): number {
    const image = this.image;
    const { width, height } = this.size;
    if (!image || width <= 0 || height <= 0) return 0;
    const sourceWidth = image.aspect, sourceHeight = 1;
    const contain = Math.min(width / sourceWidth, height / sourceHeight);
    const scale = image.fit === 'cover' ? Math.max(width / sourceWidth, height) : contain;
    const fw = image.fit === 'fill' ? width : sourceWidth * scale;
    const fh = image.fit === 'fill' ? height : scale;
    let u = (x - (width - fw) / 2) / fw;
    let v = (y - (height - fh) / 2) / fh;
    let gain = 0.95; // The camera chrome's single 5% tint.
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      if (!image.ambient) return 0;
      const cover = Math.max(width / sourceWidth, height);
      u = (x - (width - sourceWidth * cover) / 2) / (sourceWidth * cover);
      v = (y - (height - cover) / 2) / cover;
      const horizontalBars = fw < width - 0.5;
      const inset = horizontalBars ? (width - fw) / (2 * width) : (height - fh) / (2 * height);
      const edge = horizontalBars ? Math.min(x / width, 1 - x / width) : Math.min(y / height, 1 - y / height);
      gain *= 0.78 * (0.12 + 0.88 * Math.min(1, Math.max(0, edge / Math.max(inset, 0.0001))));
    }
    const ix = Math.max(0, Math.min(63, Math.floor(u * 64)));
    const iy = Math.max(0, Math.min(35, Math.floor(v * 36)));
    return (image.values[iy * 64 + ix] ?? 0) * gain;
  }

  private evaluate(now: number, immediate: boolean): void {
    if (!this.image || this.size.width <= 0 || this.size.height <= 0) return;
    let changed = immediate;
    for (const [name, region] of this.regions) {
      const left = region.anchor === 'left' ? region.inset : region.anchor === 'right'
        ? this.size.width - region.width - region.inset : (this.size.width - region.width) / 2;
      let luminance = 0;
      for (let y = 0; y < 3; y++) for (let x = 0; x < 12; x++)
        luminance += this.luminance(left + (x + 0.5) * region.width / 12, 20 + (y + 0.5) * region.height / 3);
      luminance /= 36;
      const current = this.isDark(name);
      const next = luminance > (current ? 0.14 : 0.22);
      if (next === current) { this.pending.delete(name); continue; }
      const since = this.pending.get(name);
      if (!immediate && since === undefined) { this.pending.set(name, now); continue; }
      if (!immediate && now - (since ?? now) < 250) continue;
      this.dark.set(name, next);
      this.pending.delete(name);
      changed = true;
    }
    if (changed) for (const listener of this.listeners) listener();
  }
}
