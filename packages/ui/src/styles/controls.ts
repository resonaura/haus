/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { colorToken, corners, insets, pct, px, rgba, type ColorValue } from '../ir/geometry.js';
import { SolidMaterial } from '../ir/materials.js';
import type { UiTheme } from '../ir/node.js';
import { defineStyleSheet } from './sheet.js';
import {
  createGlassSurfaceMaterial,
  SLIDER_SIZES,
  SWITCH_SIZES,
  THUMB_SHADOWS,
} from '../tokens/controls.js';
export { SLIDER_SIZES, SWITCH_SIZES } from '../tokens/controls.js';

export function resolveCapsuleThumbColor(
  accentColor: ColorValue | undefined,
  theme: UiTheme,
): ColorValue {
  if (
    !accentColor ||
    (accentColor.kind === 'token' &&
      (accentColor.name === 'accent' ||
        accentColor.name === 'switchOn' ||
        accentColor.name === 'controlAccent'))
  ) {
    return theme.color('accentForeground');
  }
  if (accentColor.kind === 'rgba') {
    const lum = (0.2126 * accentColor.r + 0.7152 * accentColor.g + 0.0722 * accentColor.b) / 255;
    return lum > 0.72 ? rgba(12, 14, 18, 0.96) : rgba(255, 255, 255, 0.98);
  }
  if (accentColor.kind === 'oklch') {
    return accentColor.l > 0.78 ? rgba(12, 14, 18, 0.96) : rgba(255, 255, 255, 0.98);
  }
  return theme.color('accentForeground');
}

export type HausControlSize = 'sm' | 'md' | 'lg';

export interface SwitchStyleProps {
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly size: HausControlSize;
  readonly accentColor?: ColorValue;
}

export const switchStyles = defineStyleSheet('switch', (theme, props: SwitchStyleProps) => {
  const dim = SWITCH_SIZES[props.size];
  const activeFill = props.accentColor ?? theme.color('switchOn');
  const uncheckedFill = theme.color('switchTrack');
  const thumbColor = props.checked
    ? resolveCapsuleThumbColor(props.accentColor, theme)
    : rgba(255, 255, 255, theme.mode === 'dark' ? 0.94 : 1);

  return {
    wrapper: {
      layout: {
        display: 'inline-flex',
        direction: 'row',
        alignItems: 'center',
        gap: px(10),
      },
      cursor: props.disabled ? 'default' : 'pointer',
    },
    track: {
      layout: {
        display: 'inline-flex',
        direction: 'row',
        alignItems: 'center',
        justifyContent: props.checked ? 'end' : 'start',
        width: px(dim.width),
        height: px(dim.height),
        padding: insets(dim.pad),
        flexShrink: 0,
      },
      material: new SolidMaterial(props.checked ? activeFill : uncheckedFill),
      corners: corners(999, 'round'),
      border: { width: 0, style: 'none', color: rgba(0, 0, 0, 0) },
      opacity: props.disabled ? 0.35 : 1,
      cursor: props.disabled ? 'default' : 'pointer',
      transitionMs: 190,
      states: {
        hover: { opacity: 0.96 },
        pressed: { transform: { scale: 0.98 } },
      },
    },
    thumb: {
      layout: {
        width: px(dim.thumbWidth),
        height: px(dim.thumbHeight),
        flexShrink: 0,
      },
      material: new SolidMaterial(thumbColor),
      corners: corners(999, 'round'),
      shadows: THUMB_SHADOWS,
      transform: { translateX: props.checked ? dim.travel : 0 },
      pointerEvents: 'none',
      transitionMs: 190,
    },
    label: {
      typography: { size: 13.5, weight: 500, color: colorToken('textPrimary') },
    },
    description: {
      typography: { size: 11.5, color: colorToken('textMuted') },
    },
  };
});

export interface SliderStyleProps {
  readonly ratioPct: number;
  readonly disabled?: boolean;
  readonly size?: HausControlSize;
  readonly accentColor?: ColorValue;
}

