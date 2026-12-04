/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { colorToken, rgba, type ColorValue, type ShadowSpec } from '../ir/geometry.js';
import {
  resolvePersistentBarGlass,
  type PersistentBarGlassConfig,
} from '../ir/liquid-glass-shader.js';
import {
  BackdropMaterial,
  LiquidGlassMaterial,
  SolidMaterial,
  type RimLightingPreset,
  type SurfaceMaterial,
} from '../ir/materials.js';
import type { UiTheme } from '../ir/node.js';

export type ControlSize = 'sm' | 'md' | 'lg';

/** Optical control surface shared by Buttons and camera chrome; tint is opt-in. */
export function createControlGlassMaterial(
  theme: UiTheme,
  settings?: PersistentBarGlassConfig,
  reducedTransparency = false,
  tintOpacity = 0,
  tintColor?: ColorValue,
): SurfaceMaterial {
  if (reducedTransparency) return new SolidMaterial(theme.color('card'));
  const resolved = resolvePersistentBarGlass(settings, theme.mode === 'dark');
  const effectiveTintColor = tintColor ?? theme.color('canvas');
  if (settings?.enabled === false) {
    return new BackdropMaterial({
      blurRadius: resolved.blurRadius,
      saturation: resolved.saturation,
      tintColor: effectiveTintColor,
      tintOpacity,
    });
  }
  return new LiquidGlassMaterial({
    ...resolved,
    tintColor: effectiveTintColor,
    tintOpacity,
    nativeRim: true,
    rimPreset: 'none',
    cornerExponent: 1,
  });
}

export const CONTROL_SIZES: Readonly<
  Record<ControlSize, { readonly height: number; readonly padX: number; readonly fontSize: number }>
> = {
  sm: { height: 28, padX: 12, fontSize: 13 },
  md: { height: 32, padX: 14, fontSize: 13 },
  lg: { height: 40, padX: 16, fontSize: 14 },
};

export interface SwitchSizeMetrics {
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  readonly thumbWidth: number;
  readonly thumbHeight: number;
  readonly thumbBoxWidth: number;
  readonly thumbBoxHeight: number;
  readonly thumbLeft: number;
  readonly pad: number;
  readonly travel: number;
}

function buildSwitchSize(height: number): SwitchSizeMetrics {
  const scale = height / 67;
  const width = Math.round(160 * scale);
  const thumbBoxWidth = Number((146 * scale).toFixed(2));
  const thumbBoxHeight = Number((92 * scale).toFixed(2));
  return {
    scale,
    width,
    height,
    thumbWidth: Math.round(thumbBoxWidth * 0.65),
    thumbHeight: Math.round(thumbBoxHeight * 0.65),
    thumbBoxWidth,
    thumbBoxHeight,
    thumbLeft: Number((-21.95 * scale).toFixed(2)),
    pad: 2,
    travel: Number((57.9 * scale).toFixed(2)),
  };
}

/** Visual geometry shared by TSX controls and scene blueprints. */
export const SWITCH_SIZES: Readonly<Record<ControlSize, SwitchSizeMetrics>> = {
  sm: buildSwitchSize(22),
  md: buildSwitchSize(26),
  lg: buildSwitchSize(30),
};

export interface SliderSizeMetrics {
  readonly height: number;
  readonly trackHeight: number;
  readonly magnifiedTrackHeight: number;
  readonly thumbWidth: number;
  readonly thumbHeight: number;
  readonly thumbBoxWidth: number;
  readonly thumbBoxHeight: number;
  readonly pad: number;
  readonly minFill: number;
}

export const SLIDER_SIZES: Readonly<Record<ControlSize, SliderSizeMetrics>> = {
  sm: {
    height: 34,
    trackHeight: 5,
    magnifiedTrackHeight: 7,
    thumbWidth: 30,
    thumbHeight: 20,
    thumbBoxWidth: 50,
    thumbBoxHeight: 34,
    pad: 0,
    minFill: 15,
  },
  md: {
    height: 40,
    trackHeight: 6,
    magnifiedTrackHeight: 8,
    thumbWidth: 36,
    thumbHeight: 24,
    thumbBoxWidth: 60,
    thumbBoxHeight: 40,
    pad: 0,
    minFill: 18,
  },
  lg: {
    height: 44,
    trackHeight: 7,
    magnifiedTrackHeight: 9,
    thumbWidth: 40,
    thumbHeight: 26,
    thumbBoxWidth: 66,
    thumbBoxHeight: 44,
    pad: 0,
    minFill: 20,
  },
};

export const THUMB_SHADOWS: readonly ShadowSpec[] = [
  { offsetX: 0, offsetY: 2, blurRadius: 8, color: rgba(0, 0, 0, 0.18) },
];

export function parseColorInput(
  input: string | ColorValue | undefined,
  fallback: ColorValue,
): ColorValue {
  if (!input) return fallback;
  if (typeof input !== 'string') return input;
  const trimmed = input.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return rgba(r, g, b, 1);
    } else if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return rgba(r, g, b, Number(a.toFixed(3)));
      }
    }
  }
  const rgbMatch =
    /^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(trimmed);
  if (rgbMatch) {
    return rgba(
      Number(rgbMatch[1]),
      Number(rgbMatch[2]),
      Number(rgbMatch[3]),
      rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1,
    );
  }
  return fallback;
}

