/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { defaults } from '@haus/core/preferences';
import { WRIST_LIMITS, WRIST_SCHEMA, type WristOrder } from '@haus/core/wrist';
import { describe, expect, it } from 'vitest';
import type { HassEntity, Snapshot } from '../../src/types.js';
import { createDemoSnapshot } from '../../src/view/demo/snapshot.js';
import { wristCommand, wristGlance, type WristHome } from '../../src/view/home/wrist.js';

const at = '2026-12-01T00:00:00Z';
const entity = (
  entity_id: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({ entity_id, state, attributes, last_changed: at, last_updated: at });

function home(states: readonly HassEntity[], more: Partial<WristHome> = {}): WristHome {
  const snapshot: Snapshot = {
    ...createDemoSnapshot(),
    states: [...states],
    entities: [],
    devices: [],
  };
  return {
    snapshot,
    preferences: { ...defaults, favorites: states.map(({ entity_id }) => entity_id) },
    home: 'k3x9',
    name: 'Home',
    control: true,
    live: true,
    ...more,
  };
}

const order = (tile: string, act: string, more: Partial<WristOrder> = {}): WristOrder => ({
  schema: WRIST_SCHEMA,
  id: 'a1',
  home: 'k3x9',
  tile,
  act,
  waits: 5_000,
  ...more,
});

const only = (state: HassEntity) => wristGlance(home([state])).tiles[0];

describe('the picture of a home for a watch', () => {
  it('gives a lamp a tap and a dial, made of what the lamp can do', () => {
    const lamp = entity('light.desk', 'on', {
      friendly_name: 'Desk lamp',
      brightness: 128,
      supported_color_modes: ['brightness'],
      color_mode: 'brightness',
    });
    expect(only(lamp)).toMatchObject({
      icon: 'light',
      text: 'On, 50%',
      on: true,
      press: { act: 'toggle', label: 'Turn off', want: 'off' },
      dial: { act: 'brightness', value: 50, min: 0, max: 100, step: 10, unit: '%' },
    });
  });

  it('asks before a door opens, and not before it locks', () => {
    expect(only(entity('lock.front', 'locked'))?.press).toEqual({
      act: 'unlock',
      label: 'Unlock',
      want: 'on',
      ask: true,
    });
    expect(only(entity('lock.front', 'unlocked'))?.press).toEqual({
      act: 'lock',
      label: 'Lock',
      want: 'off',
    });
    const garage = { device_class: 'garage', supported_features: 15 };
    expect(only(entity('cover.garage', 'closed', garage))?.press).toMatchObject({
      act: 'open',
      want: 'on',
      ask: true,
    });
    expect(only(entity('cover.garage', 'open', garage))?.press).toMatchObject({
      act: 'close',
      want: 'off',
    });
  });

  it('offers nothing for a device that cannot be reached, or that only measures', () => {
    const lost = only(entity('light.desk', 'unavailable'));
    expect(lost).toMatchObject({ live: false, on: false });
    expect(lost?.press ?? lost?.dial).toBeUndefined();
    const sensor = only(
      entity('sensor.hall', '21.5', { device_class: 'temperature', unit_of_measurement: '°C' }),
    );
    expect(sensor).toMatchObject({ icon: 'sensor', live: true });
    expect(sensor?.press).toBeUndefined();
  });

  it('fits through the radio, whatever the home, and names only what it sends', () => {
    const many = Array.from({ length: 400 }, (_, index) =>
      entity(`light.lamp_${index}`, 'on', {
        friendly_name: `Очень длинное название светильника в коридоре ${index}`,
        supported_color_modes: ['brightness'],
        brightness: 200,
      }),
    );
    const glance = wristGlance(home(many));
    expect(glance.tiles.length).toBeLessThanOrEqual(WRIST_LIMITS.tiles);
    expect(new TextEncoder().encode(JSON.stringify(glance)).length).toBeLessThan(
      WRIST_LIMITS.glanceBytes,
    );
    const known = new Set(glance.tiles.map(({ id }) => id));
    for (const id of [
      ...glance.favorites,
      ...glance.scenes,
      ...glance.rooms.flatMap(({ tiles }) => tiles),
    ])
      expect(known.has(id)).toBe(true);
    expect(glance.lightsOn).toBe(400);
  });

  it('shows the whole demo home, with its rooms and scenes', () => {
    const glance = wristGlance({
      ...home([]),
      snapshot: createDemoSnapshot(),
      preferences: defaults,
    });
    expect(glance.rooms.length).toBeGreaterThan(2);
    expect(glance.scenes.length).toBeGreaterThan(0);
    expect(glance.tiles.some(({ id }) => id.startsWith('camera.'))).toBe(false);
    for (const { name, text } of glance.tiles) expect(name.length + text.length).toBeLessThan(82);
  });
});

describe('an order from a watch', () => {
  const lamp = entity('light.desk', 'off', { supported_color_modes: ['brightness'] });
  const player = entity('media_player.den', 'playing', {
    volume_level: 0.2,
    supported_features: 152_463,
  });

  it('is the same command as from a phone, in the unit of the hub', () => {
    expect(wristCommand(home([lamp]), order('light.desk', 'toggle', { want: 'on' }))).toEqual({
      target: 'light.desk',
      intent: 'toggle',
    });
    expect(wristCommand(home([lamp]), order('light.desk', 'brightness', { value: 60 }))).toEqual({
      target: 'light.desk',
      intent: 'brightness',
      value: 60,
    });
    expect(
      wristCommand(home([player]), order('media_player.den', 'volume', { value: 35 })),
    ).toMatchObject({ intent: 'volume', value: 0.35 });
    const scene = entity('scene.evening', 'scening', { friendly_name: 'Evening' });
    expect(wristCommand(home([scene]), order('scene.evening', 'run'))).toEqual({
      target: 'scene.evening',
      intent: 'run',
    });
  });

  it('is none when the device does not offer it', () => {
    expect(wristCommand(home([lamp]), order('light.desk', 'unlock'))).toBeUndefined();
    expect(wristCommand(home([lamp]), order('light.desk', 'brightness'))).toBeUndefined();
    expect(wristCommand(home([lamp]), order('light.other', 'toggle'))).toBeUndefined();
  });
});
