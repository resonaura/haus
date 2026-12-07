/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { buildView } from '../../../src/hub/entities.js';
import { parseDevices, parseStates } from '../../../src/hub/types.js';

it('projects the registered camera spotlight with an explicit role and device-relative name', () => {
  const devices = parseDevices({
    devices: [
      {
        id: 'mqtt_g5',
        name: 'Outdoor Camera',
        category: 'cameras',
        availability: 'online',
        connectivity: { protocol: 'mqtt' },
        endpoints: [
          {
            id: 'ep_mqtt_g5_camera',
            name: '',
            mediaId: 'camera.outdoor',
            capabilities: [{ id: 'video', kind: 'complex', operations: ['get'] }],
          },
          {
            id: 'ep_mqtt_g5_spotlight',
            name: '',
            capabilities: [
              { id: 'on_off', kind: 'binary', operations: ['get', 'set'] },
              { id: 'brightness', kind: 'numeric', operations: ['get', 'set'] },
            ],
          },
        ],
      },
    ],
  });
  const view = buildView(
    devices,
    parseStates({ states: { ep_mqtt_g5_spotlight: { on_off: true, brightness: 128 } } }),
  );
  const lights = view.states.filter((state) => state.entity_id.startsWith('light.'));
  expect(lights).toHaveLength(1);
  expect(lights[0]?.attributes).toMatchObject({
    haus_camera_role: 'spotlight',
    friendly_name: 'Outdoor Camera Spotlight',
  });
  expect(view.bindings.get(lights[0]?.entity_id ?? '')?.endpointId).toBe('ep_mqtt_g5_spotlight');
});
