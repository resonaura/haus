/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import { colorToken, pct, px, rgba } from '../../ir/geometry.js';
import type { PersistentBarGlassConfig } from '../../ir/liquid-glass-shader.js';
import { GradientMaterial } from '../../ir/materials.js';
import { Box, HausUiThemeScope, SegmentedControl, useHausUi } from '../../primitives/index.js';
import { useCameraControlGlass } from './surfaces.js';
import { CameraControlText } from './chrome/glyph.js';

export enum CameraViewMode {
  Live = 'live',
  Events = 'events',
}

export function CameraSurfaceTheme({ children }: { readonly children: ReactNode }) {
  return <HausUiThemeScope mode="dark">{children}</HausUiThemeScope>;
}

interface CameraViewPickerProps {
  readonly view: CameraViewMode;
  readonly className?: string;
  readonly liquidGlass?: PersistentBarGlassConfig;
  readonly onChange: (mode: CameraViewMode) => void;
}

export function CameraViewPicker(props: CameraViewPickerProps) {
  const { globalTheme, globalThemeDefinition } = useHausUi();
  return (
    <HausUiThemeScope mode={globalTheme.mode} theme={globalThemeDefinition}>
      <CameraViewControl {...props} />
    </HausUiThemeScope>
  );
}

function CameraViewControl({ view, className, liquidGlass, onChange }: CameraViewPickerProps) {
  const material = useCameraControlGlass(liquidGlass);
  return (
    <SegmentedControl<CameraViewMode>
      id="camera-modal-tabs"
      aria-label="Camera view"
      className={className}
      size="lg"
      style={{ material, layout: { flexShrink: 0 } }}
      items={Object.entries(CameraViewMode).map(([label, value]) => ({
        value,
        label: (
          <CameraControlText weight={view === value ? 600 : 500} color={colorToken('segmentLabel')}>
            {label}
          </CameraControlText>
        ),
        testId: `camera-view-${value}`,
      }))}
      value={view}
      onChange={onChange}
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
