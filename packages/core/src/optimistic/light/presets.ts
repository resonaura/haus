/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  hsvToRgbTriplet,
  kelvinToPreviewRgb,
  normalizeHexInput,
  quantizeKelvin,
  rgbToHex,
  rgbTripletToHs,
  type RgbTriplet,
} from './color.js';

export type SavedLightPreset = {
  readonly id: string;
  readonly kind: 'white' | 'color';
  readonly kelvin?: number;
  readonly rgb?: RgbTriplet;
  readonly hue?: number;
  readonly saturation?: number;
  readonly hex?: string;
  readonly label?: string;
  readonly createdAt: number;
};

export type LightPresetInput =
  | {
      readonly kind: 'white';
      readonly kelvin: number;
      readonly label?: string;
    }
  | {
      readonly kind: 'color';
      readonly rgb?: RgbTriplet;
      readonly hue?: number;
      readonly saturation?: number;
      readonly hex?: string;
      readonly label?: string;
    };

export const MAX_SAVED_LIGHT_PRESETS = 24;

export const DEFAULT_STARTER_LIGHT_PRESETS: readonly SavedLightPreset[] = [
  { id: 'preset-warm-2400', kind: 'white', kelvin: 2400, label: 'Amber 2400 K', createdAt: 1 },
  { id: 'preset-warm-3000', kind: 'white', kelvin: 3000, label: 'Warm 3000 K', createdAt: 2 },
  { id: 'preset-soft-4200', kind: 'white', kelvin: 4200, label: 'Neutral 4200 K', createdAt: 3 },
  {
    id: 'preset-color-lavender',
    kind: 'color',
    rgb: [165, 138, 250],
    hue: 254,
    saturation: 45,
    hex: '#A58AFA',
    label: 'Lavender',
    createdAt: 4,
  },
  {
    id: 'preset-color-sky',
    kind: 'color',
    rgb: [184, 212, 255],
    hue: 216,
    saturation: 28,
    hex: '#B8D4FF',
    label: 'Ice blue',
    createdAt: 5,
  },
];

function sanitizeRgb(value: unknown): RgbTriplet | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const [r, g, b] = value.slice(0, 3).map(Number);
  if (![r, g, b].every((ch) => Number.isFinite(ch))) return undefined;
  return [
    Math.max(0, Math.min(255, Math.round(r!))),
    Math.max(0, Math.min(255, Math.round(g!))),
    Math.max(0, Math.min(255, Math.round(b!))),
  ];
}

export function sanitizeSavedLightPresets(value: unknown): SavedLightPreset[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: SavedLightPreset[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 80) : '';
    const kind = item.kind === 'white' || item.kind === 'color' ? item.kind : undefined;
    if (!id || !kind || seen.has(id)) continue;
    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
        ? Math.max(0, Math.round(item.createdAt))
        : out.length + 1;
    const label =
      typeof item.label === 'string' && item.label.trim()
        ? item.label.trim().slice(0, 64)
        : undefined;
    if (kind === 'white') {
      const kelvin =
        typeof item.kelvin === 'number' && Number.isFinite(item.kelvin)
          ? quantizeKelvin(item.kelvin, { minKelvin: 1500, maxKelvin: 9000 })
          : undefined;
      if (!kelvin) continue;
      seen.add(id);
      out.push({ id, kind: 'white', kelvin, ...(label ? { label } : {}), createdAt });
      continue;
    }
    const hexFromInput =
      typeof item.hex === 'string' ? (normalizeHexInput(item.hex) ?? undefined) : undefined;
    const rgb =
      sanitizeRgb(item.rgb) ??
      (typeof item.hue === 'number' && typeof item.saturation === 'number'
        ? hsvToRgbTriplet(item.hue, item.saturation)
        : undefined);
    const resolvedHex = hexFromInput ?? (rgb ? rgbToHex(rgb) : undefined);
    const resolvedRgb =
      rgb ??
      (resolvedHex
        ? sanitizeRgb([
            Number.parseInt(resolvedHex.slice(1, 3), 16),
            Number.parseInt(resolvedHex.slice(3, 5), 16),
            Number.parseInt(resolvedHex.slice(5, 7), 16),
          ])
        : undefined);
    if (!resolvedRgb || !resolvedHex) continue;
    const hs = rgbTripletToHs(resolvedRgb);
    seen.add(id);
    out.push({
      id,
      kind: 'color',
      rgb: resolvedRgb,
      hue:
        typeof item.hue === 'number' && Number.isFinite(item.hue)
          ? ((Math.round(item.hue) % 360) + 360) % 360
          : hs.hue,
      saturation:
        typeof item.saturation === 'number' && Number.isFinite(item.saturation)
          ? Math.max(0, Math.min(100, Math.round(item.saturation)))
          : hs.saturation,
      hex: resolvedHex,
      ...(label ? { label } : {}),
      createdAt,
    });
    if (out.length >= MAX_SAVED_LIGHT_PRESETS) break;
  }
  return out;
}

