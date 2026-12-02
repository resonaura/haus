/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { RemoteButtonShape, RemoteKey } from '@haus/core/remote';
import { colorToken, corners, px, transparentColor, type CornerRadius } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { useHausUi } from '../../primitives/context.js';
import { GlassRim, type GlassRimProps } from '../../primitives/glass-rim.js';
import { Pressable, Stack, Text } from '../../primitives/index.js';
import { resolveColorToCss } from '../../renderers/contract.js';
import { RemoteGlyph } from './glyph.js';
import { remoteTonePalette } from './tone.js';

export function remoteButtonCorners(
  shape: RemoteButtonShape,
  width: number,
  height: number,
): CornerRadius {
  const side = Math.min(width, height);
  const roundMax = side / 2;
  const soft = Math.max(2, Math.round(side * 0.14));
  const squircle = Math.max(3, Math.round(side * 0.3));
  const big = Math.max(4, Math.round(side * 0.44));
  switch (shape) {
    case 'circle':
      return corners(roundMax, 'round');
    case 'squircle':
      return corners(squircle, 'superellipse', 1.4);
    case 'square':
      return corners(soft, 'superellipse', 1.4);
    case 'arch':
      return {
        topLeft: roundMax,
        topRight: roundMax,
        bottomRight: soft,
        bottomLeft: soft,
        shape: 'superellipse',
        exponent: 1.4,
      };
    case 'cup':
      return {
        topLeft: soft,
        topRight: soft,
        bottomRight: roundMax,
        bottomLeft: roundMax,
        shape: 'superellipse',
        exponent: 1.4,
      };
    case 'leaf':
      return {
        topLeft: big,
        topRight: soft,
        bottomRight: big,
        bottomLeft: soft,
        shape: 'superellipse',
        exponent: 1.4,
      };
  }
}

export function remoteKeyGlassRimProps(
  shape: RemoteButtonShape,
  width: number,
  height: number,
  tone: RemoteKey['tone'],
  flashing = false,
): GlassRimProps {
  const side = Math.min(width, height);
  const tintColor =
    tone === 'default' ? undefined : colorToken(tone === 'danger' ? 'critical' : tone);
  const opacity = tone === 'default' ? (flashing ? 0.8 : 0.56) : flashing ? 0.92 : 0.76;
  if (shape === 'circle') {
    return {
      preset: 'circle',
      radiusPx: Math.max(4, side / 2 - 1),
      continuous: false,
      tintColor,
      opacity,
    };
  }
  const radius = shape === 'squircle' ? Math.round(side * 0.3) : Math.round(side * 0.14);
  return {
    preset: 'control',
    radiusPx: Math.max(2, radius - 1),
    continuous: true,
    tintColor,
    opacity,
  };
}

export interface RemoteKeyFaceProps {
  readonly id?: string;
  readonly keyDef: RemoteKey;
  readonly width: number;
  readonly height: number;
  /** Visual shape of the button face; defaults to circular/pill. */
  readonly shape?: RemoteButtonShape;
  /** Ring keys show arrows / OK until the user customises them. */
  readonly fallbackIcon?: string;
  readonly fallbackLabel?: string;
  /** Draw no resting fill (ring arrows sit directly on the pad). */
  readonly bare?: boolean;
  readonly selected?: boolean;
  /** Briefly lit while a matching physical-remote code arrives or the key was just pressed. */
  readonly flashing?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly onPress: () => void;
}

export function keyAccessibleName(key: RemoteKey, fallback: string): string {
  return key.label || fallback;
}

export function RemoteKeyFace({
  id,
  keyDef,
  width,
  height,
  shape = 'circle',
  fallbackIcon,
  fallbackLabel,
  bare = false,
  selected = false,
  flashing = false,
  disabled = false,
  ariaLabel,
  onPress,
}: RemoteKeyFaceProps) {
  const { theme } = useHausUi();
  const palette = remoteTonePalette(keyDef.tone);
  const glyphColor = resolveColorToCss(palette.foreground, theme, false);
  const side = Math.min(width, height);
  const icon = keyDef.icon ?? (keyDef.label ? undefined : fallbackIcon);
  const rawLabel = keyDef.label ?? (keyDef.icon ? undefined : fallbackLabel);
  const label = rawLabel && (!icon || side >= 36) ? rawLabel : undefined;
  const iconSize =
    side < 30
      ? Math.max(9, Math.round(side * 0.48))
      : Math.max(13, Math.min(28, Math.round(side * 0.36)));
  const labelSize =
    side < 30
      ? 8.5
      : icon
        ? side < 52
          ? 9.5
          : 10.5
        : label && label.length > 5
          ? 11.5
          : side < 52
            ? 13
            : 15;
  const resting = flashing
    ? palette.fillPressed
    : bare && keyDef.tone === 'default'
      ? transparentColor
      : palette.fill;
  const showRim = !bare || keyDef.tone !== 'default';
  return (
    <Pressable
      id={id}
      ariaLabel={ariaLabel}
      ariaPressed={selected}
      selected={selected}
      disabled={disabled}
      dataKind="remote-key"
      dataAttrs={showRim ? { 'data-haus-glass-rim': 'managed' } : undefined}
      style={{
        layout: {
          position: 'relative',
          display: 'flex',
          direction: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: px(side < 36 ? 0 : 2),
          width: px(width),
          height: px(height),
          flexShrink: 0,
          overflow: 'hidden',
        },
        material: new SolidMaterial(resting),
        border: {
          width: selected ? 2 : 1,
          color: selected ? colorToken('accent') : bare ? transparentColor : palette.border,
        },
        corners: remoteButtonCorners(shape, width, height),
        cursor: disabled ? 'not-allowed' : 'pointer',
        transitionMs: 120,
        states: {
          hover: { material: new SolidMaterial(palette.fillHover) },
          pressed: { material: new SolidMaterial(palette.fillPressed) },
        },
      }}
      onActivate={onPress}
    >
      {icon && <RemoteGlyph name={icon} size={iconSize} color={glyphColor} />}
      {label && (
        <Text
          size={labelSize}
          weight={600}
          style={{
            typography: {
              color: palette.foreground,
              align: 'center',
              truncate: true,
              maxLines: 1,
            },
            layout: { maxWidth: px(Math.max(0, width - (side < 30 ? 4 : 10))) },
          }}
        >
          {label}
        </Text>
      )}
      {!icon && !label && (
        <Stack
          ariaHidden
          gapPx={0}
          style={{
            layout: { width: px(6), height: px(6) },
            material: new SolidMaterial(colorToken('textMuted', 0.5)),
            corners: corners(3, 'round'),
          }}
        />
      )}
      {showRim && (
        <GlassRim {...remoteKeyGlassRimProps(shape, width, height, keyDef.tone, flashing)} />
      )}
    </Pressable>
  );
}
