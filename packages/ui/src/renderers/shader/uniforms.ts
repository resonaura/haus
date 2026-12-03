/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  PILL_RADIUS_THRESHOLD,
  superellipseToContinuousRadiusRatio,
  type CornerRadius,
} from '../../ir/geometry.js';
import type { ShaderMaterialIR, ShaderUniformValue } from '../../ir/materials.js';
import {
  resolveColorToCss,
  resolveColorToRgbaTuple,
  resolveColorToSrgb,
  type RenderContext,
} from '../contract.js';

export type RgbaFloatTuple = readonly [number, number, number, number];

export interface ResolvedLiquidGlassParams {
  readonly enabled: boolean;
  readonly blurRadius: number;
  readonly cornerRadius?: number;
  readonly bevelWidth?: number;
  readonly ior: number;
  readonly magnification?: number;
  readonly refractionStrength: number;
  readonly dispersion: number;
  readonly saturation: number;
  readonly specularDial: number;
  readonly edgeHighlight: number;
  readonly darkenedEdge: number;
  readonly nativeRim: boolean;
  readonly tintColor?: string;
  readonly tintOpacity: number;
  readonly isDark: boolean;
}

export interface ResolvedShaderBackdrop {
  readonly shaderId: string;
  readonly wgsl?: string;
  readonly glsl?: string;
  readonly samplesBackdrop: boolean;
  readonly blurRadius: number;
  readonly saturation: number;
  readonly cornerSmoothing: number;
  readonly cornerRadii: readonly [number, number, number, number];
  readonly params: readonly number[];
  readonly colors: readonly RgbaFloatTuple[];
  readonly colorCss: readonly string[];
  readonly liquidGlass?: ResolvedLiquidGlassParams;
  readonly fallbackBackdropFilter: string;
  readonly fallbackBackgroundColor: string;
  readonly signature: string;
}

function readUniformF32(
  uniforms: Readonly<Record<string, ShaderUniformValue>> | undefined,
  key: string,
): number | undefined {
  const entry = uniforms?.[key];
  return entry?.type === 'f32' && Number.isFinite(entry.value) ? entry.value : undefined;
}

function scaleContinuousRadius(radius: number, ratio: number): number {
  if (radius <= 0 || radius >= PILL_RADIUS_THRESHOLD) return radius;
  return Number((radius * ratio).toFixed(2));
}

