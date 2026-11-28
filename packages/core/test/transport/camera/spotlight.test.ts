/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import {
  cameraSpotlightCommand,
  cameraSpotlightControl,
  parseCameraSpotlight,
} from '../../../src/transport/camera/spotlight.js';

const value = {
  id: 'native:light.porch',
  available: true,
  on: false,
  brightness: 42,
  capabilities: {
    brightness: true,
    color: true,
    colorTemperature: { minKelvin: 2700, maxKelvin: 6500 },
  },
};

it('renders a native spotlight as a real light without fabricating an HA entity', () => {
  const parsed = parseCameraSpotlight(value);
  expect(parsed).toBeDefined();
  if (!parsed) throw Error('Missing spotlight');
  expect(cameraSpotlightControl(parsed)).toMatchObject({
    id: value.id,
    kind: 'light',
    label: 'Spotlight',
    checked: false,
    brightness: 42,
    canTemperature: true,
  });
  expect(cameraSpotlightCommand(parsed, 'toggle')).toEqual({ on: true });
  expect(cameraSpotlightCommand(parsed, 'brightness', 75)).toEqual({ brightness: 75 });
  expect(cameraSpotlightCommand(parsed, 'color', [0, 0, 255])).toEqual({
    hue: 240,
    saturation: 100,
  });
});

it('denies malformed capabilities, unavailable commands and unsupported or unbounded values', () => {
  expect(parseCameraSpotlight({ ...value, available: 'yes' })).toBeUndefined();
  expect(
    parseCameraSpotlight({
      ...value,
      capabilities: {
        ...value.capabilities,
        colorTemperature: { minKelvin: 6500, maxKelvin: 2700 },
      },
    }),
  ).toBeUndefined();
  expect(parseCameraSpotlight({ ...value, id: '' })).toBeUndefined();
  const unsupported = { ...value, capabilities: { brightness: false, color: false } };
  expect(() => cameraSpotlightCommand(unsupported, 'brightness', 50)).toThrow('does not support');
  for (const input of [-1, 101, NaN, '50'])
    expect(() => cameraSpotlightCommand(value, 'brightness', input)).toThrow();
  expect(() => cameraSpotlightCommand(value, 'temperature', 1000)).toThrow();
  expect(() => cameraSpotlightCommand({ ...value, available: false }, 'toggle')).toThrow(
    'unavailable',
  );
  expect(cameraSpotlightControl({ ...value, available: false })).toMatchObject({
    disabled: true,
    canToggle: false,
  });
});
