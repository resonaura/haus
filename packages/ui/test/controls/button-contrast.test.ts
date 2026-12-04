/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it } from 'vitest';
import { createHausUiTheme } from '../../src/index.js';
import { colorToken, mixColor, rgba } from '../../src/ir/geometry.js';
import { buttonInk } from '../../src/primitives/kit/button/contrast.js';
import { resolveColorToSrgb } from '../../src/renderers/contract.js';

function luminance(channels: readonly number[]) {
  const linear = channels
    .slice(0, 3)
    .map((value) =>
      value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4,
    );
  return (linear[0] ?? 0) * 0.2126 + (linear[1] ?? 0) * 0.7152 + (linear[2] ?? 0) * 0.0722;
}

it('chooses readable ink across the sRGB gamut, themes, tokens and translucent mixed accents', () => {
  for (const mode of ['dark', 'light'] as const) {
    const theme = createHausUiTheme(mode);
    const fills = [
      colorToken('controlAccent'),
      mixColor(rgba(255, 210, 0, 0.5), rgba(20, 20, 180, 0.8), 0.4),
    ];
    for (let r = 0; r <= 255; r += 17)
      for (let g = 0; g <= 255; g += 17)
        for (let b = 0; b <= 255; b += 17) fills.push(rgba(r, g, b, 1));
    for (const fill of fills) {
      const ink = resolveColorToSrgb(buttonInk(fill, theme), theme);
      const [r, g, b, a] = resolveColorToSrgb(fill, theme),
        bg = resolveColorToSrgb(theme.color('canvas'), theme);
      const l = luminance([
          r * a + bg[0] * (1 - a),
          g * a + bg[1] * (1 - a),
          b * a + bg[2] * (1 - a),
        ]),
        text = luminance(ink);
      const ratio = (Math.max(l, text) + 0.05) / (Math.min(l, text) + 0.05);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
  }
});
