/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { DEFAULT_VIEWPORT, corners, rgba } from '../ir/geometry.js';
import {
  DEFAULT_LIQUID_GLASS_SETTINGS,
  sanitizeLiquidGlassSettings,
  uniformsFromLiquidGlassSettings,
  type LiquidGlassSettings,
} from '../ir/liquid-glass-shader.js';
import { createDefaultShaderRegistry, LiquidGlassMaterial } from '../ir/materials.js';
import { createHausUiTheme } from '../generated/heroui-tokens.js';
import type { RenderContext } from './contract.js';
import { resolveShaderBackdrop } from './shader/uniforms.js';
import { useDomShaderBackdrop } from './shader/manager.js';

export interface UseLiquidGlassSurfaceOptions {
  readonly settings?: Partial<LiquidGlassSettings> | null;
  readonly cornerRadiusPx?: number;
  readonly isDark?: boolean;
}

export interface LiquidGlassSurfaceBinding<TElement extends HTMLElement = HTMLElement> {
  readonly ref: React.RefObject<TElement | null>;
  readonly filterSvg: React.ReactElement | null;
  readonly style: React.CSSProperties;
  readonly enabled: boolean;
  readonly settings: LiquidGlassSettings;
}

const SHARED_REGISTRY = createDefaultShaderRegistry();
const DARK_THEME = createHausUiTheme('dark');
const LIGHT_THEME = createHausUiTheme('light');

/**
 * React hook binding the canonical `liquid-glass.wgsl` shader (Snell bevel refraction,
 * chromatic prism dispersion, magnification, saturation, tint, and analytical rim lighting)
 * to a live DOM surface via `DomShaderBackdropManager`.
 */
export function useLiquidGlassSurface<TElement extends HTMLElement = HTMLElement>(
  options: UseLiquidGlassSurfaceOptions = {},
): LiquidGlassSurfaceBinding<TElement> {
  const settings = React.useMemo(
    () => sanitizeLiquidGlassSettings({ ...DEFAULT_LIQUID_GLASS_SETTINGS, ...options.settings }),
    [options.settings],
  );
  const cornerRadiusPx = options.cornerRadiusPx ?? 32;
  const isDark = options.isDark ?? true;
  const ref = React.useRef<TElement | null>(null);

  const uniforms = React.useMemo(
    () => uniformsFromLiquidGlassSettings(settings, 1, isDark, cornerRadiusPx),
    [cornerRadiusPx, isDark, settings],
  );

  const effectiveBlurRadius = React.useMemo(() => {
    const raw = uniforms.u_blur_radius ?? 0;
    if (settings.sliderMode <= 0.001) return 0;
    if (settings.sliderMode < 0.15) {
      return Number((raw * (settings.sliderMode / 0.15)).toFixed(2));
    }
    return raw;
  }, [settings.sliderMode, uniforms.u_blur_radius]);

  const resolvedShader = React.useMemo(() => {
    if (!settings.enabled) return undefined;
    const material = new LiquidGlassMaterial({
      blurRadius: effectiveBlurRadius,
      refractionStrength: settings.refractionStrength,
      chromaticDispersion: settings.dispersion,
      bevelWidth: settings.edgeWidth,
      ior: settings.ior,
      saturation: settings.saturation,
      specularDial: settings.specularDial,
      edgeHighlight: settings.edgeHighlight,
      darkenedEdge: settings.darkenedEdge,
      nativeRim: settings.specularDial > 0 || settings.edgeHighlight > 0,
      tintColor: rgba(
        Math.round(uniforms.u_tint_r * 255),
        Math.round(uniforms.u_tint_g * 255),
        Math.round(uniforms.u_tint_b * 255),
        1,
      ),
      tintOpacity: uniforms.u_tint_a,
      rimPreset: settings.specularDial > 0 || settings.edgeHighlight > 0 ? 'panel' : 'none',
      cornerExponent: 1.4,
    });
    const ctx: RenderContext = {
      theme: isDark ? DARK_THEME : LIGHT_THEME,
      viewport: DEFAULT_VIEWPORT,
      shaderRegistry: SHARED_REGISTRY,
    };
    return (
      resolveShaderBackdrop(material.toIR(), corners(cornerRadiusPx, 'superellipse', 1.4), ctx) ??
      undefined
    );
  }, [cornerRadiusPx, effectiveBlurRadius, isDark, settings, uniforms]);

  useDomShaderBackdrop(ref, resolvedShader);

  const style = React.useMemo<React.CSSProperties>(() => {
    if (!settings.enabled || !resolvedShader) return {};
    const styleMap: React.CSSProperties & Record<string, string | number | undefined> = {
      backgroundColor: resolvedShader.fallbackBackgroundColor,
      backdropFilter: resolvedShader.fallbackBackdropFilter || undefined,
      WebkitBackdropFilter: resolvedShader.fallbackBackdropFilter || undefined,
      '--haus-lg-bevel-width': `${settings.edgeWidth}px`,
      '--haus-lg-refraction': String(settings.refractionStrength),
      '--haus-lg-dispersion': String(settings.dispersion),
      '--haus-lg-blur-radius': `${Math.round(effectiveBlurRadius)}px`,
    };
    return styleMap;
  }, [effectiveBlurRadius, resolvedShader, settings]);

  return {
    ref,
    filterSvg: null,
    style,
    enabled: settings.enabled,
    settings,
  };
}
