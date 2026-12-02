/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_STARTER_LIGHT_PRESETS, resolveLightCapabilities } from '@haus/core/optimistic';
import { LightModalPanel } from '../../src/components/devices/modal/light-modal.js';
import { HausUiProvider } from '../../src/primitives/index.js';

function renderPanel(ui: ReturnType<typeof createElement>, viewportWidth = 960): string {
  return renderToStaticMarkup(
    createElement(HausUiProvider, { mode: 'dark', viewportWidth, viewportHeight: 800 }, ui),
  );
}

describe('Unified Light Control Capability Matrix & Progressive Disclosure', () => {
  const baseHandlers = {
    onToggle: () => undefined,
    onBrightness: () => undefined,
    onColorRgb: () => undefined,
    onColorHsv: () => undefined,
    onTemperature: () => undefined,
    onToggleAdaptiveLighting: () => undefined,
    onSavePreset: () => undefined,
  };

  it('power-only light omits brightness slider, temperature, color, and adaptive lighting', () => {
    const html = renderPanel(
      createElement(LightModalPanel, {
        idPrefix: 'pwr-only',
        deviceName: 'Closet Switch',
        active: true,
        brightnessPct: 100,
        rgb: [255, 210, 140],
        hue: 35,
        saturation: 45,
        canToggle: true,
        canBrightness: false,
        canColor: false,
        canTemperature: false,
        disabled: false,
        ...baseHandlers,
      }),
    );
    expect(html).toContain('pwr-only-brightness-power');
    expect(html).not.toContain('pwr-only-mode');
    expect(html).not.toContain('pwr-only-temperature');
    expect(html).not.toContain('pwr-only-color-field');
    expect(html).not.toContain('Adaptive Lighting');
  });

  it('brightness-only light renders vertical dimmer + power without fake White/Color tabs', () => {
    const html = renderPanel(
      createElement(LightModalPanel, {
        idPrefix: 'dim-only',
        deviceName: 'Hallway Dimmer',
        active: true,
        brightnessPct: 44,
        rgb: [255, 210, 140],
        hue: 35,
        saturation: 45,
        canToggle: true,
        canBrightness: true,
        canColor: false,
        canTemperature: false,
        disabled: false,
        ...baseHandlers,
      }),
    );
    expect(html).toContain('44%');
    expect(html).toContain('dim-only-brightness-power');
    expect(html).not.toContain('dim-only-mode');
    expect(html).not.toContain('dim-only-temperature');
    expect(html).not.toContain('dim-only-color-field');
  });

  it('white-only light renders temperature, saved colors, and global Adaptive Lighting switch without Color tab', () => {
    const html = renderPanel(
      createElement(LightModalPanel, {
        idPrefix: 'white-only',
        deviceName: 'Pendant',
        active: true,
        brightnessPct: 60,
        rgb: [255, 224, 178],
        hue: 35,
        saturation: 30,
        kelvin: 3200,
        minKelvin: 2200,
        maxKelvin: 6500,
        canToggle: true,
        canBrightness: true,
        canColor: false,
        canTemperature: true,
        disabled: false,
        savedPresets: DEFAULT_STARTER_LIGHT_PRESETS,
        ...baseHandlers,
      }),
    );
    expect(html).toContain('60%');
    expect(html).toContain('3200 K');
    expect(html).toContain('Adaptive Lighting');
    expect(html).toContain('white-only-adaptive');
    expect(html).toContain('white-only-preset-add');
    expect(html).not.toContain('white-only-mode');
    expect(html).not.toContain('white-only-color-field');
  });

  it('color-only light omits temperature & adaptive lighting and exposes 2D field + #HEX', () => {
    const html = renderPanel(
      createElement(LightModalPanel, {
        idPrefix: 'rgb-only',
        deviceName: 'Accent Strip',
        active: true,
        brightnessPct: 75,
        rgb: [165, 138, 250],
        hue: 255,
        saturation: 45,
        canToggle: true,
        canBrightness: true,
        canColor: true,
        canTemperature: false,
        disabled: false,
        savedPresets: DEFAULT_STARTER_LIGHT_PRESETS,
        ...baseHandlers,
      }),
    );
    expect(html).toContain('rgb-only-color-field');
    expect(html).toContain('rgb-only-hex');
    expect(html).toContain('#A58AFA');
    expect(html).not.toContain('rgb-only-mode');
    expect(html).not.toContain('rgb-only-temperature');
    expect(html).not.toContain('Adaptive Lighting');
  });

  it('dual White+Color light displays White | Color switcher, and unavailable/read-only banners render honestly', () => {
    const entity = {
      entity_id: 'light.side_lamp',
      state: 'unavailable',
      attributes: {
        supported_color_modes: ['color_temp', 'hs'],
        color_mode: 'color_temp',
        brightness: 97,
        color_temp_kelvin: 3000,
        min_color_temp_kelvin: 2200,
        max_color_temp_kelvin: 6500,
      },
    };
    const caps = resolveLightCapabilities(entity);
    const html = renderPanel(
      createElement(LightModalPanel, {
        idPrefix: 'dual-offline',
        deviceName: 'Side Lamp',
        entity,
        capabilities: caps,
        active: false,
        brightnessPct: 0,
        rgb: caps.rgb,
        hue: caps.hue,
        saturation: caps.saturation,
        kelvin: caps.kelvin ?? 3000,
        canToggle: true,
        canBrightness: true,
        canColor: true,
        canTemperature: true,
        disabled: false,
        ...baseHandlers,
      }),
    );
    expect(html).toContain('Device is unreachable');
    expect(html).toContain('dual-offline-mode');
  });

  it('mobile presentation renders Quick Control compact sheet and Expanded inline White/Color editor with Done ^', () => {
    const entity = {
      entity_id: 'light.side_lamp',
      state: 'on',
      attributes: {
        supported_color_modes: ['color_temp', 'hs'],
        color_mode: 'color_temp',
        brightness: 97,
        color_temp_kelvin: 3000,
      },
    };
    const compactHtml = renderPanel(
      createElement(LightModalPanel, {
        idPrefix: 'mob-quick',
        deviceName: 'Side Lamp',
        entity,
        active: true,
        brightnessPct: 38,
        rgb: [255, 224, 178],
        hue: 35,
        saturation: 30,
        kelvin: 3000,
        canToggle: true,
        canBrightness: true,
        canColor: true,
        canTemperature: true,
        disabled: false,
        presentation: 'compact-sheet',
        onOpenDetails: () => undefined,
        ...baseHandlers,
      }),
      390,
    );
    expect(compactHtml).toContain('38%');
    expect(compactHtml).toContain('mob-quick-expand-appearance');
    expect(compactHtml).toContain('Warm white · 3000 K');
    expect(compactHtml).toContain('Device details');
    expect(compactHtml).not.toContain('mob-quick-mode');

    const expandedHtml = renderPanel(
      createElement(LightModalPanel, {
        idPrefix: 'mob-exp',
        deviceName: 'Side Lamp',
        entity,
        active: true,
        brightnessPct: 38,
        rgb: [255, 224, 178],
        hue: 35,
        saturation: 30,
        kelvin: 3000,
        canToggle: true,
        canBrightness: true,
        canColor: true,
        canTemperature: true,
        disabled: false,
        presentation: 'expanded-sheet',
        ...baseHandlers,
      }),
      390,
    );
    expect(expandedHtml).toContain('mob-exp-mode');
    expect(expandedHtml).toContain('mob-exp-temperature');
    expect(expandedHtml).toContain('mob-exp-collapse-appearance');
    expect(expandedHtml).toContain('Done');
  });
});
