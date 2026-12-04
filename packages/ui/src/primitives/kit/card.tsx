/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import * as React from 'react';
import { colorToken, corners, insets } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { composeStyles } from '../../styles/sheet.js';
import { createGlassSurfaceMaterial } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, type BoxProps } from '../elements.js';

export interface CardProps extends BoxProps {
  readonly radiusPx?: number;
  readonly interactive?: boolean;
  readonly variant?: 'plain' | 'glass';
}
/** Server-style neutral card with an independent, overridable optical edge. */
export function Card({
  radiusPx = 24,
  paddingPx = 22,
  interactive = false,
  variant = 'plain',
  style,
  children,
  onPointerEnter,
  onPointerLeave,
  ...rest
}: CardProps) {
  const ctx = useHausUi();
  const [hovered, setHovered] = React.useState(false);
  return (
    <Box
      {...rest}
      semantic={rest.semantic ?? 'section'}
      dataKind={rest.dataKind ?? 'card'}
      onPointerEnter={() => {
        if (interactive) setHovered(true);
        onPointerEnter?.();
      }}
      onPointerLeave={() => {
        if (interactive) setHovered(false);
        onPointerLeave?.();
      }}
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: 'column',
            flexShrink: 0,
            position: 'relative',
            overflow: 'hidden',
            padding: insets(paddingPx),
          },
          material:
            variant === 'glass'
              ? createGlassSurfaceMaterial(ctx.theme, {
                  variant: 'regular',
                  rimPreset: 'none',
                  reducedTransparency: ctx.viewport.reducedTransparency,
                })
              : new SolidMaterial(colorToken('card')),
          border: { width: 1, color: colorToken('border') },
          corners: corners(radiusPx),
          shadows: [],
          glassRim: {
            preset: 'card',
            radiusPx: Math.max(0, (style?.corners?.topLeft ?? radiusPx) - 1),
            opacity: hovered ? 0.68 : 0.46,
          },
        },
        style,
      )}
    >
      {children}
    </Box>
  );
}
