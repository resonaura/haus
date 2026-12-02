/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  bindingAction,
  findIrDevices,
  irTransmitAction,
  readIrReception,
  RemoteDispatcher,
} from '../src/remote/index.js';
import type { Snapshot } from '../src/types.js';

const entity = (entity_id: string, state: string) => ({
  entity_id,
  state,
  attributes: {},
  last_changed: '2026-11-29T00:00:00Z',
});

function snapshot(overrides: Partial<Pick<Snapshot, 'devices' | 'entities' | 'states'>> = {}) {
  return {
    devices: [
      { id: 'd1', name: 'foxyir', manufacturer: 'haus', model: 'foxyir' },
      { id: 'd2', name: 'Other ESPHome', manufacturer: 'espressif', model: 'esp32dev' },
    ],
    entities: [
      { entity_id: 'sensor.foxyir_ir_received', device_id: 'd1', platform: 'esphome' },
      { entity_id: 'text.foxyir_ir_transmit', device_id: 'd1', platform: 'esphome' },
      { entity_id: 'sensor.other_ir_received', device_id: 'd2', platform: 'esphome' },
    ],
    states: [
      entity('sensor.foxyir_ir_received', '{"seq":3,"code":"nec:0x4:0x8"}'),
      entity('text.foxyir_ir_transmit', ''),
    ],
    ...overrides,
  };
}

