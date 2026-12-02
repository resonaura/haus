/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostProgressiveBlurProps } from '../renderers/host.js';
import type { RenderContext } from '../renderers/contract.js';
import { COMPILED_PROGRESSIVE_BLUR_WGSL } from '../generated/compiled-shaders.js';
import { styleFor } from './style.js';

const PROGRESSIVE_TIERS = [
  { scale: 0.22, offset: 0.04, plateau: 0.48 },
  { scale: 0.52, offset: 0.22, plateau: 0.72 },
  { scale: 1, offset: 0.42, plateau: 0.92 },
] as const;

export function renderProgressiveBlur(
  { maxRadius, start, edge = 'bottom', style }: HostProgressiveBlurProps,
  context: RenderContext,
) {
  const isTop = edge === 'top' ? 1 : 0;
  return (
    <div
      style={{
        ...styleFor(style, context),
        pointerEvents: 'none',
      }}
    >
      {PROGRESSIVE_TIERS.map((tier) => {
        const span = 1 - start;
        const begin = start + span * tier.offset;
        const plateau = start + span * tier.plateau;
        return (
          <div
            key={tier.scale}
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              bottom: 0,
              left: 0,
              pointerEvents: 'none',
              shader: {
                label: 'haus.progressive-blur.v1',
                wgsl: COMPILED_PROGRESSIVE_BLUR_WGSL,
                samplesBackdrop: true,
                backdropBlurRadius: Math.max(0.5, maxRadius * 0.5 * tier.scale),
                params: [begin, isTop, plateau],
              },
            }}
          />
        );
      })}
    </div>
  );
}
