/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { cameraControls } from '../../src/view/controls/camera.js';
import type { HassEntity } from '../../src/types.js';

const entity = (
  id: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: id,
  state,
  attributes,
  last_changed: '2026-11-28T00:00:00Z',
});

it('restores real number/select/light controls, units and compact device-relative labels', () => {
  const items = cameraControls('camera.porch', 'Camera', [
    entity('camera.porch', 'idle', { friendly_name: 'Porch Camera' }),
    entity('number.volume', '50', {
      friendly_name: 'Porch Camera System Volume',
      min: 0,
      max: 100,
      step: 5,
      unit_of_measurement: '%',
    }),
    entity('select.tone', 'Chime', { options: ['Chime', 'Siren', 123] }),
    entity('light.spotlight', 'on', { supported_color_modes: ['brightness'], brightness: 128 }),
    entity('light.onoff', 'on', { supported_color_modes: ['onoff'], brightness: 255 }),
    entity('number.volume', '50'),
  ]);
  expect(items).toHaveLength(4);
  expect(items[0]).toMatchObject({
    kind: 'number',
    label: 'System Volume',
    value: 50,
    min: 0,
    max: 100,
    step: 5,
    unit: '%',
    disabled: false,
  });
  expect(items[1]).toMatchObject({ kind: 'select', options: ['Chime', 'Siren'], disabled: false });
  expect(items[2]).toMatchObject({ kind: 'light', brightness: 50, canToggle: true });
  expect(items[3]).toMatchObject({ kind: 'light', brightness: undefined, canColor: false });
});

it('retains advertised controls while unavailable and never presents an unknown number as a known zero', () => {
  const items = cameraControls('', '', [
    entity('number.volume', 'unknown', { min: 0, max: 100 }),
    entity('number.invalid', '15', { min: 10, max: 5 }),
    entity('light.offline', 'unavailable', {
      supported_color_modes: ['brightness', 'color_temp'],
      min_color_temp_kelvin: 2700,
      max_color_temp_kelvin: 6500,
    }),
    entity('switch.readonly', 'on', { read_only: true }),
  ]);
  expect(items[0]).toMatchObject({ kind: 'number', value: undefined, disabled: true });
  expect(items[1]).toMatchObject({ kind: 'number', disabled: true });
  expect(items[2]).toMatchObject({
    kind: 'light',
    disabled: true,
    brightness: 0,
    canTemperature: true,
  });
  expect(items[3]).toMatchObject({ kind: 'switch', disabled: true });
});

it('excludes operating controls and respects the client action capability port', () => {
  const items = cameraControls(
    '',
    '',
    [
      entity('switch.indicator', 'on'),
      entity('switch.detect', 'off'),
      entity('input_number.sensitivity', '0.5', { min: 0, max: 1, step: 0.1 }),
    ],
    new Set(['switch.indicator']),
    (_id, intent) => intent === 'value',
  );
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({ kind: 'switch', disabled: true });
  expect(items[1]).toMatchObject({ kind: 'number', disabled: false, value: 0.5, step: 0.1 });
});
