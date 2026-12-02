/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { normalizeHome } from '../../src/view/normalize.js';
import { cameraControls } from '../../src/view/controls/camera.js';
import { relatedCameraAccessories } from '../../src/view/device-relationships.js';
import { buildAction } from '../../src/view/controls/action.js';
import type { Snapshot } from '../../src/types.js';

function fixture(): Snapshot {
  return {
    areas: [{ area_id: 'porch', name: 'Porch' }],
    devices: [
      {
        id: 'g5',
        name: 'Outdoor Camera',
        manufacturer: 'Aqara',
        model: 'G5 Pro',
        area_id: 'porch',
      },
    ],
    entities: ['camera.outdoor', 'light.outdoor_spotlight', 'switch.outdoor_indicator'].map(
      (entity_id) => ({ entity_id, device_id: 'g5', platform: 'mqtt' }),
    ),
    states: [
      {
        entity_id: 'camera.outdoor',
        state: 'idle',
        attributes: { friendly_name: 'Outdoor Camera' },
        last_changed: 'now',
      },
      {
        entity_id: 'light.outdoor_spotlight',
        state: 'on',
        attributes: {
          friendly_name: 'Outdoor Camera Spotlight',
          haus_camera_role: 'spotlight',
          brightness: 128,
          supported_color_modes: ['brightness'],
        },
        last_changed: 'now',
      },
      {
        entity_id: 'switch.outdoor_indicator',
        state: 'on',
        attributes: { friendly_name: 'Indicator' },
        last_changed: 'now',
      },
    ],
    services: { light: { turn_on: {}, turn_off: {}, toggle: {} } },
    config: { location_name: 'Fixture' },
  };
}
const native = {
  id: 'native:g5-spotlight',
  available: true,
  on: false,
  brightness: 100,
  capabilities: { brightness: true, color: false },
};

it('presents the physical spotlight as a normal light and as the same related camera control', () => {
  const snapshot = fixture(),
    model = normalizeHome(snapshot);
  const camera = model.accessories.find((item) => item.primaryEntityId === 'camera.outdoor');
  const light = model.accessories.find(
    (item) => item.primaryEntityId === 'light.outdoor_spotlight',
  );
  expect(camera).toBeDefined();
  expect(light).toMatchObject({
    category: 'lights',
    deviceId: 'g5',
    name: 'Outdoor Camera Spotlight',
    areaId: 'porch',
    availability: 'available',
  });
  expect(light?.capabilities).toContain('brightness');
  const related = relatedCameraAccessories(model.accessories, 'camera.outdoor');
  expect(related).toContain(camera);
  expect(related).toContain(light);
  const entities = related.flatMap((item) => [item.state, ...item.secondaryEntities]);
  const controls = cameraControls(
    'camera.outdoor',
    'Outdoor Camera',
    entities,
    new Set(),
    undefined,
    native,
  );
  expect(controls.filter((item) => item.role === 'spotlight')).toEqual([
    expect.objectContaining({
      id: 'light.outdoor_spotlight',
      label: 'Spotlight',
      brightness: 50,
      checked: true,
    }),
  ]);
  expect(controls.some((item) => item.id === native.id)).toBe(false);
  if (!light) throw new Error('The spotlight disappeared');
  expect(buildAction(light.state, 'toggle')).toMatchObject({
    target: { entity_id: 'light.outdoor_spotlight' },
    domain: 'light',
  });
  expect(buildAction(light.state, 'brightness', 35)).toMatchObject({
    target: { entity_id: 'light.outdoor_spotlight' },
    domain: 'light',
  });
});

it('keeps camera controls attached without promoting indicator switches to normal device cards', () => {
  const model = normalizeHome(fixture());
  expect(model.accessories).toHaveLength(2);
  expect(
    model.accessories
      .find((item) => item.primaryEntityId === 'camera.outdoor')
      ?.secondaryEntities.map((item) => item.entity_id),
  ).toContain('switch.outdoor_indicator');
});

it('retains a single native spotlight when no registered light endpoint exists', () => {
  const controls = cameraControls(
    'camera.outdoor',
    'Outdoor Camera',
    [],
    new Set(),
    undefined,
    native,
  );
  expect(controls).toEqual([
    expect.objectContaining({
      id: native.id,
      kind: 'light',
      role: 'spotlight',
      label: 'Spotlight',
    }),
  ]);
});
