/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { colorToken, type SemanticColorToken } from '../../ir/geometry.js';
import type { UiTheme } from '../../ir/node.js';
import { resolveColorToSrgb } from '../../renderers/contract.js';
import type { ChartColorInput, ChartThresholdStop } from './types.js';

export interface RgbaChannels {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampByte(value: number): number {
  return Math.round(Math.max(0, Math.min(255, value)));
}

function linearToSrgb(channel: number): number {
  const c = clamp01(channel);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** Converts OKLCH (`l: 0..1, c >= 0, h: deg`) directly to sRGB RGBA channels for Canvas2D & SVG. */
export function oklchToRgba(l: number, c: number, h: number, a = 1): RgbaChannels {
  const hr = (h * Math.PI) / 180;
  const aLab = c * Math.cos(hr);
  const bLab = c * Math.sin(hr);
  const l_ = l + 0.3963377774 * aLab + 0.2158037573 * bLab;
  const m_ = l - 0.1055613458 * aLab - 0.0638541728 * bLab;
  const s_ = l - 0.0894841775 * aLab - 1.291485548 * bLab;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  const rLin = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
  return {
    r: clampByte(linearToSrgb(rLin) * 255),
    g: clampByte(linearToSrgb(gLin) * 255),
    b: clampByte(linearToSrgb(bLin) * 255),
    a: clamp01(a),
  };
}

export function parseCssToRgba(input: string): RgbaChannels | undefined {
  const trimmed = input.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return {
        r: Number.parseInt(raw[0]! + raw[0]!, 16),
        g: Number.parseInt(raw[1]! + raw[1]!, 16),
        b: Number.parseInt(raw[2]! + raw[2]!, 16),
        a: 1,
      };
    }
    return {
      r: Number.parseInt(raw.slice(0, 2), 16),
      g: Number.parseInt(raw.slice(2, 4), 16),
      b: Number.parseInt(raw.slice(4, 6), 16),
      a: raw.length === 8 ? Number.parseInt(raw.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgb =
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (rgb) {
    const alphaRaw = rgb[4];
    const a =
      alphaRaw === undefined
        ? 1
        : alphaRaw.endsWith('%')
          ? Number.parseFloat(alphaRaw) / 100
          : Number.parseFloat(alphaRaw);
    return {
      r: clampByte(Number.parseFloat(rgb[1]!)),
      g: clampByte(Number.parseFloat(rgb[2]!)),
      b: clampByte(Number.parseFloat(rgb[3]!)),
      a: clamp01(a),
    };
  }
  const ok =
    /^oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (ok) {
    const lRaw = ok[1]!;
    const l = lRaw.endsWith('%') ? Number.parseFloat(lRaw) / 100 : Number.parseFloat(lRaw);
    const c = Number.parseFloat(ok[2]!);
    const h = Number.parseFloat(ok[3]!);
    const aRaw = ok[4];
    const a =
      aRaw === undefined
        ? 1
        : aRaw.endsWith('%')
          ? Number.parseFloat(aRaw) / 100
          : Number.parseFloat(aRaw);
    return oklchToRgba(l, c, h, a);
  }
  return undefined;
}

export function formatRgba(ch: RgbaChannels): string {
  if (ch.a >= 0.999) return `rgb(${ch.r}, ${ch.g}, ${ch.b})`;
  return `rgba(${ch.r}, ${ch.g}, ${ch.b}, ${Number(ch.a.toFixed(3))})`;
}

/** Converts any Haus `ColorValue`, token, or CSS color string into an sRGB CSS string usable on Canvas2D/Skia and SVG. */
export function resolveChartColor(
  input: ChartColorInput | undefined,
  theme: UiTheme,
  fallback: string,
): string {
  if (!input) return fallback;
  if (typeof input === 'string') {
    if (Object.prototype.hasOwnProperty.call(theme.palette.colors, input)) {
      const [r, g, b, a] = resolveColorToSrgb(colorToken(input as SemanticColorToken), theme);
      return formatRgba({ r, g, b, a });
    }
    const parsed = parseCssToRgba(input);
    return parsed ? formatRgba(parsed) : input;
  }
  const [r, g, b, a] = resolveColorToSrgb(input, theme);
  return formatRgba({ r, g, b, a });
}

/** Returns `color` with its alpha channel set to `alpha` (`0..1`). */
export function withChartAlpha(color: string, alpha: number): string {
  const parsed = parseCssToRgba(color);
  if (!parsed) return color;
  return formatRgba({ ...parsed, a: clamp01(alpha) });
}

/** Linearly mixes two CSS colors (`ratio = 0` -> `a`, `ratio = 1` -> `b`). */
export function mixChartColors(a: string, b: string, ratio: number): string {
  const ca = parseCssToRgba(a);
  const cb = parseCssToRgba(b);
  if (!ca || !cb) return ratio < 0.5 ? a : b;
  const t = clamp01(ratio);
  return formatRgba({
    r: clampByte(ca.r + (cb.r - ca.r) * t),
    g: clampByte(ca.g + (cb.g - ca.g) * t),
    b: clampByte(ca.b + (cb.b - ca.b) * t),
    a: ca.a + (cb.a - ca.a) * t,
  });
}

/** Picks high-contrast foreground text color (`#ffffff` or `#111114`) over a fill, alpha-composited on mode backdrop. */
export function contrastInkForFill(fill: string, mode: 'dark' | 'light' = 'dark'): string {
  const ch = parseCssToRgba(fill);
  if (!ch) return mode === 'dark' ? '#ffffff' : '#111114';
  const bg = mode === 'dark' ? 28 : 255;
  const r = ch.r * ch.a + bg * (1 - ch.a);
  const g = ch.g * ch.a + bg * (1 - ch.a);
  const b = ch.b * ch.a + bg * (1 - ch.a);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum > 0.56 ? '#111114' : '#ffffff';
}

/** Resolves a value against ordered color threshold stops (e.g., thermal, AQI, battery). */
export function resolveThresholdColor(
  value: number,
  thresholds: readonly ChartThresholdStop[] | undefined,
  theme: UiTheme,
  fallback: string,
): string {
  if (!thresholds || thresholds.length === 0) return fallback;
  const sorted = [...thresholds].sort((a, b) => a.value - b.value);
  let chosen = sorted[0]!;
  for (const stop of sorted) {
    if (value >= stop.value) chosen = stop;
    else break;
  }
  return resolveChartColor(chosen.color, theme, fallback);
}