describe('IR device detection', () => {
  it('recognises only the Haus foxyir project and exposes its capabilities', () => {
    expect(findIrDevices(snapshot())).toEqual([
      {
        deviceId: 'd1',
        name: 'foxyir',
        receiverEntityId: 'sensor.foxyir_ir_received',
        transmitterEntityId: 'text.foxyir_ir_transmit',
        online: true,
      },
    ]);
  });

  it('works for a receive-only build and reports offline when unavailable', () => {
    const only = snapshot({
      entities: [{ entity_id: 'sensor.foxyir_ir_received', device_id: 'd1' }],
      states: [entity('sensor.foxyir_ir_received', 'unavailable')],
    });
    const [device] = findIrDevices(only);
    expect(device).toMatchObject({ online: false });
    expect(device?.transmitterEntityId).toBeUndefined();
    expect(irTransmitAction(device!, 'nec:0x4:0x8')).toBeNull();
  });

  it('ignores devices without a receiver or with disabled entities', () => {
    expect(findIrDevices(snapshot({ entities: [] }))).toEqual([]);
    expect(
      findIrDevices(
        snapshot({
          entities: [
            { entity_id: 'sensor.foxyir_ir_received', device_id: 'd1', disabled_by: 'user' },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('reads receptions and builds actions', () => {
    const snap = snapshot();
    const [device] = findIrDevices(snap);
    expect(readIrReception(snap.states, device!)).toEqual({ seq: 3, code: 'nec:0x4:0x8' });
    expect(readIrReception([entity('sensor.foxyir_ir_received', 'oops')], device!)).toBeNull();
    expect(irTransmitAction(device!, 'nec:0x4:0x8')).toEqual({
      domain: 'text',
      service: 'set_value',
      target: { entity_id: 'text.foxyir_ir_transmit' },
      service_data: { value: 'nec:0x4:0x8' },
    });
    expect(bindingAction({ kind: 'scene', entityId: 'scene.movie' })).toMatchObject({
      domain: 'scene',
      service: 'turn_on',
    });
    expect(bindingAction({ kind: 'automation', entityId: 'automation.a' })).toMatchObject({
      domain: 'automation',
      service: 'trigger',
    });
  });

  it('recognises Hub-projected foxyir entities via haus_ha_entity_id and unique_id even before first reception', () => {
    const projected = snapshot({
      entities: [
        {
          entity_id: 'sensor.foxyir',
          device_id: 'd1',
          platform: 'esphome',
          original_name: 'foxyir',
          unique_id: 'sensor.foxyir_ir_received:value',
        },
        {
          entity_id: 'text.foxyir',
          device_id: 'd1',
          platform: 'esphome',
          original_name: 'foxyir IR Transmit',
          unique_id: 'text.foxyir_ir_transmit:text',
        },
      ],
      states: [
        {
          entity_id: 'sensor.foxyir',
          state: 'unknown',
          attributes: { haus_ha_entity_id: 'sensor.foxyir_ir_received' },
          last_changed: '2026-11-29T00:00:00Z',
        },
        {
          entity_id: 'text.foxyir',
          state: '',
          attributes: { haus_ha_entity_id: 'text.foxyir_ir_transmit' },
          last_changed: '2026-11-29T00:00:00Z',
        },
      ],
    });
    expect(findIrDevices(projected)).toEqual([
      {
        deviceId: 'd1',
        name: 'foxyir',
        receiverEntityId: 'sensor.foxyir',
        transmitterEntityId: 'text.foxyir',
        online: true,
      },
    ]);
  });
});

describe('RemoteDispatcher', () => {
  const remote = {
    id: 'tv',
    name: 'TV',
    columns: 1,
    rows: 2,
    listen: true,
    items: [
      {
        type: 'button' as const,
        id: 'a',
        col: 0,
        row: 0,
        colSpan: 1,
        rowSpan: 1,
        key: {
          tone: 'default' as const,
          signals: ['nec:0x4:0x8'],
          binding: { kind: 'scene' as const, entityId: 'scene.movie' },
        },
      },
      {
        type: 'button' as const,
        id: 'b',
        col: 0,
        row: 1,
        colSpan: 1,
        rowSpan: 1,
        key: {
          tone: 'default' as const,
          signals: ['nec:0x4:0x8'],
          binding: { kind: 'scene' as const, entityId: 'scene.movie' },
        },
      },
    ],
  };
  const press = (seq: number, code = 'nec:0x4:0x8') =>
    snapshot({
      states: [entity('sensor.foxyir_ir_received', JSON.stringify({ seq, code }))],
    });

  it('baselines the first snapshot, then fires once per reception, deduplicating bindings', () => {
    let clock = 0;
    const dispatcher = new RemoteDispatcher(() => clock);
    const remotes = { tv: remote };
    expect(dispatcher.observe(press(1), remotes)).toEqual([]);
    expect(dispatcher.observe(press(1), remotes)).toEqual([]);
    clock += 1_000;
    const fired = dispatcher.observe(press(2), remotes);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ domain: 'scene', service: 'turn_on' });
    expect(dispatcher.observe(press(2), remotes)).toEqual([]);
    clock += 1_000;
    expect(dispatcher.observe(press(3), remotes)).toHaveLength(1);
  });

  it('ignores unknown codes, remotes that do not listen and other receivers', () => {
    const dispatcher = new RemoteDispatcher();
    dispatcher.observe(press(1), { tv: remote });
    expect(dispatcher.observe(press(2, 'nec:0x9:0x9'), { tv: remote })).toEqual([]);
    expect(dispatcher.observe(press(3), { tv: { ...remote, listen: false } })).toEqual([]);
    expect(dispatcher.observe(press(4), { tv: { ...remote, deviceId: 'other' } })).toEqual([]);
  });

  it('treats frames of one held press as a single press, even when the hold code differs', () => {
    let clock = 1_000;
    const dispatcher = new RemoteDispatcher(() => clock);
    const held = {
      tv: {
        ...remote,
        items: [
          {
            ...remote.items[0]!,
            key: {
              tone: 'default' as const,
              signals: ['nec:0x4:0x8', 'nec:0x4:0xFF'],
              binding: { kind: 'scene' as const, entityId: 'scene.movie' },
            },
          },
        ],
      },
    };
    dispatcher.observe(press(1, 'nec:0x4:0x9'), held);
    clock += 1_000;
    expect(dispatcher.observe(press(2, 'nec:0x4:0x8'), held)).toHaveLength(1);
    for (const [seq, code] of [
      [3, 'nec:0x4:0xFF'],
      [4, 'nec:0x4:0xFF'],
      [5, 'nec:0x4:0xFF'],
    ] as const) {
      clock += 110;
      expect(dispatcher.observe(press(seq, code), held)).toEqual([]);
    }
    clock += 800;
    expect(dispatcher.observe(press(6, 'nec:0x4:0x8'), held)).toHaveLength(1);
  });

  it('runs every listening remote that shares a code, each at most once per press', () => {
    const dispatcher = new RemoteDispatcher(() => 5_000);
    const other = {
      ...remote,
      id: 'bar',
      items: remote.items.slice(0, 1).map((item) => ({
        ...item,
        key: { ...item.key, binding: { kind: 'automation' as const, entityId: 'automation.bar' } },
      })),
    };
    const remotes = { tv: remote, bar: other };
    dispatcher.observe(press(1, 'nec:0x4:0x9'), remotes);
    const fired = dispatcher.observe(press(2), remotes).map((action) => action.target.entity_id);
    expect(fired.sort()).toEqual(['automation.bar', 'scene.movie']);
  });

  it('does not replay after reset or when the sensor goes unavailable', () => {
    const dispatcher = new RemoteDispatcher();
    dispatcher.observe(press(1), { tv: remote });
    expect(
      dispatcher.observe(
        snapshot({ states: [entity('sensor.foxyir_ir_received', 'unavailable')] }),
        { tv: remote },
      ),
    ).toEqual([]);
    expect(dispatcher.observe(press(1), { tv: remote })).toEqual([]);
    dispatcher.reset();
    expect(dispatcher.observe(press(2), { tv: remote })).toEqual([]);
  });
});