/** Resolves effective presets, falling back to starter swatches only before user customization. */
export function resolveLightPresets(
  saved: readonly SavedLightPreset[] | undefined,
): SavedLightPreset[] {
  if (saved !== undefined) return [...saved];
  return [...DEFAULT_STARTER_LIGHT_PRESETS];
}

export function presetPreviewRgb(preset: SavedLightPreset): RgbTriplet {
  if (preset.kind === 'white') return kelvinToPreviewRgb(preset.kelvin ?? 3000);
  if (preset.rgb) return preset.rgb;
  if (preset.hue !== undefined && preset.saturation !== undefined) {
    return hsvToRgbTriplet(preset.hue, preset.saturation);
  }
  return [255, 255, 255];
}

export function isPresetActiveForLight(
  preset: SavedLightPreset,
  state: {
    readonly activeMode: 'white' | 'color' | null;
    readonly kelvin: number | null;
    readonly hex: string;
    readonly isOn: boolean;
  },
): boolean {
  if (!state.isOn) return false;
  if (preset.kind === 'white') {
    return (
      state.activeMode === 'white' &&
      state.kelvin !== null &&
      preset.kelvin !== undefined &&
      Math.abs(state.kelvin - preset.kelvin) <= 35
    );
  }
  return (
    state.activeMode === 'color' &&
    Boolean(preset.hex) &&
    preset.hex!.toUpperCase() === state.hex.toUpperCase()
  );
}

export function upsertSavedLightPreset(
  existing: readonly SavedLightPreset[] | undefined,
  input: LightPresetInput,
  now = Date.now(),
): SavedLightPreset[] {
  const base = resolveLightPresets(existing);
  if (input.kind === 'white') {
    const kelvin = quantizeKelvin(input.kelvin, { minKelvin: 1500, maxKelvin: 9000 });
    const matchIndex = base.findIndex(
      (item) =>
        item.kind === 'white' && item.kelvin !== undefined && Math.abs(item.kelvin - kelvin) <= 25,
    );
    const id = matchIndex >= 0 ? base[matchIndex]!.id : `preset-white-${kelvin}`;
    const entry: SavedLightPreset = {
      id,
      kind: 'white',
      kelvin,
      ...(input.label ? { label: input.label } : {}),
      createdAt: now,
    };
    if (matchIndex >= 0) {
      return base.map((item, idx) => (idx === matchIndex ? entry : item));
    }
    return [...base, entry].slice(-MAX_SAVED_LIGHT_PRESETS);
  }
  const rgb =
    input.rgb ??
    (input.hue !== undefined && input.saturation !== undefined
      ? hsvToRgbTriplet(input.hue, input.saturation)
      : [255, 255, 255]);
  const hex = normalizeHexInput(input.hex ?? rgbToHex(rgb)) ?? rgbToHex(rgb);
  const hs = rgbTripletToHs(rgb);
  const hue = input.hue !== undefined ? ((Math.round(input.hue) % 360) + 360) % 360 : hs.hue;
  const saturation =
    input.saturation !== undefined
      ? Math.max(0, Math.min(100, Math.round(input.saturation)))
      : hs.saturation;
  const matchIndex = base.findIndex(
    (item) => item.kind === 'color' && item.hex?.toUpperCase() === hex.toUpperCase(),
  );
  const id = matchIndex >= 0 ? base[matchIndex]!.id : `preset-color-${hex.slice(1).toLowerCase()}`;
  const entry: SavedLightPreset = {
    id,
    kind: 'color',
    rgb,
    hue,
    saturation,
    hex,
    ...(input.label ? { label: input.label } : {}),
    createdAt: now,
  };
  if (matchIndex >= 0) {
    return base.map((item, idx) => (idx === matchIndex ? entry : item));
  }
  return [...base, entry].slice(-MAX_SAVED_LIGHT_PRESETS);
}

export function removeSavedLightPreset(
  existing: readonly SavedLightPreset[] | undefined,
  presetId: string,
): SavedLightPreset[] {
  return resolveLightPresets(existing).filter((item) => item.id !== presetId);
}

export function filterPresetsForCapabilities(
  presets: readonly SavedLightPreset[],
  capabilities: { readonly canColorTemp: boolean; readonly canColor: boolean },
): Array<{ readonly preset: SavedLightPreset; readonly supported: boolean }> {
  return presets.map((preset) => ({
    preset,
    supported: preset.kind === 'white' ? capabilities.canColorTemp : capabilities.canColor,
  }));
}
