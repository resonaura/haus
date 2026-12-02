/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { hsToRgb, kelvinToMireds, miredsToKelvin, rgbToHs } from '../../device/capability.js';

export type RgbTriplet = readonly [number, number, number];

export { kelvinToMireds, miredsToKelvin };

export interface KelvinBounds {
  readonly minKelvin: number;
  readonly maxKelvin: number;
  readonly step?: number;
  readonly discreteValues?: readonly number[];
}

export function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function clampBrightnessPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function rgbToHex(rgb: RgbTriplet): string {
  return (
    '#' +
    rgb.map((channel) => clampByte(channel).toString(16).padStart(2, '0').toUpperCase()).join('')
  );
}

export function hexToRgb(input: string): RgbTriplet | null {
  const cleaned = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    const r = Number.parseInt(cleaned[0] + cleaned[0], 16);
    const g = Number.parseInt(cleaned[1] + cleaned[1], 16);
    const b = Number.parseInt(cleaned[2] + cleaned[2], 16);
    return [r, g, b];
  }
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    return [r, g, b];
  }
  return null;
}

export function normalizeHexInput(input: string): string | null {
  const rgb = hexToRgb(input);
  return rgb ? rgbToHex(rgb) : null;
}

export function hsvToRgbTriplet(hue: number, saturation: number): RgbTriplet {
  const { r, g, b } = hsToRgb(hue, saturation);
  return [r, g, b];
}

export function rgbTripletToHs(rgb: RgbTriplet): {
  readonly hue: number;
  readonly saturation: number;
} {
  const { h, s } = rgbToHs(rgb[0], rgb[1], rgb[2]);
  return { hue: h, saturation: s };
}

/** Converts CIE 1931 xy chromaticity into gamma-corrected sRGB channels. */
export function xyToRgbTriplet(x: number, y: number): RgbTriplet | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || y <= 0) return null;
  const z = (1 - x - y) / y;
  const linear = [
    (3.2406 * x) / y - 1.5372 - 0.4986 * z,
    (-0.9689 * x) / y + 1.8758 + 0.0415 * z,
    (0.0557 * x) / y - 0.204 + 1.057 * z,
  ].map((c) => Math.max(0, c));
  const peak = Math.max(1, ...linear);
  const gamma = linear.map((c) => {
    const v = c / peak;
    return clampByte(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  });
  return [gamma[0] ?? 255, gamma[1] ?? 255, gamma[2] ?? 255];
}

/** Perceptual warm-to-cool preview RGB calibrated for correlated color temperatures. */
export function kelvinToPreviewRgb(kelvin: number): RgbTriplet {
  const clamped = Math.max(1500, Math.min(10000, Number.isFinite(kelvin) ? kelvin : 3000));
  const t = clamped / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g =
    t <= 66
      ? 99.4708025861 * Math.log(t) - 161.1195681661
      : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  // Soften mid-range yellows/blues slightly so whites remain refined on glass surfaces.
  const red = clampByte(r);
  const green = clampByte(g);
  const blue = clampByte(b);
  if (clamped >= 3600 && clamped <= 5200) {
    return [
      clampByte(red * 0.94 + 255 * 0.06),
      clampByte(green * 0.94 + 249 * 0.06),
      clampByte(blue * 0.92 + 244 * 0.08),
    ];
  }
  return [red, green, blue];
}

export function kelvinToWarmthLabel(kelvin: number): string {
  if (kelvin <= 2400) return 'Warm glow';
  if (kelvin <= 3300) return 'Warm white';
  if (kelvin <= 4300) return 'Soft white';
  if (kelvin <= 5200) return 'Neutral white';
  return 'Cool daylight';
}

export function quantizeKelvin(kelvin: number, bounds: KelvinBounds): number {
  const min = Math.max(1000, Math.round(Math.min(bounds.minKelvin, bounds.maxKelvin)));
  const max = Math.max(min, Math.round(Math.max(bounds.minKelvin, bounds.maxKelvin)));
  const finite = Number.isFinite(kelvin) ? kelvin : Math.round((min + max) / 2);
  const clamped = Math.max(min, Math.min(max, Math.round(finite)));
  if (bounds.discreteValues && bounds.discreteValues.length > 0) {
    let best = bounds.discreteValues[0]!;
    let bestDiff = Math.abs(clamped - best);
    for (const candidate of bounds.discreteValues) {
      const diff = Math.abs(clamped - candidate);
      if (diff < bestDiff) {
        best = candidate;
        bestDiff = diff;
      }
    }
    return Math.max(min, Math.min(max, Math.round(best)));
  }
  const step = bounds.step && bounds.step > 1 ? Math.round(bounds.step) : 1;
  if (step === 1) return clamped;
  const snapped = min + Math.round((clamped - min) / step) * step;
  return Math.max(min, Math.min(max, snapped));
}

export function ratioToTemperatureKelvin(ratio: number, bounds: KelvinBounds): number {
  const u = clampUnit(ratio);
  const raw = bounds.minKelvin + u * (bounds.maxKelvin - bounds.minKelvin);
  return quantizeKelvin(raw, bounds);
}

export function temperatureKelvinToRatio(kelvin: number, bounds: KelvinBounds): number {
  const span = bounds.maxKelvin - bounds.minKelvin;
  if (span <= 0) return 0.5;
  return clampUnit((kelvin - bounds.minKelvin) / span);
}

/**
 * Converts normalized 2D color field coordinates into Hue (0..360) and Saturation (0..100).
 * Top edge (`ratioY = 0`) represents neutral white (`S = 0%`); bottom edge (`ratioY = 1`) is full chroma (`S = 100%`).
 */
export function fieldRatioToHs(
  ratioX: number,
  ratioY: number,
): { readonly hue: number; readonly saturation: number } {
  const x = clampUnit(ratioX);
  const y = clampUnit(ratioY);
  const hue = Math.round(x * 360) % 360;
  const saturation = Math.round(y * 100);
  return { hue, saturation };
}

export function hsToFieldRatio(
  hue: number,
  saturation: number,
): { readonly ratioX: number; readonly ratioY: number } {
  const normalizedHue = ((hue % 360) + 360) % 360;
  const normalizedSat = Math.max(0, Math.min(100, saturation));
  return {
    ratioX: clampUnit(normalizedHue / 360),
    ratioY: clampUnit(normalizedSat / 100),
  };
}
