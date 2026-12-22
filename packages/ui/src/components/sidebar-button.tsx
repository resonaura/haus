/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import {
  colorToken,
  corners,
  insets,
  mixColor,
  pct,
  px,
  rgba,
  transparentColor,
  GradientMaterial,
  SolidMaterial,
} from '@kgx/ir';
import { Box, GlassRim, Pressable, Text } from '@kgx/ui';

const row = {
  display: 'flex',
  direction: 'row',
  alignItems: 'center',
} as const;

export function SidebarNavButton({
  id,
  label,
  icon,
  active,
  onSelect,
  portable = false,
  badge,
  children,
}: {
  readonly id?: string;
  readonly label?: string;
  readonly icon: ReactNode;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly portable?: boolean;
  readonly badge?: string | number;
  readonly children?: ReactNode;
}) {
  return (
    <Pressable
      id={id}
      className={`nav-button ${active ? 'active' : ''}`}
      ariaLabel={label}
      ariaCurrent={active ? 'page' : undefined}
      ariaPressed={portable ? active : undefined}
      selected={active}
      onActivate={onSelect}
      style={
        portable
          ? {
              layout: {
                ...row,
                gap: px(11),
                width: pct(100),
                minHeight: px(35),
                padding: insets(7, 11),
                position: 'relative',
                overflow: 'hidden',
              },
              corners: corners(14),
              material: active
                ? new GradientMaterial(
                    [
                      { offset: 0, color: mixColor(transparentColor, colorToken('ink'), 0.1) },
                      { offset: 1, color: mixColor(transparentColor, colorToken('ink'), 0.0) },
                    ],
                    165,
                    'linear',
                  )
                : undefined,
              shadows: active
                ? [{ offsetX: 0, offsetY: 1, blurRadius: 3, color: rgba(0, 0, 0, 0.08) }]
                : undefined,
              cursor: 'pointer',
              transitionMs: 160,
              states: active
                ? undefined
                : {
                    hover: {
                      material: new SolidMaterial(
                        mixColor(transparentColor, colorToken('ink'), 0.055),
                      ),
                      textColor: colorToken('textPrimary'),
                    },
                    pressed: { transform: { scale: 0.985 } },
                  },
            }
          : undefined
      }
    >
      {icon}
      <Text
        size={portable ? 12 : undefined}
        weight={portable ? (active ? 600 : 500) : undefined}
        tone={portable ? (active ? 'primary' : 'muted') : undefined}
        style={
          portable && badge !== undefined
            ? { layout: { flexGrow: 1, minWidth: px(0) }, typography: { maxLines: 1 } }
            : portable
              ? { typography: { maxLines: 1 } }
              : undefined
        }
      >
        {children ?? label}
      </Text>
      {portable && badge !== undefined && (
        <Box
          style={{
            layout: {
              ...row,
              justifyContent: 'center',
              minWidth: px(22),
              padding: insets(2, 7),
              flexShrink: 0,
            },
            material: new SolidMaterial(mixColor(transparentColor, colorToken('ink'), 0.08)),
            corners: corners(999, 'round'),
          }}
        >
          <Text
            size={9.5}
            weight={500}
            tone="muted"
            style={{ typography: { tabularNums: true, lineHeight: 1.2 } }}
          >
            {String(badge)}
          </Text>
        </Box>
      )}
      {portable && active && <GlassRim preset="control" radiusPx={13} opacity={0.7} />}
    </Pressable>
  );
}
