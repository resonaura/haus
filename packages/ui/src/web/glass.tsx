/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useMemo } from 'react';
import { corners, insets } from '../ir/geometry.js';
import { LiquidGlassMaterial } from '../ir/materials.js';
import { Box } from '../primitives/index.js';

/** Absolute, non-interactive Liquid Glass backdrop driven by the canonical `liquid-glass.wgsl` shader. */
export function LiquidGlass({
  className = '',
  blur = 10,
  strength = 18,
  dispersion = 0.65,
  cornerRadiusPx = 26,
}: {
  className?: string;
  blur?: number;
  strength?: number;
  dispersion?: number;
  cornerRadiusPx?: number;
}) {
  const material = useMemo(
    () =>
      new LiquidGlassMaterial({
        blurRadius: Math.max(0, Math.min(32, blur)),
        refractionStrength: Math.max(-40, Math.min(40, strength)),
        chromaticDispersion: dispersion,
        rimPreset: 'panel',
      }),
    [blur, dispersion, strength],
  );

  return (
    <Box
      ariaHidden
      className={`liquid-glass ${className}`.trim()}
      style={{
        layout: { position: 'absolute', inset: insets(0) },
        corners: corners(cornerRadiusPx, 'superellipse', 1.4),
        material,
        pointerEvents: 'none',
      }}
    />
  );
}
