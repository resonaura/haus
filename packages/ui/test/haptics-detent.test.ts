/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { sliderDetent } from '../src/controls/haptics.js';

it('quantizes fractional, negative and dense sliders without double ticks from float noise', () => {
  expect(sliderDetent(0.30000000000004, 0, 1, 0.1)).toBe(3);
  expect(sliderDetent(-9, -10, 10, 0.5)).toBe(2);
  expect(sliderDetent(0.501, 0, 1, 0.001)).toBe(501);
  expect(sliderDetent(3, 0, 10, 0)).toBeUndefined();
  expect(sliderDetent(1, 0, 1, 0.3)).toBe(4);
  expect(sliderDetent(0.9, 0, 1, 0.3)).toBe(3);
  expect(sliderDetent(NaN, 0, 10, 1)).toBeUndefined();
});
