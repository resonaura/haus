/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { Snapshot } from '../../types.js';

/** A receive-only foxyir IR node so demo mode unlocks Remotes like a real device does. */
export function addDemoIrDevice(snapshot: Snapshot, timestamp: string): void {
  const deviceId = 'demo_foxyir';
  snapshot.devices.push({
    id: deviceId,
    name: 'foxyir',
    area_id: 'living_room',
    manufacturer: 'Haus',
    model: 'foxyir',
    sw_version: '1.0.0 (ESPHome 2025.7.5)',
  });
  snapshot.entities.push({
    entity_id: 'sensor.foxyir_ir_received',
    device_id: deviceId,
    platform: 'esphome',
    original_name: 'IR Received',
    entity_category: 'diagnostic',
    disabled_by: null,
    hidden_by: null,
  });
  snapshot.states.push({
    entity_id: 'sensor.foxyir_ir_received',
    state: '{"seq":1,"code":"nec:0x4:0x8"}',
    attributes: { friendly_name: 'foxyir IR Received', icon: 'mdi:remote' },
    last_changed: timestamp,
    last_updated: timestamp,
  });
}
