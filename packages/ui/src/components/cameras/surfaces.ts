/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { corners, insets, pct, rgba } from '../../ir/geometry.js';
import { BackdropMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';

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
