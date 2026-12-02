/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { RemoteTone } from '@haus/core/remote';
import { colorToken, type ColorValue } from '../../ir/geometry.js';

export interface RemoteTonePalette {
  readonly label: string;
  /** Glyph/label colour and swatch colour. */
  readonly foreground: ColorValue;
  readonly fill: ColorValue;
  readonly fillHover: ColorValue;
  readonly fillPressed: ColorValue;
  readonly border: ColorValue;
}

/** Keys reuse the shared status palette so remotes follow theme changes like every other surface. */
export function remoteTonePalette(tone: RemoteTone): RemoteTonePalette {
  if (tone === 'default') {
    return {
      label: 'Default',
      foreground: colorToken('textPrimary'),
      fill: colorToken('controlFill'),
      fillHover: colorToken('controlFillHover'),
      fillPressed: colorToken('controlFillActive'),
      border: colorToken('border'),
    };
  }
  const token = tone === 'danger' ? 'critical' : tone;
  return {
    label: tone === 'danger' ? 'Danger' : tone === 'warning' ? 'Warning' : 'Success',
    foreground: colorToken(token),
    fill: colorToken(token, 0.16),
    fillHover: colorToken(token, 0.26),
    fillPressed: colorToken(token, 0.36),
    border: colorToken(token, 0.5),
  };
}