/**
 * Builds Haus's `LiquidGlassMaterial` (`haus.liquid-glass.v1` WGSL/GLSL/SVG)
 * parameterized from the unified `UiTheme` tokens.
 */
export function createGlassSurfaceMaterial(
  theme: UiTheme,
  options: {
    readonly variant?: 'regular' | 'clear' | 'field' | 'sidebar' | 'menu' | 'within';
    readonly active?: boolean;
    readonly tint?: ColorValue;
    readonly rimPreset?: RimLightingPreset | 'none';
    readonly blurRadius?: number;
    readonly refractionStrength?: number;
    readonly chromaticDispersion?: number;
    readonly reducedTransparency?: boolean;
  } = {},
): SurfaceMaterial {
  const variant = options.variant ?? 'regular';
  const baseTint =
    options.tint ??
    (variant === 'clear'
      ? theme.color(options.active ? 'glassClearActive' : 'glassClear')
      : variant === 'field'
        ? theme.color(options.active ? 'glassFieldActive' : 'glassField')
        : variant === 'sidebar'
          ? theme.color('glassSidebar')
          : variant === 'within'
            ? theme.color(options.active ? 'glassWithinActive' : 'glassWithin')
            : theme.color(options.active ? 'glassRegularActive' : 'glassRegular'));

  if (options.reducedTransparency || variant === 'within') {
    return new SolidMaterial(variant === 'clear' ? theme.color('surfaceElevated') : baseTint);
  }

  const blurRadius =
    options.blurRadius ??
    (variant === 'clear'
      ? 2
      : variant === 'menu'
        ? theme.palette.blur.md
        : variant === 'sidebar'
          ? theme.palette.blur.glass
          : variant === 'field'
            ? 14
            : 16);
  const saturation = variant === 'field' ? (theme.mode === 'dark' ? 1.7 : 1.95) : 1.5;
  const tintOpacity =
    options.tint !== undefined
      ? variant === 'clear'
        ? 0.7
        : 0.86
      : baseTint.kind === 'rgba' || baseTint.kind === 'oklch'
        ? baseTint.a
        : 0.42;

  return new LiquidGlassMaterial({
    blurRadius,
    refractionStrength: options.refractionStrength ?? (variant === 'clear' ? 20 : 14),
    chromaticDispersion: options.chromaticDispersion ?? (variant === 'clear' ? 0.85 : 0.55),
    saturation,
    tintColor: baseTint,
    tintOpacity,
    rimPreset: options.rimPreset ?? 'none',
    cornerExponent: 1.4,
  });
}

/**
 * Builds Haus's static, cacheable `LiquidGlassMaterial` (`haus.liquid-glass.v1`)
 * for lifted interactive lenses (Switch, Slider, SegmentedControl, TabBar, CategoryDock).
 * Shader uniforms remain constant across frames while the compositor animates transform & opacity.
 */
export function createLensMaterial(
  theme: UiTheme,
  options: {
    readonly refractionStrength?: number;
    readonly chromaticDispersion?: number;
    readonly magnification?: number;
    readonly bevelWidth?: number;
    readonly saturation?: number;
    readonly blurRadius?: number;
    readonly tint?: ColorValue;
    readonly tintOpacity?: number;
    readonly rimPreset?: RimLightingPreset | 'none';
  } = {},
): LiquidGlassMaterial {
  return new LiquidGlassMaterial({
    blurRadius: options.blurRadius ?? 0,
    refractionStrength: options.refractionStrength ?? 24,
    chromaticDispersion: options.chromaticDispersion ?? 1.0,
    magnification: options.magnification ?? 1,
    ...(options.bevelWidth !== undefined ? { bevelWidth: options.bevelWidth } : {}),
    saturation: options.saturation ?? 1.35,
    tintColor: options.tint ?? theme.color('glassLens'),
    tintOpacity: options.tintOpacity ?? (theme.mode === 'dark' ? 0.03 : 0.02),
    rimPreset: options.rimPreset ?? 'none',
    cornerExponent: 1.4,
  });
}

/**
 * Builds the theme- and blur-aware frosted `BackdropMaterial` shared by persistent chrome
 * such as `DesktopTopbar` and blurred `SegmentedControl` tracks.
 */
export function createPersistentBarBackdropMaterial(
  theme: UiTheme,
  liquidGlass?: PersistentBarGlassConfig,
): BackdropMaterial {
  const resolved = liquidGlass
    ? resolvePersistentBarGlass(liquidGlass, theme.mode === 'dark')
    : undefined;
  const blurRadius =
    resolved && (liquidGlass?.enabled || liquidGlass?.blurPx !== undefined)
      ? resolved.blurRadius
      : 24;
  const saturation = resolved?.saturation ?? 1.25;
  const hasExplicitGlassSetting = Boolean(
    resolved && (liquidGlass?.enabled || liquidGlass?.blurPx !== undefined),
  );
  const tintOpacity = hasExplicitGlassSetting
    ? resolved?.blurRadius === 0
      ? 0.78
      : resolved?.tintOpacity
    : (resolved?.tintOpacity ?? (theme.mode === 'dark' ? 0.56 : 0.5));
  return new BackdropMaterial(
    {
      blurRadius,
      saturation,
      tintColor: colorToken('canvas'),
      tintOpacity,
    },
    { fallbackColor: colorToken('card') },
  );
}
