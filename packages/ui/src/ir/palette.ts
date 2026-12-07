/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { oklch, type ColorValue } from './geometry.js';
import type { ThemeMode } from './node.js';

export interface ThemeChromaSpec {
  /** OKLCH hue angle in degrees (`0..360`). Ignored when `chroma === 0`. */
  readonly hue: number;
  /** OKLCH chroma (`0` = pure achromatic neutral without color cast). */
  readonly chroma: number;
}

export type ThemeAccentSpec =
  | { readonly mode: 'monochrome' }
  | { readonly mode: 'chromatic'; readonly hue: number; readonly chroma: number };

export type ThemeSpectrumRole =
  'blue' | 'cyan' | 'teal' | 'green' | 'yellow' | 'amber' | 'orange' | 'red' | 'rose' | 'violet';

export type ThemeSpectrumSpecs = Partial<Record<ThemeSpectrumRole, ThemeChromaSpec>>;

export interface ThemeDataPaletteSpec {
  /**
   * Ordered app-wide categorical series colors shared across charts, telemetry, and badges.
   * Accepts mode-agnostic OKLCH `ThemeChromaSpec` entries (auto-calibrated for dark & light)
   * or explicit `ColorValue` entries.
   */
  readonly series?: readonly (ThemeChromaSpec | ColorValue)[];
  /** Named spectrum hue specs shared across HA devices, status indicators, and custom themes. */
  readonly spectrum?: ThemeSpectrumSpecs;
}

export const DEFAULT_THEME_SPECTRUM: Readonly<Record<ThemeSpectrumRole, ThemeChromaSpec>> = {
  blue: { hue: 250, chroma: 0.165 },
  cyan: { hue: 206, chroma: 0.14 },
  teal: { hue: 175, chroma: 0.145 },
  green: { hue: 152, chroma: 0.16 },
  yellow: { hue: 86, chroma: 0.16 },
  amber: { hue: 62, chroma: 0.17 },
  orange: { hue: 44, chroma: 0.17 },
  red: { hue: 26, chroma: 0.2 },
  rose: { hue: 354, chroma: 0.175 },
  violet: { hue: 286, chroma: 0.165 },
};

const SPECTRUM_LIGHTNESS: Readonly<Record<ThemeSpectrumRole, readonly [number, number]>> = {
  blue: [0.71, 0.53],
  cyan: [0.73, 0.52],
  teal: [0.72, 0.51],
  green: [0.71, 0.51],
  yellow: [0.78, 0.6],
  amber: [0.74, 0.56],
  orange: [0.72, 0.55],
  red: [0.68, 0.53],
  rose: [0.7, 0.54],
  violet: [0.71, 0.53],
};

function isColorValue(entry: ThemeChromaSpec | ColorValue): entry is ColorValue {
  return 'kind' in entry;
}

function calibrateSpectrumRole(
  role: ThemeSpectrumRole,
  spec: ThemeChromaSpec,
  appearance: ThemeMode,
): ColorValue {
  const [darkL, lightL] = SPECTRUM_LIGHTNESS[role];
  const dark = appearance === 'dark';
  return oklch(dark ? darkL : lightL, dark ? spec.chroma : spec.chroma * 0.96, spec.hue, 1);
}

/** Derives all 10 mode-calibrated app spectrum colors from a single theme definition. */
export function deriveThemeSpectrum(
  overrides: ThemeSpectrumSpecs | undefined,
  appearance: ThemeMode,
): Record<ThemeSpectrumRole, ColorValue> {
  return {
    blue: calibrateSpectrumRole('blue', overrides?.blue ?? DEFAULT_THEME_SPECTRUM.blue, appearance),
    cyan: calibrateSpectrumRole('cyan', overrides?.cyan ?? DEFAULT_THEME_SPECTRUM.cyan, appearance),
    teal: calibrateSpectrumRole('teal', overrides?.teal ?? DEFAULT_THEME_SPECTRUM.teal, appearance),
    green: calibrateSpectrumRole(
      'green',
      overrides?.green ?? DEFAULT_THEME_SPECTRUM.green,
      appearance,
    ),
    yellow: calibrateSpectrumRole(
      'yellow',
      overrides?.yellow ?? DEFAULT_THEME_SPECTRUM.yellow,
      appearance,
    ),
    amber: calibrateSpectrumRole(
      'amber',
      overrides?.amber ?? DEFAULT_THEME_SPECTRUM.amber,
      appearance,
    ),
    orange: calibrateSpectrumRole(
      'orange',
      overrides?.orange ?? DEFAULT_THEME_SPECTRUM.orange,
      appearance,
    ),
    red: calibrateSpectrumRole('red', overrides?.red ?? DEFAULT_THEME_SPECTRUM.red, appearance),
    rose: calibrateSpectrumRole('rose', overrides?.rose ?? DEFAULT_THEME_SPECTRUM.rose, appearance),
    violet: calibrateSpectrumRole(
      'violet',
      overrides?.violet ?? DEFAULT_THEME_SPECTRUM.violet,
      appearance,
    ),
  };
}

/** Derives the ordered app-wide categorical visualization palette (8+ colors) for an appearance. */
export function deriveThemeSeriesPalette(
  accentSpec: ThemeAccentSpec,
  accentColor: ColorValue,
  spectrum: Readonly<Record<ThemeSpectrumRole, ColorValue>>,
  dataPalette: ThemeDataPaletteSpec | undefined,
  appearance: ThemeMode,
): readonly ColorValue[] {
  const dark = appearance === 'dark';
  const custom = dataPalette?.series;
  if (custom && custom.length > 0) {
    return custom.map((entry) =>
      isColorValue(entry)
        ? entry
        : oklch(dark ? 0.72 : 0.54, dark ? entry.chroma : entry.chroma * 0.96, entry.hue, 1),
    );
  }
  if (accentSpec.mode === 'chromatic') {
    const offsets = [0, 145, 210, 42, 295, 110, 175, 255];
    const chroma = Math.max(0.125, Math.min(0.17, accentSpec.chroma));
    return offsets.map((deg, idx) =>
      idx === 0
        ? accentColor
        : oklch(dark ? 0.72 : 0.54, dark ? chroma : chroma * 0.96, (accentSpec.hue + deg) % 360, 1),
    );
  }
  return [
    spectrum.blue,
    spectrum.green,
    spectrum.amber,
    spectrum.violet,
    spectrum.cyan,
    spectrum.rose,
    spectrum.yellow,
    spectrum.orange,
  ];
}
