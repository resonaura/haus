/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { buildView } from '../../../src/hub/entities.js';
import { parseDevices, parseStates } from '../../../src/hub/types.js';

describe('Hub projected color_hsv lights', () => {
  it('projects supported_color_modes and hs_color for color_hsv lights alongside color_temp', () => {
    const devices = parseDevices({
      devices: [
        {
          id: 'rgb_lamp',
          name: 'RGB Lamp',
          category: 'lighting',
          roomId: 'bedroom',
          availability: 'online',
          connectivity: { protocol: 'homekit' },
          endpoints: [
            {
              id: 'ep_rgb_lamp',
              name: 'RGB Lamp',
              capabilities: [
                { id: 'on_off', kind: 'binary', operations: ['get', 'set'] },
                { id: 'brightness', kind: 'numeric', operations: ['get', 'set'] },
                {
                  id: 'color_temp',
                  kind: 'numeric',
                  operations: ['get', 'set'],
                  min: 2000,
                  max: 6500,
                },
                { id: 'color_hsv', kind: 'json', operations: ['get', 'set'] },
              ],
            },
          ],
        },
      ],
    });

    const states = parseStates({
      states: {
        ep_rgb_lamp: {
          state: 'on',
          on_off: true,
          brightness: 180,
          color_temp_kelvin: 3200,
          color_hsv: { h: 255, s: 45 },
        },
      },
    });

    const entity = buildView(devices, states, 'now').states.find(
      (entry) => entry.entity_id === 'light.rgb_lamp',
    );
    expect(entity?.attributes.supported_color_modes).toEqual(['hs', 'color_temp']);
    expect(entity?.attributes.hs_color).toEqual([255, 45]);
    expect(entity?.attributes.color_mode).toBe('hs');
  });

  it('respects explicit color_mode color_temp while still exposing hs in supported_color_modes', () => {
    const devices = parseDevices({
      devices: [
        {
          id: 'rgbw_lamp',
          name: 'RGBW Lamp',
          category: 'lighting',
          roomId: 'office',
          availability: 'online',
          connectivity: { protocol: 'mqtt' },
          endpoints: [
            {
              id: 'ep_rgbw_lamp',
              name: 'RGBW Lamp',
              capabilities: [
                {
                  id: 'on_off',
                  kind: 'binary',
                  operations: ['get', 'set'],
                  supportedColorModes: ['color_temp', 'hs'],
                },
                { id: 'brightness', kind: 'numeric', operations: ['get', 'set'] },
                { id: 'color_temp', kind: 'numeric', operations: ['get', 'set'] },
                { id: 'color_hsv', kind: 'json', operations: ['get', 'set'] },
              ],
            },
          ],
        },
      ],
    });

    const states = parseStates({
      states: {
        ep_rgbw_lamp: {
          state: 'on',
          on_off: true,
          brightness: 200,
          color_mode: 'color_temp',
          color_temp_kelvin: 4000,
          color_hsv: { h: 120, s: 80 },
        },
      },
    });

    const entity = buildView(devices, states, 'now').states.find(
      (entry) => entry.entity_id === 'light.rgbw_lamp',
    );
    expect(entity?.attributes.supported_color_modes).toEqual(['color_temp', 'hs']);
    expect(entity?.attributes.color_mode).toBe('color_temp');
    expect(entity?.attributes.color_temp_kelvin).toBe(4000);
  });
});
