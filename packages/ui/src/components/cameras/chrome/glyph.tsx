/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import {
  colorToken,
  insets,
  px,
  rgba,
  transparentColor,
  type ColorValue,
} from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { Box, Text } from '../../../primitives/index.js';
import { UiIcon } from '../../icon.js';
import type { UiIconName } from '../../icons.js';

const shadowMaterial = new SolidMaterial(transparentColor).withBlur(1.5);

function GlyphShadow({
  children,
  shadow,
}: {
  readonly children: ReactNode;
  readonly shadow: ReactNode;
}) {
  return (
    <Box
      style={{ layout: { position: 'relative', display: 'inline-flex' }, pointerEvents: 'none' }}
    >
      <Box
        ariaHidden
        dataKind="camera-glyph-shadow"
        style={{
          layout: { position: 'absolute', inset: insets(0) },
          transform: { translateY: 1 },
          material: shadowMaterial,
          opacity: 0.24,
          pointerEvents: 'none',
        }}
      >
        {shadow}
      </Box>
      {children}
    </Box>
  );
}

export function CameraControlIcon({
  name,
  size = 17,
  color = '#ffffff',
}: {
  readonly name: UiIconName;
  readonly size?: number;
  readonly color?: string;
}) {
  return (
    <GlyphShadow shadow={<UiIcon name={name} size={size} color="#000000" />}>
      <UiIcon name={name} size={size} color={color} />
    </GlyphShadow>
  );
}

export function CameraControlText({
  children,
  weight = 500,
  color = colorToken('textPrimary'),
}: {
  readonly children: string;
  readonly weight?: 500 | 600;
  readonly color?: ColorValue;
}) {
  const textStyle = {
    typography: { size: 14, weight, lineHeight: 1.2, whiteSpace: 'nowrap' as const },
    layout: { flexShrink: 0 },
  };
  return (
    <GlyphShadow
      shadow={
        <Text
          style={{ ...textStyle, typography: { ...textStyle.typography, color: rgba(0, 0, 0, 1) } }}
        >
          {children}
        </Text>
      }
    >
      <Text style={{ ...textStyle, typography: { ...textStyle.typography, color } }}>
        {children}
      </Text>
    </GlyphShadow>
  );
}
