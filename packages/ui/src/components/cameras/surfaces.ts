/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { corners, insets, pct, rgba } from '../../ir/geometry.js';
import { useMemo } from 'react';
import type { PersistentBarGlassConfig } from '../../ir/liquid-glass-shader.js';
import { BackdropMaterial, SolidMaterial, type SurfaceMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { useHausUi } from '../../primitives/context.js';
import { useHausDialogAnimating } from '../../primitives/dialog-motion.js';
import { createControlGlassMaterial } from '../../tokens/controls.js';

export const cameraPreviewCorners = corners(26);
export const cameraStageCorners = corners(20, 'superellipse', 1.4);

export const cameraPreviewMediaStyle: UiStyleSpec = {
  layout: { width: pct(100), height: pct(100) },
  corners: cameraPreviewCorners,
};

export const cameraStageMediaStyle: UiStyleSpec = {
  layout: { position: 'absolute', inset: insets(0), width: pct(100), height: pct(100) },
};

export function cameraGlass(opacity: number, blurRadius = 14) {
  return new BackdropMaterial(
    { blurRadius, saturation: 1.1, tintColor: rgba(12, 12, 12, opacity) },
    { fallbackColor: rgba(16, 16, 18, 0.96) },
  );
}

export const cameraPopupSurface: UiStyleSpec = {
  material: cameraGlass(0.72, 24),
  border: { width: 1, color: rgba(255, 255, 255, 0.12) },
  corners: corners(24),
};

const ANIMATING_DARK_GLASS = new SolidMaterial(rgba(24, 24, 28, 0.44));
const ANIMATING_LIGHT_GLASS = new SolidMaterial(rgba(248, 248, 252, 0.46));

/** Camera chrome samples the video once, with a single restrained theme tint. */
export function useCameraControlGlass(override?: PersistentBarGlassConfig): SurfaceMaterial {
  const { theme, viewport, liquidGlass } = useHausUi();
  const dialogAnimating = useHausDialogAnimating();
  const settings = override ?? liquidGlass;
  return useMemo(() => {
    if (dialogAnimating && !viewport.reducedTransparency) {
      return theme.mode === 'light' ? ANIMATING_LIGHT_GLASS : ANIMATING_DARK_GLASS;
    }
    return createControlGlassMaterial(theme, settings, viewport.reducedTransparency, 0.05);
  }, [dialogAnimating, settings, theme, viewport.reducedTransparency]);
}
