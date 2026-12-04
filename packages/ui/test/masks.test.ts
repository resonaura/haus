/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { createHausUiTheme } from '../src/generated/index.js';
import { styleFor } from '../src/gpui/style.js';
import { EdgeMask, LinearMask, RadialMask, mergeStyleSpecs } from '../src/ir/index.js';
import { createDefaultShaderRegistry } from '../src/ir/materials.js';
import { UiNode } from '../src/ir/node.js';
import type { RenderContext } from '../src/renderers/contract.js';
import { HAUS_DOM_RESET_CSS } from '../src/renderers/dom-reset.js';
import { compileStyleToReactCss } from '../src/renderers/react-dom.js';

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

describe('masks', () => {
  it('compiles linear and radial gradient masks with animatable window variables', () => {
    const linear = compileStyleToReactCss(
      {
        mask: new LinearMask(
          [
            { offset: 0, alpha: 0 },
            { offset: 1, alpha: 1 },
          ],
          90,
        ),
      },
      context,
    ).style as Record<string, string>;
    expect(linear.maskImage).toContain('linear-gradient(90deg');
    expect(linear.maskImage).toContain('var(--haus-mask-from, 0%)');
    expect(linear.WebkitMaskImage).toBe(linear.maskImage);
    const radial = compileStyleToReactCss(
      {
        mask: new RadialMask([
          { offset: 0, alpha: 1 },
          { offset: 1, alpha: 0 },
        ]),
      },
      context,
    ).style as Record<string, string>;
    expect(radial.maskImage).toContain('radial-gradient(ellipse at 50% 50%');
  });

  it('intersects edge masks and scales them by motion-driven strength', () => {
    const style = compileStyleToReactCss({ mask: new EdgeMask({ left: 24, right: 24 }) }, context)
      .style as Record<string, string>;
    expect(style.maskComposite).toBe('intersect');
    expect(style.maskImage).toContain('24px * var(--haus-mask-left, 1)');
    expect(HAUS_DOM_RESET_CSS).toContain('@property --haus-mask-left');
  });

  it('merges, serializes and maps masks to GPUIX edge fades', () => {
    const merged = mergeStyleSpecs({ mask: new EdgeMask({ top: 8 }) }, { opacity: 1 });
    expect(new UiNode({ kind: 'box', style: merged }).toIR().style.mask).toEqual({
      kind: 'edges',
      top: 8,
    });
    expect(styleFor({ mask: new EdgeMask({ left: 24 }) }, context).mask).toEqual({ fadeLeft: 24 });
  });
});
