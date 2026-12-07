/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostPixelSample } from '../../../renderers/host-media.js';

export type CameraChromeRegion = 'view' | 'date' | 'tools' | 'settings' | 'close' | 'talk' | 'ptz';
type Fit = 'cover' | 'contain' | 'fill';
export interface CameraSurfaceBounds {
  x: number;
  y: number;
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
  private readonly regions = new Map<CameraChromeRegion, CameraSurfaceBounds>();
  private readonly pictures = new Map<symbol, CameraSurfaceBounds>();
  private readonly dark = new Map<CameraChromeRegion, boolean>();
  private readonly pending = new Map<CameraChromeRegion, number>();
  private size = { x: 0, y: 0, width: 0, height: 0 };
  private image?: {
    colors: Uint8Array;
    aspect: number;
    fit: Fit;
    ambient: boolean;
    picture?: CameraSurfaceBounds;
  };
  private source?: symbol;
  private sampledAt = -Infinity;
  private paused = false;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  isDark(region: CameraChromeRegion): boolean {
    return this.dark.get(region) ?? false;
  }
  hasSample(): boolean {
    return this.image !== undefined;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (!paused && this.image) this.evaluate(performance.now(), true);
  }

  setSize(size: { width: number; height: number }): void {
    this.setViewport({ ...size, x: 0, y: 0 });
  }

  setViewport(size: CameraSurfaceBounds): void {
    if (
      this.size.width === size.width &&
      this.size.height === size.height &&
      this.size.x === size.x &&
      this.size.y === size.y
    )
      return;
    this.size = size;
    this.evaluate(performance.now(), true);
  }

  setRegion(name: CameraChromeRegion, region: CameraSurfaceBounds): void {
    const old = this.regions.get(name);
    if (
      old?.width === region.width &&
      old.height === region.height &&
      old.x === region.x &&
      old.y === region.y
    )
      return;
    this.regions.set(name, region);
    this.evaluate(performance.now(), true);
  }

  removeRegion(name: CameraChromeRegion): void {
    this.regions.delete(name);
    this.dark.delete(name);
    this.pending.delete(name);
    this.evaluate(performance.now(), true);
  }

  clear(source: symbol): void {
    this.pictures.delete(source);
    if (this.source !== source) return;
    this.image = undefined;
    this.source = undefined;
    this.sampledAt = -Infinity;
    this.dark.clear();
    this.pending.clear();
    for (const listener of this.listeners) listener();
  }

  setPicture(source: symbol, bounds: CameraSurfaceBounds): void {
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const old = this.pictures.get(source);
    if (
      old?.x === bounds.x &&
      old.y === bounds.y &&
      old.width === bounds.width &&
      old.height === bounds.height
    )
      return;
    this.pictures.set(source, bounds);
    if (source === this.source && this.image) {
      this.image.picture = bounds;
      this.evaluate(performance.now(), true);
    }
  }

  presentation(source: symbol, fit: Fit, ambient: boolean): void {
    if (source !== this.source || !this.image) return;
    if (this.image.fit === fit && this.image.ambient === ambient) return;
    this.image.fit = fit;
    this.image.ambient = ambient;
    this.evaluate(performance.now(), true);
  }

  sample(
    source: symbol,
    frame: HostPixelSample,
    fit: Fit,
    ambient: boolean,
    now = performance.now(),
  ): void {
    if (this.paused) return;
    const fresh = source !== this.source;
    if (!fresh && now - this.sampledAt < 250) return;
    if (
      !Number.isSafeInteger(frame.width) ||
      frame.width < 1 ||
      !Number.isSafeInteger(frame.height) ||
      frame.height < 1 ||
      frame.pixels.length < frame.width * frame.height * 4
    )
      return;
    const colors = new Uint8Array(64 * 36 * 3);
    for (let y = 0; y < 36; y++)
      for (let x = 0; x < 64; x++) {
        const sx = Math.min(frame.width - 1, Math.floor(((x + 0.5) * frame.width) / 64));
        const sy = Math.min(frame.height - 1, Math.floor(((y + 0.5) * frame.height) / 36));
        const p = (sy * frame.width + sx) * 4;
        const red = frame.pixels[p + (frame.format === 'bgra' ? 2 : 0)] ?? 0;
        const green = frame.pixels[p + 1] ?? 0;
        const blue = frame.pixels[p + (frame.format === 'bgra' ? 0 : 2)] ?? 0;
        const alpha = (frame.pixels[p + 3] ?? 0) / 255;
        const out = (y * 64 + x) * 3;
        colors[out] = red * alpha;
        colors[out + 1] = green * alpha;
        colors[out + 2] = blue * alpha;
      }
    this.source = source;
    this.sampledAt = now;
    this.image = {
      colors,
      aspect: (frame.sourceWidth ?? frame.width) / (frame.sourceHeight ?? frame.height),
      fit,
      ambient,
      picture: this.pictures.get(source),
    };
    this.evaluate(now, fresh);
  }

