/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it } from 'vitest';
import { hoverColor } from '../../src/gpui/pressable/hover.js';

it('keeps translucent hover endpoints exact instead of adding a second fill', () => {
  const from = [245, 245, 245, 0.1] as const,
    to = [245, 245, 245, 0.07] as const;
  expect(hoverColor(from, to, 0)).toBe('rgba(245, 245, 245, 0.1)');
  expect(hoverColor(from, to, 0.5)).toBe('rgba(245, 245, 245, 0.085)');
  expect(hoverColor(from, to, 1)).toBe('rgba(245, 245, 245, 0.07)');
});

it('blends opaque accent colours and preserves the target hue when fading from transparent', () => {
  expect(hoverColor([0, 0, 0, 1], [255, 255, 255, 1], 0.5)).toBe('rgba(128, 128, 128, 1)');
  expect(hoverColor([0, 0, 0, 0], [245, 245, 245, 0.1], 0.5)).toBe('rgba(245, 245, 245, 0.05)');
});
