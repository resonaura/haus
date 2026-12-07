/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { findIrDevices, irTransmitAction, readIrReception } from '@haus/ha/remote';
import { readHaSnapshot } from '@haus/ha/snapshot';
import { translateService } from '../../../src/hub/commands.js';
import { buildView } from '../../../src/hub/entities.js';
import { parseDevices, parseStates } from '../../../src/hub/types.js';

describe('Hub projected foxyir IR devices', () => {
  const devices = parseDevices({
    devices: [
      {
        id: 'ha_foxyir_1',
        name: 'foxyir',
        manufacturer: 'haus',
        model: 'foxyir',
        category: 'generic',
        roomId: 'living_room',
        availability: 'online',
        endpoints: [
          {
            id: 'sensor.foxyir_ir_received',
            name: 'IR Received',
            capabilities: [
              {
                id: 'value',
                kind: 'string',
                operations: [],
                entityCategory: 'diagnostic',
              },
            ],
          },
          {
            id: 'text.foxyir_ir_transmit',
            name: 'IR Transmit',
            capabilities: [
              {
                id: 'text',
                kind: 'string',
                operations: ['set_value', 'set'],
                entityCategory: 'config',
              },
            ],
          },
        ],
      },
    ],
  });

  const states = parseStates({
    states: {
      'sensor.foxyir_ir_received': { value: '{"seq":5,"code":"nec:0x4:0x8"}' },
      'text.foxyir_ir_transmit': { value: '' },
    },
  });

  it('detects receiver + transmitter from Hub compat view and translates text.set_value', async () => {
    const view = buildView(devices, states);
    const snapshot = await readHaSnapshot({
      async request<T>(msg: { type: string }): Promise<T> {
        switch (msg.type) {
          case 'get_states':
            return view.states as T;
          case 'config/device_registry/list':
            return view.devices as T;
          case 'config/entity_registry/list':
            return view.entities as T;
          case 'config/area_registry/list':
            return view.areas as T;
          case 'get_config':
            return { location_name: 'Home' } as T;
          case 'auth/current_user':
            return { name: 'Tester', is_admin: true } as T;
          default:
            return {} as T;
        }
      },
    });
    const found = findIrDevices(snapshot);
    expect(found).toHaveLength(1);
    const ir = found[0]!;
    expect(ir.deviceId).toBe('ha_foxyir_1');
    expect(ir.online).toBe(true);
    expect(ir.transmitterEntityId).toMatch(/^text\./);
    expect(readIrReception(view.states, ir)).toEqual({ seq: 5, code: 'nec:0x4:0x8' });

    const action = irTransmitAction(ir, 'nec:0x4:0x8');
    expect(action).not.toBeNull();
    expect(
      translateService(
        view.bindings,
        {
          service: action!.service,
          target: action!.target,
          service_data: action!.service_data,
        },
        () => false,
      ),
    ).toEqual([
      {
        deviceId: 'ha_foxyir_1',
        endpointId: 'text.foxyir_ir_transmit',
        capability: 'text',
        command: 'set',
        parameters: { value: 'nec:0x4:0x8' },
      },
    ]);
  });
});