  private luminance(x: number, y: number): number {
    const image = this.image;
    const { width, height } = this.size;
    if (!image || width <= 0 || height <= 0) return 0;
    const sourceWidth = image.aspect,
      sourceHeight = 1;
    const contain = Math.min(width / sourceWidth, height / sourceHeight);
    const scale = image.fit === 'cover' ? Math.max(width / sourceWidth, height) : contain;
    const fw = image.fit === 'fill' ? width : sourceWidth * scale;
    const fh = image.fit === 'fill' ? height : scale;
    const px = x - this.size.x,
      py = y - this.size.y;
    let u = image.picture
      ? (x - image.picture.x) / image.picture.width
      : (px - (width - fw) / 2) / fw;
    let v = image.picture
      ? (y - image.picture.y) / image.picture.height
      : (py - (height - fh) / 2) / fh;
    let gain = 0.95; // The camera chrome's single 5% tint.
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      if (!image.ambient) return 0;
      const cover = Math.max(width / sourceWidth, height);
      u = (px - (width - sourceWidth * cover) / 2) / (sourceWidth * cover);
      v = (py - (height - cover) / 2) / cover;
      const horizontalBars = fw < width - 0.5;
      const inset = horizontalBars ? (width - fw) / (2 * width) : (height - fh) / (2 * height);
      const edge = horizontalBars
        ? Math.min(px / width, 1 - px / width)
        : Math.min(py / height, 1 - py / height);
      gain *= 0.78 * (0.12 + 0.88 * Math.min(1, Math.max(0, edge / Math.max(inset, 0.0001))));
    }
    const ix = Math.max(0, Math.min(63, Math.floor(u * 64)));
    const iy = Math.max(0, Math.min(35, Math.floor(v * 36)));
    // Opacity/ambient attenuation is applied in display RGB before linear luminance.
    const p = (iy * 64 + ix) * 3;
    return (
      (linear[Math.round((image.colors[p] ?? 0) * gain)] ?? 0) * 0.2126 +
      (linear[Math.round((image.colors[p + 1] ?? 0) * gain)] ?? 0) * 0.7152 +
      (linear[Math.round((image.colors[p + 2] ?? 0) * gain)] ?? 0) * 0.0722
    );
  }

  private evaluate(now: number, immediate: boolean): void {
    if (this.paused || !this.image || this.size.width <= 0 || this.size.height <= 0) return;
    let changed = immediate;
    const luminances = new Map<CameraChromeRegion, number>();
    for (const [name, region] of this.regions) {
      let luminance = 0;
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 12; x++)
          luminance += this.luminance(
            region.x + ((x + 0.5) * region.width) / 12,
            region.y + ((y + 0.5) * region.height) / 3,
          );
      luminance /= 36;
      luminances.set(name, luminance);
    }
    const probabilities = this.probabilities(luminances);
    for (const [name] of this.regions) {
      const current = this.isDark(name);
      const next = (probabilities.get(name) ?? 0) > 0.5;
      if (next === current) {
        this.pending.delete(name);
        continue;
      }
      const since = this.pending.get(name);
      if (!immediate && since === undefined) {
        this.pending.set(name, now);
        continue;
      }
      if (!immediate && now - (since ?? now) < 250) continue;
      this.dark.set(name, next);
      this.pending.delete(name);
      changed = true;
    }
    if (changed) for (const listener of this.listeners) listener();
  }

  private probabilities(luminances: ReadonlyMap<CameraChromeRegion, number>) {
    const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));
    let probabilities = new Map<CameraChromeRegion, number>();
    for (const [name, luminance] of luminances)
      probabilities.set(name, sigmoid((luminance - (this.isDark(name) ? 0.6 : 0.72)) / 0.09));
    // Refine all neighbours from the previous round, never in traversal order.
    for (let pass = 0; pass < 3; pass++) {
      const refined = new Map<CameraChromeRegion, number>();
      for (const [name, region] of this.regions) {
        const luminance = luminances.get(name) ?? 0;
        if (luminance > 0.72 || luminance < 0.2) {
          refined.set(name, luminance > 0.72 ? 1 : 0);
          continue;
        }
        let influence = 0,
          totalWeight = 0;
        for (const [other, neighbour] of this.regions) {
          if (other === name) continue;
          const distance = Math.hypot(
            region.x + region.width / 2 - neighbour.x - neighbour.width / 2,
            region.y + region.height / 2 - neighbour.y - neighbour.height / 2,
          );
          if (distance > 240) continue;
          const delta = luminance - (luminances.get(other) ?? 0);
          const weight = Math.exp(-distance / 140 - (delta * delta) / (2 * 0.4 * 0.4));
          const p = Math.max(0.018, Math.min(0.982, probabilities.get(other) ?? 0));
          influence += weight * Math.log(p / (1 - p));
          totalWeight += weight;
        }
        const base = this.isDark(name) ? 0.6 : 0.72;
        const neighbourOdds = Math.max(
          -4,
          Math.min(4, (1.6 * influence) / Math.max(1, totalWeight)),
        );
        refined.set(name, sigmoid((luminance - base) / 0.09 + neighbourOdds));
      }
      probabilities = refined;
    }
    return probabilities;
  }
}
