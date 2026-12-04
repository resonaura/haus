/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { rgba, type ColorValue } from '../../../ir/geometry.js';
import type { UiTheme } from '../../../ir/node.js';
import { resolveColorToSrgb } from '../../../renderers/contract.js';

/** Compare actual sRGB relative luminance after compositing translucent accents. */
export function buttonInk(fill: ColorValue, theme: UiTheme): ColorValue {
  const color = resolveColorToSrgb(fill, theme);
  const background = resolveColorToSrgb(theme.color('canvas'), theme);
  const channels = [0, 1, 2].map((index) => {
    const srgb = ((color[index] ?? 0) * color[3] + (background[index] ?? 0) * (1 - color[3])) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  const luminance =
    (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722;
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05)
    ? rgba(0, 0, 0, 1)
    : rgba(255, 255, 255, 1);
}
