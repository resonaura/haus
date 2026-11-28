/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { describe, expect, it } from 'vitest';
import { mediaFrameLayout } from '../../src/controls/camera/presentation.js';
import { filmstripLayout, filmstripOverflow } from '../../src/controls/camera/layout.js';

describe('shared camera presentation geometry', () => {
  it('centres portrait and landscape frames and places falloff at their visible edges', () => {
    const portrait = mediaFrameLayout({ width: 640, height: 400 }, { width: 900, height: 1600 });
    expect(portrait).toEqual({
      width: 225,
      height: 400,
      x: 207.5,
      y: 0,
      coverScale: 640 / 225,
      horizontalBars: true,
      inset: 207.5 / 640,
    });
    const landscape = mediaFrameLayout({ width: 400, height: 640 }, { width: 1600, height: 900 });
    expect(landscape).toEqual({
      width: 400,
      height: 225,
      x: 0,
      y: 207.5,
      coverScale: 640 / 225,
      horizontalBars: false,
      inset: 207.5 / 640,
    });
    expect(
      mediaFrameLayout({ width: 800, height: 450 }, { width: 1920, height: 1080 })?.inset,
    ).toBe(0);
  });
  it('waits for real source and container dimensions instead of inventing a fit', () => {
    const container = { width: 640, height: 400 };
    expect(mediaFrameLayout(container)).toBeUndefined();
    for (const bad of [0, -1, NaN, Infinity]) {
      expect(mediaFrameLayout({ width: bad, height: 400 }, container)).toBeUndefined();
      expect(mediaFrameLayout(container, { width: 100, height: bad })).toBeUndefined();
    }
  });
  it('shows scroll shadows only where a timeline has offscreen content', () => {
    const layout = filmstripLayout(
      Array.from({ length: 10 }, (_, index) => ({
        id: String(index),
        startAt: index * 1000,
        endAt: index * 1000 + 900,
        duration: 0.9,
        status: 'ready' as const,
        kinds: ['motion' as const],
      })),
      [],
    );
    expect(filmstripOverflow(layout, 0, 400)).toEqual({ left: false, right: true });
    expect(filmstripOverflow(layout, 450, 400)).toEqual({ left: true, right: true });
    expect(filmstripOverflow(layout, layout.size, 400)).toEqual({ left: true, right: false });
    expect(filmstripOverflow(filmstripLayout([], []), 0, 400)).toEqual({
      left: false,
      right: false,
    });
  });
});
