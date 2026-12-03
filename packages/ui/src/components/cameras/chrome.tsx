/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import { pct, px, rgba } from '../../ir/geometry.js';
import { GradientMaterial } from '../../ir/materials.js';
import { Box, HausUiThemeScope, SegmentedControl } from '../../primitives/index.js';

export enum CameraViewMode {
  Live = 'live',
  Events = 'events',
}

export function CameraSurfaceTheme({ children }: { readonly children: ReactNode }) {
  return <HausUiThemeScope mode="dark">{children}</HausUiThemeScope>;
}

const cameraViews = [
  { value: 'live', label: 'Live' },
  { value: 'events', label: 'Events' },
] as const;

export function CameraViewPicker({
  view,
  className,
  onChange,
}: {
  readonly view: CameraViewMode;
  readonly className?: string;
  readonly onChange: (mode: CameraViewMode) => void;
}) {
  return (
    <SegmentedControl
      size="lg"
      items={Object.entries(CameraViewMode).map((m) => ({
        value: m[1],
        label: m[0],
      }))}
      value={view}
      onChange={(mode) => onChange(mode)}
    />
  );
}

export function CameraStageBackdrop() {
  return (
    <Box
      ariaHidden
      style={{
        layout: {
          position: 'absolute',
          inset: { left: px(0), right: px(0), bottom: px(0) },
          height: pct(35),
          maxHeight: px(220),
        },
        pointerEvents: 'none',
        material: new GradientMaterial(
          [
            { offset: 0, color: rgba(0, 0, 0, 0) },
            { offset: 1, color: rgba(0, 0, 0, 0.56) },
          ],
          180,
        ),
      }}
    />
  );
}
