/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { createDemoSnapshot, normalizeHome, type HassEntity } from './index';
import { buildInventory } from './inventory';
import { lightColor } from '@haus/core/optimistic';
import { kettleIdentityFixture } from './kettle.fixture';

const entity = (
  entity_id: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({ entity_id, state, attributes, last_changed: '2026-10-17T18:00:00Z' });

describe('complete device inventory', () => {
  it('keeps an identity-linked kettle bridge under its one physical Xiaomi device', () => {
    const snapshot = kettleIdentityFixture();
    snapshot.devices[0].config_entries = ['xiaomi'];
    snapshot.devices[1].config_entries = ['haus_mqtt'];
    const inventory = buildInventory(snapshot, normalizeHome(snapshot).accessories);
    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      id: 'original',
      name: 'Kitchen Kettle',
      areaId: 'kitchen',
      status: 'available',
      entityCount: 6,
      integrationIds: ['xiaomi', 'haus_mqtt'],
    });
    expect(inventory[0].accessory?.primaryEntityId).toBe('water_heater.bridge');
  });

  it('keeps a disabled Xiaomi record and the local kettle bridge as one inventory row, hiding only the app service row', () => {
    const snapshot = kettleIdentityFixture();
    snapshot.devices[0].name = 'Kettle';
    snapshot.devices[1].area_id = 'kitchen';
    snapshot.devices.push({ id: 'haus-app', name: 'Haus Kettle', model: 'Home Assistant App' });
    snapshot.entities = snapshot.entities.map((entry) => {
      if (entry.entity_id === 'water_heater.original')
        return {
          ...entry,
          entity_id: 'water_heater.disabled_kitchen_kettle',
          name: 'Disabled: Kettle',
        };
      if (entry.entity_id === 'water_heater.bridge')
        return { ...entry, entity_id: 'water_heater.kitchen_kettle' };
      if (entry.entity_id === 'climate.bridge')
        return { ...entry, entity_id: 'climate.kitchen_kettle' };
      return entry;
    });
    snapshot.entities.push({
      entity_id: 'sensor.haus_kettle_service',
      device_id: 'haus-app',
      platform: 'mobile_app',
    });
    snapshot.states = snapshot.states.map((state) => {
      if (state.entity_id === 'button.kettle_info') return { ...state, attributes: {} };
      if (state.entity_id === 'water_heater.original')
        return {
          ...state,
          entity_id: 'water_heater.disabled_kitchen_kettle',
          attributes: { friendly_name: 'Disabled: Kettle' },
        };
      if (state.entity_id === 'water_heater.bridge')
        return { ...state, entity_id: 'water_heater.kitchen_kettle' };
      if (state.entity_id === 'climate.bridge')
        return { ...state, entity_id: 'climate.kitchen_kettle' };
      return state;
    });
    snapshot.states.push(entity('sensor.haus_kettle_service', 'Connected'));

    const accessories = normalizeHome(snapshot).accessories;
    const inventory = buildInventory(snapshot, accessories);
    expect(accessories.filter((accessory) => !accessory.isService)).toHaveLength(1);
    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      id: 'original',
      areaId: 'kitchen',
      status: 'available',
      integrationIds: [],
    });
    expect(inventory[0].accessory?.primaryEntityId).toBe('water_heater.kitchen_kettle');
  });

  it('retains devices with no live state, no entities, or disabled entities without claiming they are online', () => {
    const snapshot = createDemoSnapshot();
    snapshot.devices.push(
      { id: 'empty', name: 'Bridge' },
      { id: 'disabled', name: 'Disabled plug' },
      { id: 'missing', name: 'Missing state' },
    );
    snapshot.entities.push(
      { entity_id: 'switch.disabled', device_id: 'disabled', disabled_by: 'user' },
      { entity_id: 'sensor.missing', device_id: 'missing' },
    );
    const inventory = buildInventory(snapshot, normalizeHome(snapshot).accessories);
    expect(inventory).toHaveLength(snapshot.devices.length);
    expect(inventory.find((d) => d.id === 'empty')?.status).toBe('no_entities');
    expect(inventory.find((d) => d.id === 'missing')?.status).toBe('no_entities');
    expect(inventory.find((d) => d.id === 'disabled')?.status).toBe('disabled');
    expect(inventory.find((d) => d.id === 'empty')?.hausId).toBe('generic::home:bridge');
    expect(inventory.find((d) => d.id === 'missing')?.hausId).toBe('sensor::home:missing-state');
    expect(inventory.find((d) => d.id === 'disabled')?.hausId).toBe('generic::home:disabled-plug');
    expect(inventory.every((d) => /^[a-z0-9-]+::[a-z0-9-]+:[a-z0-9-]+$/.test(d.hausId))).toBe(true);
  });

  it('keeps a diagnostic-only eero router, with status rather than reboot as its primary entity', () => {
    const snapshot = createDemoSnapshot();
    snapshot.devices.push({
      id: 'router',
      name: 'Upstairs',
      manufacturer: 'eero',
      model: 'eero 6',
    });
    snapshot.entities.push(
      {
        entity_id: 'sensor.upstairs_status',
        device_id: 'router',
        platform: 'eero',
        entity_category: 'diagnostic',
      },
      {
        entity_id: 'button.upstairs_reboot',
        device_id: 'router',
        platform: 'eero',
        entity_category: 'config',
      },
    );
    snapshot.states.push(
      entity('sensor.upstairs_status', 'online'),
      entity('button.upstairs_reboot', 'unknown'),
    );
    const router = normalizeHome(snapshot).accessories.find((d) => d.deviceId === 'router');
    expect(router).toMatchObject({
      name: 'Upstairs',
      category: 'network',
      primaryEntityId: 'sensor.upstairs_status',
      capabilities: [],
    });
    expect(router?.entityIds).toContain('button.upstairs_reboot');
  });

  it('recognizes an IPP printer whose name does not contain the word printer and summarizes status, not ink', () => {
    const snapshot = createDemoSnapshot();
    snapshot.devices.push({ id: 'printer', name: 'XP-6100 Series', manufacturer: 'EPSON' });
    snapshot.entities.push(
      { entity_id: 'sensor.xp_6100', device_id: 'printer', platform: 'ipp' },
      { entity_id: 'sensor.xp_6100_black_ink', device_id: 'printer', platform: 'ipp' },
    );
    snapshot.states.push(
      entity('sensor.xp_6100', 'idle'),
      entity('sensor.xp_6100_black_ink', '70', { unit_of_measurement: '%' }),
    );
    expect(normalizeHome(snapshot).accessories.find((d) => d.deviceId === 'printer')).toMatchObject(
      { name: 'XP-6100 Series', category: 'printers', primaryEntityId: 'sensor.xp_6100' },
    );
  });

  it('does not issue a separate offline warning for every unavailable entity of the same device', () => {
    const snapshot = createDemoSnapshot();
    const lamp = snapshot.entities.find((e) => e.entity_id === 'light.corner_lamp')!;
    snapshot.entities.push({ entity_id: 'sensor.corner_extra', device_id: lamp.device_id });
    snapshot.states.push(entity('sensor.corner_extra', 'unavailable'));
    expect(
      normalizeHome(snapshot).attention.some((item) => item.entityId === 'sensor.corner_extra'),
    ).toBe(false);
    snapshot.states.find((e) => e.entity_id === 'light.corner_lamp')!.state = 'unavailable';
    expect(
      normalizeHome(snapshot).attention.filter((item) =>
        ['light.corner_lamp', 'sensor.corner_extra'].includes(item.entityId),
      ),
    ).toHaveLength(1);
  });
});

describe('factual light palette', () => {
  it('prioritizes the active temperature mode over a stale RGB value and does not invent a color for an on/off light', () => {
    expect(
      lightColor(
        entity('light.warm', 'on', {
          color_mode: 'color_temp',
          color_temp_kelvin: 2700,
          rgb_color: [0, 0, 255],
        }),
      ),
    ).toBe('rgb(255, 167, 87)');
    expect(lightColor(entity('light.relay', 'on'))).toBeUndefined();
    expect(lightColor(entity('switch.plug', 'on', { rgb_color: [255, 0, 0] }))).toBeUndefined();
  });
});
