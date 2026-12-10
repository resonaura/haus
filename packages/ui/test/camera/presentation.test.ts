/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { describe, expect, it } from 'vitest';
import { filmstripLayout, filmstripOverflow } from '../../src/controls/camera/layout.js';

describe('camera filmstrip geometry', () => {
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
