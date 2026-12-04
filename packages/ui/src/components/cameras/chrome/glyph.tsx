/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import {
  colorToken,
  insets,
  rgba,
  transparentColor,
  type ColorValue,
} from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { Box, Text } from '../../../primitives/index.js';
import { UiIcon } from '../../icon.js';
import type { UiIconName } from '../../icons.js';
import { useCameraInk } from './context.js';

const shadowMaterial = new SolidMaterial(transparentColor).withBlur(1.5);

function GlyphShadow({
  children,
  shadow,
  ink,
}: {
  readonly children: ReactNode;
  readonly shadow: ReactNode;
  readonly ink?: 'dark' | 'light';
}) {
  return (
    <Box
      dataAttrs={{ 'data-camera-ink': ink }}
      style={{ layout: { position: 'relative', display: 'inline-flex' }, pointerEvents: 'none' }}
    >
      {ink !== 'dark' && (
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
      )}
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
  const ink = useCameraInk();
  const foreground = ink === 'dark' ? '#000000' : ink === 'light' ? '#ffffff' : color;
  return (
    <GlyphShadow ink={ink} shadow={<UiIcon name={name} size={size} color="#000000" />}>
      <UiIcon name={name} size={size} color={foreground} />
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
  const ink = useCameraInk();
  const foreground =
    ink === 'dark' ? rgba(0, 0, 0, 1) : ink === 'light' ? rgba(255, 255, 255, 1) : color;
  const textStyle = {
    typography: { size: 14, weight, lineHeight: 1.2, whiteSpace: 'nowrap' as const },
    layout: { flexShrink: 0 },
  };
  return (
    <GlyphShadow
      ink={ink}
      shadow={
        <Text
          style={{ ...textStyle, typography: { ...textStyle.typography, color: rgba(0, 0, 0, 1) } }}
        >
          {children}
        </Text>
      }
    >
      <Text style={{ ...textStyle, typography: { ...textStyle.typography, color: foreground } }}>
        {children}
      </Text>
    </GlyphShadow>
  );
}
