/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { normalizeHaEntity } from '../../src/device/normalization.js';
import { resolveLightCapabilities } from '../../src/optimistic/light/capabilities.js';

describe('resolveLightCapabilities capability matrix', () => {
  const fullServices = { light: { turn_on: {}, turn_off: {} } };

  it('handles power-only light', () => {
    const caps = resolveLightCapabilities(
      { entity_id: 'light.relay', state: 'on', attributes: { supported_color_modes: ['onoff'] } },
      { services: fullServices },
    );
    expect(caps.canToggle).toBe(true);
    expect(caps.canDim).toBe(false);
    expect(caps.canColorTemp).toBe(false);
    expect(caps.canColor).toBe(false);
    expect(caps.canAdaptiveLighting).toBe(false);
  });

  it('handles brightness-only light', () => {
    const caps = resolveLightCapabilities(
      {
        entity_id: 'light.dimmer',
        state: 'on',
        attributes: { supported_color_modes: ['brightness'], brightness: 128 },
      },
      { services: fullServices },
    );
    expect(caps.canDim).toBe(true);
    expect(caps.brightnessPct).toBe(50);
    expect(caps.canColorTemp).toBe(false);
    expect(caps.canColor).toBe(false);
  });

  it('handles white-temp without dimming and discrete Kelvin values', () => {
    const caps = resolveLightCapabilities(
      {
        entity_id: 'light.white_steps',
        state: 'on',
        attributes: {
          supported_color_modes: ['color_temp'],
          supports_brightness: false,
          color_temp_kelvin: 3200,
          color_temp_values: [2700, 3000, 4000, 5000],
        },
      },
      { services: fullServices },
    );
    expect(caps.canDim).toBe(false);
    expect(caps.canColorTemp).toBe(true);
    expect(caps.discreteKelvinValues).toEqual([2700, 3000, 4000, 5000]);
    expect(caps.kelvin).toBe(3000);
  });

  it('handles full dual White + Color light and native vs Haus Adaptive Lighting', () => {
    const baseEntity = {
      entity_id: 'light.side_lamp',
      state: 'on',
      attributes: {
        supported_color_modes: ['color_temp', 'hs'],
        color_mode: 'hs',
        brightness: 166,
        hs_color: [255, 45],
        rgb_color: [165, 138, 250],
        min_color_temp_kelvin: 2200,
        max_color_temp_kelvin: 6500,
      },
    };
    const hausOwned = resolveLightCapabilities(baseEntity, {
      services: fullServices,
      adaptiveConfig: { enabled: true, managedBy: 'haus' },
    });
    expect(hausOwned.supportsWhiteAndColor).toBe(true);
    expect(hausOwned.activeMode).toBe('color');
    expect(hausOwned.hex).toBe('#A58AFA');
    expect(hausOwned.adaptive).toMatchObject({
      supported: true,
      enabled: true,
      managedBy: 'haus',
    });

    const nativeOwned = resolveLightCapabilities(baseEntity, {
      services: fullServices,
      allEntities: [
        {
          entity_id: 'switch.adaptive_lighting_bedroom',
          state: 'on',
          attributes: { configuration: { lights: ['light.side_lamp'] } },
        },
      ],
    });
    expect(nativeOwned.adaptive).toMatchObject({
      supported: true,
      enabled: true,
      managedBy: 'native',
      nativeEntityId: 'switch.adaptive_lighting_bedroom',
    });
  });

  it('handles unavailable, unknown, and read-only states cleanly', () => {
    const unavailable = resolveLightCapabilities({
      entity_id: 'light.offline',
      state: 'unavailable',
      attributes: { supported_color_modes: ['color_temp', 'rgb'] },
    });
    expect(unavailable.availability).toBe('unavailable');
    expect(unavailable.commandReady).toBe(false);
    expect(unavailable.canAdaptiveLighting).toBe(false);

    const readOnly = resolveLightCapabilities(
      { entity_id: 'light.ro', state: 'on', attributes: { read_only: true } },
      { readOnly: true },
    );
    expect(readOnly.readOnly).toBe(true);
    expect(readOnly.commandReady).toBe(false);
  });

  it('preserves color_hsv capability when HA bulb is currently in color_temp mode', () => {
    const { endpoint } = normalizeHaEntity({
      entity_id: 'light.bedroom_rgb',
      state: 'on',
      attributes: {
        friendly_name: 'Bedroom RGB',
        supported_color_modes: ['color_temp', 'hs'],
        color_mode: 'color_temp',
        brightness: 204,
        color_temp_kelvin: 3200,
        min_color_temp_kelvin: 2000,
        max_color_temp_kelvin: 6500,
      },
    });

    const colorCap = endpoint.capabilities.find((cap) => cap.id === 'color_hsv');
    expect(colorCap).toBeDefined();
    expect(colorCap?.supportedColorModes).toEqual(['color_temp', 'hs']);
  });
});
