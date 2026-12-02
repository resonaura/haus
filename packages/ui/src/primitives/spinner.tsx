/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, currentColor, px, type ColorValue } from '../ir/geometry.js';
import { SolidMaterial } from '../ir/materials.js';
import type { UiMotionSpec } from '../ir/motion.js';
import type { UiStyleSpec } from '../ir/node.js';
import { composeStyles } from '../styles/sheet.js';
import { parseColorInput, type ControlSize } from '../tokens/controls.js';
import { useHausUi } from './context.js';
import { Box } from './elements.js';

export type SpinnerSize = ControlSize | number;

export interface SpinnerProps {
  readonly id?: string;
  /** Diameter in px (`sm` = 16, `md` = 20, `lg` = 32, or an explicit pixel number). */
  readonly size?: SpinnerSize;
  readonly label?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-labelledby'?: string;
  readonly color?: ColorValue | string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
}

const SPINNER_SIZES: Readonly<Record<ControlSize, number>> = {
  sm: 16,
  md: 20,
  lg: 32,
};

const SPOKE_INDICES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

const STATIC_SPOKE_OPACITIES: readonly number[] = SPOKE_INDICES.map((k) =>
  Number((0.08 + (0.52 * (k + 1)) / 8).toFixed(3)),
);

const SPOKE_MOTIONS: readonly UiMotionSpec[] = SPOKE_INDICES.map((k): UiMotionSpec => {
  if (k === 0) {
    return {
      animate: { opacity: [0.05, 0.6, 0.05] },
      times: [0, 0.125, 1],
      durationMs: 800,
      repeat: 'Infinity',
      ease: 'linear',
    };
  }
  if (k === 7) {
    return {
      animate: { opacity: [0.6, 0.05, 0.6] },
      times: [0, 0.875, 1],
      durationMs: 800,
      repeat: 'Infinity',
      ease: 'linear',
    };
  }
  const v0 = Number((0.05 + 0.55 * (k / 7)).toFixed(4));
  return {
    animate: { opacity: [v0, 0.05, 0.6, v0] },
    times: [0, k / 8, (k + 1) / 8, 1],
    durationMs: 800,
    repeat: 'Infinity',
    ease: 'linear',
  };
});

function resolveSpinnerPx(size: SpinnerSize | undefined): number {
  if (typeof size === 'number' && Number.isFinite(size) && size > 0) return size;
  if (typeof size === 'string' && size in SPINNER_SIZES) return SPINNER_SIZES[size];
  return SPINNER_SIZES.md;
}

/** Eight-spoke compositor-animated progress indicator shared across DOM, GPUIX, and Mobile. */
export function HausSpinner({
  id,
  size = 'md',
  label,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  color,
  className,
  style,
}: SpinnerProps): React.ReactElement {
  const { contentHost, host, viewport } = useHausUi();
  const diameter = resolveSpinnerPx(size);
  const spokeWidth = Number(Math.max(1.5, diameter * 0.125).toFixed(2));
  const spokeHeight = Number(Math.max(3.5, diameter * 0.3).toFixed(2));
  const spokeLeft = Number(((diameter - spokeWidth) / 2).toFixed(2));
  const spokeRadius = Number((spokeWidth / 2).toFixed(2));
  const isPureDom = contentHost === host && host.target === 'react-dom';
  const fallbackColor = isPureDom ? currentColor : colorToken('textPrimary');
  const spokeColor = parseColorInput(color, fallbackColor);
  const resolvedLabel = ariaLabelledBy ? undefined : (ariaLabel ?? label ?? 'Loading');

  return (
    <Box
      id={id}
      role="progressbar"
      ariaLabel={resolvedLabel}
      ariaLabelledBy={ariaLabelledBy}
      className={className}
      dataKind="spinner"
      style={composeStyles(
        {
          layout: {
            position: 'relative',
            display: 'inline-flex',
            width: px(diameter),
            height: px(diameter),
            flexShrink: 0,
          },
          pointerEvents: 'none',
        },
        style,
      )}
    >
      {SPOKE_INDICES.map((k) => (
        <Box
          key={k}
          ariaHidden
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(0), left: px(0) },
              width: px(diameter),
              height: px(diameter),
            },
            ...(k === 0 ? {} : { transform: { rotateDeg: k * 45, originX: 0.5, originY: 0.5 } }),
            pointerEvents: 'none',
          }}
        >
          <Box
            id={id ? `${id}-spoke-${k}` : undefined}
            ariaHidden
            style={{
              layout: {
                position: 'absolute',
                inset: { top: px(0), left: px(spokeLeft) },
                width: px(spokeWidth),
                height: px(spokeHeight),
              },
              corners: corners(spokeRadius, 'round'),
              material: new SolidMaterial(spokeColor),
              opacity: viewport.reducedMotion ? STATIC_SPOKE_OPACITIES[k] : 0.05,
              pointerEvents: 'none',
            }}
            motion={viewport.reducedMotion ? undefined : SPOKE_MOTIONS[k]}
          />
        </Box>
      ))}
    </Box>
  );
}

export const Spinner = HausSpinner;