function resolveCornerGeometry(corners: CornerRadius | undefined): {
  readonly cornerSmoothing: number;
  readonly cornerRadii: readonly [number, number, number, number];
  readonly uniformRadius?: number;
} {
  if (!corners) {
    return { cornerSmoothing: 0, cornerRadii: [0, 0, 0, 0] };
  }
  const maxRadius = Math.max(
    corners.topLeft,
    corners.topRight,
    corners.bottomRight,
    corners.bottomLeft,
  );
  const useContinuous =
    corners.shape === 'superellipse' && maxRadius > 0 && maxRadius < PILL_RADIUS_THRESHOLD;
  const ratio = useContinuous ? superellipseToContinuousRadiusRatio(corners.exponent ?? 1.4) : 1;
  const tl = scaleContinuousRadius(Math.max(0, corners.topLeft), ratio);
  const tr = scaleContinuousRadius(Math.max(0, corners.topRight), ratio);
  const br = scaleContinuousRadius(Math.max(0, corners.bottomRight), ratio);
  const bl = scaleContinuousRadius(Math.max(0, corners.bottomLeft), ratio);
  const allEqual = tl === tr && tr === br && br === bl;
  return {
    cornerSmoothing: useContinuous ? 1 : 0,
    cornerRadii: [tl, tr, br, bl],
    uniformRadius: allEqual ? tl : undefined,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function hashStringFnv1a(source: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function formatFallbackBackdrop(
  blurRadius: number,
  saturation: number,
  brightness?: number,
  contrast?: number,
): string {
  const parts: string[] = [];
  if (blurRadius > 0) parts.push(`blur(${Number(blurRadius.toFixed(2))}px)`);
  if (saturation !== 1) parts.push(`saturate(${Math.round(saturation * 100)}%)`);
  if (brightness !== undefined && brightness !== 1) {
    parts.push(`brightness(${Math.round(brightness * 100)}%)`);
  }
  if (contrast !== undefined && contrast !== 1) {
    parts.push(`contrast(${Math.round(contrast * 100)}%)`);
  }
  return parts.join(' ');
}

function resolveTintBackgroundCss(
  rgbaTuple: RgbaFloatTuple,
  tintOpacity: number | undefined,
): string {
  const r = Math.round(clamp(rgbaTuple[0], 0, 1) * 255);
  const g = Math.round(clamp(rgbaTuple[1], 0, 1) * 255);
  const b = Math.round(clamp(rgbaTuple[2], 0, 1) * 255);
  const alpha = tintOpacity !== undefined ? clamp(tintOpacity, 0, 1) : clamp(rgbaTuple[3], 0, 1);
  if (alpha <= 0.001) return 'transparent';
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

function buildSignature(
  shaderId: string,
  source: string,
  blurRadius: number,
  cornerSmoothing: number,
  cornerRadii: readonly [number, number, number, number],
  params: readonly number[],
  colors: readonly RgbaFloatTuple[],
): string {
  const pStr = params.map((v) => Number(v.toFixed(4))).join(',');
  const cStr = colors.map((c) => c.map((n) => Number(n.toFixed(3))).join(',')).join('|');
  const rStr = cornerRadii.map((r) => Number(r.toFixed(2))).join(',');
  return `${shaderId}:${hashStringFnv1a(source)}:b${Number(blurRadius.toFixed(2))}:cs${cornerSmoothing}:r${rStr}:p[${pStr}]:c[${cStr}]`;
}

/**
 * Resolves any `ShaderMaterialIR` (built-in `haus.liquid-glass.v1` or custom WGSL/GLSL shader)
 * into a single canonical uniform/corner/color layout shared 1:1 by GPUIX and Web/Electron.
 */
export function resolveShaderBackdrop(
  material: ShaderMaterialIR,
  corners: CornerRadius | undefined,
  context: RenderContext,
): ResolvedShaderBackdrop | null {
  const pass = material.passes[0];
  if (!pass) return null;

  const registered = context.shaderRegistry.get(pass.id);
  const wgsl = pass.targets.wgsl ?? registered?.targets.wgsl;
  const glsl = pass.targets.glsl ?? registered?.targets.glsl;
  const dark = context.theme.mode === 'dark';
  const cornerGeom = resolveCornerGeometry(corners);

  if (pass.id === 'haus.liquid-glass.v1') {
    const rawRefr = readUniformF32(pass.uniforms, 'refractionStrength') ?? 16;
    const rawDisp = readUniformF32(pass.uniforms, 'dispersion') ?? 0.65;
    const rawMag = readUniformF32(pass.uniforms, 'magnification');
    const rawBevel = readUniformF32(pass.uniforms, 'bevelWidth');
    const rawIor = readUniformF32(pass.uniforms, 'ior');
    const rawSat = readUniformF32(pass.uniforms, 'saturation');
    const rawBlur =
      readUniformF32(pass.uniforms, 'blurRadius') ?? material.backdrop?.blurRadius ?? 20;
    const rawTintOp =
      readUniformF32(pass.uniforms, 'tintOpacity') ??
      material.backdrop?.tintOpacity ??
      (dark ? 0.34 : 0.28);
    const tintColorValue =
      pass.uniforms.tintColor?.type === 'color'
        ? pass.uniforms.tintColor.value
        : material.backdrop?.tintColor;

    const rim = material.rimLighting;
    const explicitSpecular = readUniformF32(pass.uniforms, 'specularDial');
    const explicitEdgeHighlight = readUniformF32(pass.uniforms, 'edgeHighlight');
    const explicitDarkenedEdge = readUniformF32(pass.uniforms, 'darkenedEdge');
    const explicitNativeRim = readUniformF32(pass.uniforms, 'nativeRim');

    const refractionStrength =
      Math.abs(rawRefr) > 2 ? clamp(rawRefr / 20, -1.5, 1.5) : clamp(rawRefr, -2, 2);
    const dispersion = clamp(rawDisp > 0.35 ? rawDisp * 0.22 : rawDisp, 0, 2);
    const bevelWidth = clamp(rawBevel ?? 13.28, 4, 48);
    const ior = clamp(rawIor ?? 1.5, 1.05, 2.5);
    const saturation = clamp(rawSat ?? material.backdrop?.saturation ?? (dark ? 1.28 : 1.22), 0, 3);
    const specularDial = clamp(explicitSpecular ?? (rim ? rim.specularIntensity : 0), 0, 2);
    const edgeHighlight = clamp(explicitEdgeHighlight ?? (rim ? 0.42 : 0), 0, 2);
    const darkenedEdge = clamp(explicitDarkenedEdge ?? (rim ? rim.edgeDarkening : 0), 0, 0.85);
    const nativeRim = explicitNativeRim !== undefined ? explicitNativeRim > 0.5 : rim !== undefined;
    const tintOpacity = clamp(rawTintOp, 0, 1);
    const magnification = clamp(rawMag ?? 1, 0.5, 2.5);
    const blurRadius = clamp(rawBlur, 0, 64);

    const defaultTint: RgbaFloatTuple = dark ? [0.1, 0.1, 0.12, 1] : [0.98, 0.98, 1, 1];
    const tintTuple: RgbaFloatTuple = tintColorValue
      ? resolveColorToRgbaTuple(tintColorValue, context.theme)
      : defaultTint;
    const tintCss = tintColorValue
      ? resolveColorToCss(tintColorValue, context.theme, false)
      : undefined;

    const explicitRadius = cornerGeom.uniformRadius ?? 0;
    const params: readonly number[] = [
      explicitRadius,
      bevelWidth,
      ior,
      refractionStrength,
      dispersion,
      saturation,
      specularDial,
      edgeHighlight,
      darkenedEdge,
      nativeRim ? 1 : 0,
      tintOpacity,
      dark ? 1 : 0,
      magnification,
      0,
      0,
      0,
    ];
    const colors: readonly RgbaFloatTuple[] = [tintTuple, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    const colorCss: readonly string[] = [
      tintCss ?? (dark ? 'rgb(26, 26, 31)' : 'rgb(250, 250, 255)'),
      'rgba(0, 0, 0, 0)',
      'rgba(0, 0, 0, 0)',
      'rgba(0, 0, 0, 0)',
    ];

    const liquidGlass: ResolvedLiquidGlassParams = {
      enabled: !context.viewport.reducedTransparency,
      blurRadius,
      ...(cornerGeom.uniformRadius !== undefined ? { cornerRadius: cornerGeom.uniformRadius } : {}),
      ...(rawBevel !== undefined ? { bevelWidth } : {}),
      ior,
      ...(rawMag !== undefined && Math.abs(rawMag - 1) > 1e-4 ? { magnification } : {}),
      refractionStrength,
      dispersion,
      saturation,
      specularDial,
      edgeHighlight,
      darkenedEdge,
      nativeRim,
      ...(tintCss ? { tintColor: tintCss } : {}),
      tintOpacity,
      isDark: dark,
    };

    const fallbackBackdropFilter = formatFallbackBackdrop(
      blurRadius,
      saturation,
      material.backdrop?.brightness,
      material.backdrop?.contrast,
    );
    const fallbackBackgroundColor = resolveTintBackgroundCss(tintTuple, tintOpacity);

    return {
      shaderId: pass.id,
      wgsl,
      glsl,
      samplesBackdrop: pass.samplesBackdrop,
      blurRadius,
      saturation,
      cornerSmoothing: cornerGeom.cornerSmoothing,
      cornerRadii: cornerGeom.cornerRadii,
      params,
      colors,
      colorCss,
      liquidGlass,
      fallbackBackdropFilter,
      fallbackBackgroundColor,
      signature: buildSignature(
        pass.id,
        wgsl ?? glsl ?? '',
        blurRadius,
        cornerGeom.cornerSmoothing,
        cornerGeom.cornerRadii,
        params,
        colors,
      ),
    };
  }

  // Generic custom ShaderPassDescriptor: pack scalar/vector uniforms into GPUI params[0..15]
  // and color uniforms into colors[0..3] in deterministic declaration order.
  const params = Array.from({ length: 16 }, () => 0);
  const colors: RgbaFloatTuple[] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const colorCss: string[] = [
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
  ];
  let paramCursor = 0;
  let colorCursor = 0;

  for (const uniform of Object.values(pass.uniforms)) {
    if (uniform.type === 'f32') {
      if (paramCursor < 16) params[paramCursor++] = uniform.value;
    } else if (uniform.type === 'vec2') {
      for (const n of uniform.value) if (paramCursor < 16) params[paramCursor++] = n;
    } else if (uniform.type === 'vec3') {
      for (const n of uniform.value) if (paramCursor < 16) params[paramCursor++] = n;
    } else if (uniform.type === 'vec4') {
      for (const n of uniform.value) if (paramCursor < 16) params[paramCursor++] = n;
    } else if (uniform.type === 'color' && colorCursor < 4) {
      colors[colorCursor] = resolveColorToRgbaTuple(uniform.value, context.theme);
      colorCss[colorCursor] = resolveColorToCss(uniform.value, context.theme, false);
      colorCursor += 1;
    }
  }

  const blurRadius = clamp(material.backdrop?.blurRadius ?? 0, 0, 64);
  const saturation = clamp(material.backdrop?.saturation ?? 1, 0, 3);
  const fallbackColor = material.backdrop?.tintColor ?? material.fallbackColor;
  const fallbackSrgb = resolveColorToSrgb(fallbackColor, context.theme);
  const fallbackTintOp =
    material.backdrop?.tintOpacity !== undefined && fallbackSrgb[3] >= 0.99
      ? material.backdrop.tintOpacity
      : fallbackSrgb[3];

  return {
    shaderId: pass.id,
    wgsl,
    glsl,
    samplesBackdrop: pass.samplesBackdrop,
    blurRadius,
    saturation,
    cornerSmoothing: cornerGeom.cornerSmoothing,
    cornerRadii: cornerGeom.cornerRadii,
    params,
    colors,
    colorCss,
    fallbackBackdropFilter: formatFallbackBackdrop(
      blurRadius,
      saturation,
      material.backdrop?.brightness,
      material.backdrop?.contrast,
    ),
    fallbackBackgroundColor: resolveTintBackgroundCss(
      [fallbackSrgb[0] / 255, fallbackSrgb[1] / 255, fallbackSrgb[2] / 255, fallbackSrgb[3]],
      fallbackTintOp,
    ),
    signature: buildSignature(
      pass.id,
      wgsl ?? glsl ?? '',
      blurRadius,
      cornerGeom.cornerSmoothing,
      cornerGeom.cornerRadii,
      params,
      colors,
    ),
  };
}