export const sliderStyles = defineStyleSheet('slider', (theme, props: SliderStyleProps) => {
  const dim = SLIDER_SIZES[props.size ?? 'md'];
  const clampedRatio = Math.max(0, Math.min(100, props.ratioPct));
  const activeFill = props.accentColor ?? theme.color('controlAccent');
  const grooveFill = theme.color('sliderRail');
  const thumbColor = rgba(255, 255, 255, 1);

  return {
    root: {
      layout: { display: 'flex', direction: 'column', gap: px(8), width: pct(100) },
      opacity: props.disabled ? 0.35 : 1,
    },
    header: {
      layout: {
        display: 'flex',
        direction: 'row',
        alignItems: 'center',
        justifyContent: 'between',
        gap: px(8),
      },
    },
    label: {
      typography: { size: 13, weight: 500, color: colorToken('textPrimary') },
    },
    valueLabel: {
      typography: {
        size: 13,
        weight: 500,
        tabularNums: true,
        color: colorToken('textPrimary'),
      },
    },
    trackHost: {
      layout: {
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        width: pct(100),
        height: px(dim.height),
      },
      cursor: props.disabled ? 'default' : 'pointer',
    },
    track: {
      layout: {
        display: 'flex',
        direction: 'row',
        alignItems: 'center',
        width: pct(100),
        height: px(dim.trackHeight),
        overflow: 'hidden',
      },
      material: new SolidMaterial(grooveFill),
      corners: corners(999, 'round'),
    },
    fill: {
      layout: {
        display: 'flex',
        direction: 'row',
        alignItems: 'center',
        justifyContent: 'end',
        width: px(dim.minFill),
        minWidth: px(dim.minFill),
        height: pct(100),
        padding: insets(dim.pad),
        flexGrow: clampedRatio,
        flexShrink: 0,
      },
      material: new SolidMaterial(activeFill),
      corners: corners(999, 'round'),
      pointerEvents: 'none',
    },
    thumbRow: {
      layout: {
        display: 'flex',
        direction: 'row',
        alignItems: 'center',
        width: pct(100),
      },
      pointerEvents: 'none',
    },
    spacer: {
      layout: {
        width: px(0),
        height: pct(100),
        flexGrow: Math.max(0, 100 - clampedRatio),
        flexShrink: 1,
      },
      pointerEvents: 'none',
    },
    thumb: {
      layout: {
        width: px(dim.thumbWidth),
        height: px(dim.thumbHeight),
        flexShrink: 0,
      },
      material: new SolidMaterial(thumbColor),
      corners: corners(999, 'round'),
      shadows: THUMB_SHADOWS,
      pointerEvents: 'none',
    },
    boundsRow: {
      layout: {
        display: 'flex',
        direction: 'row',
        justifyContent: 'between',
        alignItems: 'center',
      },
    },
    boundText: {
      typography: { size: 11, color: colorToken('textMuted') },
    },
  };
});

export const segmentedStyles = defineStyleSheet('segmented', (theme, selected: boolean) => {
  return {
    root: {
      layout: {
        display: 'inline-flex',
        direction: 'row',
        alignItems: 'center',
        gap: px(0),
        padding: insets(2),
      },
      material: createGlassSurfaceMaterial(theme, { variant: 'field', rimPreset: 'pill' }),
      corners: corners(999, 'round'),
      border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
    },
    option: {
      layout: {
        display: 'inline-flex',
        direction: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        height: px(28),
        padding: insets(0, 14),
      },
      material: selected
        ? new SolidMaterial(colorToken('segmentThumb'))
        : new SolidMaterial(rgba(0, 0, 0, 0)),
      corners: corners(999, 'round'),
      border: { width: 0, style: 'none', color: rgba(0, 0, 0, 0) },
      typography: {
        size: 13,
        lineHeight: 1.2,
        weight: selected ? 600 : 500,
        color: colorToken('segmentLabel'),
      },
      shadows: selected
        ? [{ offsetX: 0, offsetY: 1, blurRadius: 3, color: rgba(0, 0, 0, 0.14) }]
        : undefined,
      cursor: 'pointer',
      selectNone: true,
      transitionMs: 160,
    },
  };
});
