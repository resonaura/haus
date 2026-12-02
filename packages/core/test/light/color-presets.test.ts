/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STARTER_LIGHT_PRESETS,
  fieldRatioToHs,
  filterPresetsForCapabilities,
  hexToRgb,
  hsToFieldRatio,
  kelvinToMireds,
  kelvinToPreviewRgb,
  miredsToKelvin,
  normalizeHexInput,
  quantizeKelvin,
  ratioToTemperatureKelvin,
  removeSavedLightPreset,
  resolveLightPresets,
  rgbToHex,
  temperatureKelvinToRatio,
  upsertSavedLightPreset,
  xyToRgbTriplet,
} from '../../src/optimistic/light/index.js';
import { sanitizePreferences } from '../../src/preferences/preferences.js';

describe('light color, temperature & presets', () => {
  it('converts HEX, RGB, HSV, xy and Kelvin cleanly', () => {
    expect(hexToRgb('#a58afa')).toEqual([165, 138, 250]);
    expect(hexToRgb('f0a')).toEqual([255, 0, 170]);
    expect(hexToRgb('invalid')).toBeNull();
    expect(normalizeHexInput(' #a58afa ')).toBe('#A58AFA');
    expect(rgbToHex([165, 138, 250])).toBe('#A58AFA');

    const { hue, saturation } = fieldRatioToHs(0.5, 0);
    expect(saturation).toBe(0);
    expect(hue).toBe(180);
    expect(hsToFieldRatio(270, 50)).toEqual({ ratioX: 0.75, ratioY: 0.5 });

    expect(kelvinToMireds(2000)).toBe(500);
    expect(miredsToKelvin(250)).toBe(4000);
    expect(kelvinToPreviewRgb(2400)[0]).toBeGreaterThan(kelvinToPreviewRgb(2400)[2]);
    expect(kelvinToPreviewRgb(6500)[2]).toBeGreaterThan(240);
    expect(kelvinToPreviewRgb(6600)[2]).toBe(255);
    expect(xyToRgbTriplet(0.3127, 0.329)).toBeTruthy();
  });

  it('clamps and quantizes Kelvin for step intervals and discrete values', () => {
    expect(quantizeKelvin(3120, { minKelvin: 2200, maxKelvin: 6500, step: 100 })).toBe(3100);
    expect(
      quantizeKelvin(3180, {
        minKelvin: 2200,
        maxKelvin: 6000,
        discreteValues: [2200, 2700, 3000, 4000, 6000],
      }),
    ).toBe(3000);
    const ratio = temperatureKelvinToRatio(4000, { minKelvin: 2000, maxKelvin: 6000 });
    expect(ratio).toBe(0.5);
    expect(ratioToTemperatureKelvin(ratio, { minKelvin: 2000, maxKelvin: 6000 })).toBe(4000);
  });

  it('persists, deduplicates, filters and removes saved light presets', () => {
    let presets = resolveLightPresets(undefined);
    expect(presets).toHaveLength(DEFAULT_STARTER_LIGHT_PRESETS.length);

    presets = upsertSavedLightPreset(presets, { kind: 'white', kelvin: 3010 }, 100);
    // Deduplicates near-matching white temperature preset instead of adding duplicate.
    expect(presets.filter((item) => item.kind === 'white' && item.kelvin === 3010)).toHaveLength(1);

    presets = upsertSavedLightPreset(
      presets,
      { kind: 'color', hex: '#FF5522', rgb: [255, 85, 34] },
      200,
    );
    expect(presets.some((item) => item.hex === '#FF5522')).toBe(true);

    const whiteOnlyFiltered = filterPresetsForCapabilities(presets, {
      canColorTemp: true,
      canColor: false,
    });
    expect(
      whiteOnlyFiltered
        .filter((item) => item.supported)
        .every((item) => item.preset.kind === 'white'),
    ).toBe(true);

    const sanitized = sanitizePreferences({ lightPresets: presets });
    expect(sanitized.lightPresets?.some((item) => item.hex === '#FF5522')).toBe(true);

    const cleared = removeSavedLightPreset([], 'missing');
    expect(cleared).toEqual([]);
    expect(sanitizePreferences({ lightPresets: [] }).lightPresets).toEqual([]);
  });
});
