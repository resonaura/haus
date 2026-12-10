/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { createHausUiTheme } from '../../src/generated/index.js';
import { styleFor } from '../../src/gpui/style.js';
import { rgba, type ShadowSpec } from '../../src/ir/index.js';
import { createDefaultShaderRegistry } from '../../src/ir/materials.js';
import type { RenderContext } from '../../src/renderers/contract.js';

const context: RenderContext = {
  theme: createHausUiTheme('dark'),
  viewport: {
    width: 1440,
    height: 900,
    dpr: 2,
    reducedMotion: false,
    reducedTransparency: false,
    highContrast: false,
  },
  shaderRegistry: createDefaultShaderRegistry(),
};

const shadow = (offsetY: number, inset: boolean): ShadowSpec => ({
  offsetX: 0,
  offsetY,
  blurRadius: 0,
  color: rgba(0, 0, 0, 0.5),
  ...(inset ? { inset: true } : {}),
});

describe('GPUIX box shadows', () => {
  it('reverses inset shadows so the first one listed paints on top, as in CSS', () => {
    const out = styleFor(
      { shadows: [shadow(1, true), shadow(8, false), shadow(2, true), shadow(9, false)] },
      context,
    ).boxShadow;
    expect(out?.map((s) => [s.offsetY, s.inset === true])).toEqual([
      [8, false],
      [9, false],
      [2, true],
      [1, true],
    ]);
  });

  it('leaves a single inset shadow and drop shadows as they are', () => {
    const out = styleFor({ shadows: [shadow(1, true), shadow(5, false)] }, context).boxShadow;
    expect(out?.map((s) => s.offsetY)).toEqual([5, 1]);
    expect(styleFor({}, context).boxShadow).toBeUndefined();
  });
});
