/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import {
  PILL_RADIUS_THRESHOLD,
  px,
  type ColorValue,
  type CornerRadius,
  type ShadowSpec,
} from '../../ir/geometry.js';
import type { UiStyleSpec } from '../../ir/index.js';
import type { HostMotionLayerHandle, ImperativeLayerValues } from '../../renderers/host.js';
import { Box } from '../elements.js';
import { GlassRim } from '../glass-rim.js';

const HIDDEN_LENS_LAYER: ImperativeLayerValues = {
  left: 0,
  top: 0,
  width: 24,
  height: 24,
  opacity: 0,
};

/**
 * Imperative controller for lifted Liquid Glass lenses.
 * Keeps `<LensOverlay>` mounted at `opacity: 0` when idle so press, drag, and settle
 * produce zero React commits and zero retained-tree structural mutations, while both
 * GPUIX Metal (`opacity <= 0` early exit) and DOM (`visibility: hidden`) skip all
 * backdrop/shader work when hidden.
 */
export class LensController {
  private active = false;
  private snapshot: ImperativeLayerValues = { ...HIDDEN_LENS_LAYER };
  readonly layerRef: { current: HostMotionLayerHandle | null } = { current: null };

  get isActive(): boolean {
    return this.active;
  }

  get currentLayer(): ImperativeLayerValues {
    return this.snapshot;
  }

  show(initial?: ImperativeLayerValues): void {
    this.active = true;
    if (initial) this.snapshot = { ...this.snapshot, ...initial };
    this.layerRef.current?.set(this.snapshot);
  }

  update(next: ImperativeLayerValues): void {
    this.snapshot = { ...this.snapshot, ...next };
    this.layerRef.current?.set(next);
  }

  hide(): void {
    if (!this.active && (this.snapshot.opacity ?? 0) === 0) return;
    this.active = false;
    this.snapshot = { ...this.snapshot, opacity: 0 };
    this.layerRef.current?.set({ opacity: 0 });
    this.layerRef.current?.settle?.();
  }
}

export function useLensController(): LensController {
  const ref = React.useRef<LensController | null>(null);
  if (!ref.current) ref.current = new LensController();
  return ref.current;
}

export function LensOverlay({
  controller,
  enabled = true,
  material,
  corners,
  shadows,
  outlineColor,
  rimRadiusPx,
  rimContinuous,
  rimOpacity = 0.92,
  zIndex = 2,
}: {
  readonly controller: LensController;
  readonly enabled?: boolean;
  readonly material: UiStyleSpec['material'];
  readonly corners?: CornerRadius;
  readonly shadows?: readonly ShadowSpec[];
  readonly outlineColor?: ColorValue;
  readonly rimRadiusPx: number;
  readonly rimContinuous?: boolean;
  readonly rimOpacity?: number;
  readonly zIndex?: number;
}): React.ReactElement | null {
  if (!enabled) return null;
  const isContinuous =
    rimContinuous ??
    (corners !== undefined &&
      corners.shape === 'superellipse' &&
      corners.topLeft < PILL_RADIUS_THRESHOLD);

  return (
    <Box
      ariaHidden
      motionLayer={controller.currentLayer}
      motionLayerRef={controller.layerRef}
      style={{
        layout: {
          position: 'absolute',
          zIndex,
          inset: { top: px(0), left: px(0) },
        },
        corners,
        material,
        shadows,
        pointerEvents: 'none',
      }}
    >
      <GlassRim
        preset="pill"
        radiusPx={isContinuous ? rimRadiusPx : 999}
        continuous={isContinuous}
        opacity={rimOpacity}
      />
      {outlineColor && (
        <Box
          ariaHidden
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(-1), right: px(-1), bottom: px(-1), left: px(-1) },
            },
            corners,
            border: { width: 1, style: 'solid', color: outlineColor },
            pointerEvents: 'none',
          }}
        />
      )}
    </Box>
  );
}
