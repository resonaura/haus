/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { px, rgba } from '../ir/geometry.js';
import { Box } from './elements.js';
import { VectorGraphic } from './media.js';
import { useHausUi } from './context.js';

/** A compositor-animated indicator on every renderer; no per-frame React updates. */
export function HausSpinner({
  size = 24,
  label = 'Loading',
}: {
  readonly size?: number;
  readonly label?: string;
}) {
  const { viewport } = useHausUi();
  return (
    <Box
      role="progressbar"
      ariaLabel={label}
      style={{ layout: { width: px(size), height: px(size) }, pointerEvents: 'none' }}
      motion={
        viewport.reducedMotion
          ? undefined
          : {
              initial: { rotate: 0 },
              animate: { rotate: 360 },
              durationMs: 760,
              repeat: 'Infinity',
              ease: 'linear',
            }
      }
    >
      <VectorGraphic
        viewWidth={24}
        viewHeight={24}
        width={size}
        height={size}
        ariaHidden
        paths={[
          {
            d: 'M21 12a9 9 0 1 1-9-9',
            fill: 'none',
            stroke: '#ffffff',
            strokeWidth: 2,
            strokeLinecap: 'round',
          },
        ]}
        style={{ typography: { color: rgba(255, 255, 255, 0.92) } }}
      />
    </Box>
  );
}
