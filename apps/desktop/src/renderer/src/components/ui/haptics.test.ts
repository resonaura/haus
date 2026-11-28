/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { expect, it, vi } from 'vitest';
import { sliderHasDetents, triggerHaptic } from './haptics';

it('ticks explicit slider steps and rejects invalid ranges', () => {
  expect(sliderHasDetents(0, 24, 1)).toBe(true);
  expect(sliderHasDetents(-48, 48, 1)).toBe(true);
  expect(sliderHasDetents(0, 100, 1)).toBe(true);
  expect(sliderHasDetents(0, 1, 0.001)).toBe(true);
  for (const values of [
    [0, 10, 0],
    [4, 4, 1],
    [0, Infinity, 1],
  ])
    expect(sliderHasDetents(...(values as [number, number, number]))).toBe(false);
});

it('keeps browser fallback silent and bounds shared UI sources without sending while hidden', () => {
  const emit = vi.fn();
  let at = 100;
  vi.stubGlobal('window', {});
  expect(() => triggerHaptic()).not.toThrow();
  vi.stubGlobal('window', { hausNative: { hapticFeedback: emit } });
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  triggerHaptic();
  expect(emit).not.toHaveBeenCalled();
  vi.stubGlobal('document', { visibilityState: 'visible' });
  vi.spyOn(performance, 'now').mockImplementation(() => at);
  triggerHaptic('generic');
  triggerHaptic('alignment');
  at += 35;
  triggerHaptic('alignment');
  expect(emit.mock.calls).toEqual([['generic'], ['alignment']]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
