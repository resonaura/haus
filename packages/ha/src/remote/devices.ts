/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { parseIrReception, type IrReception } from '@haus/core/remote';
import type { Device, EntityRegistryEntry, HassEntity, HausAction, Snapshot } from '../types.js';

/** ESPHome project (`haus.foxyir`) that firmware/foxyir publishes into the HA device registry. */
export const FOXYIR_MANUFACTURER = 'haus';
export const FOXYIR_MODEL = 'foxyir';

export interface IrDevice {
  readonly deviceId: string;
  readonly name: string;
  /** Text sensor carrying the last received code as JSON. */
  readonly receiverEntityId: string;
  /** Optional text entity; setting it makes the device transmit a code. */
  readonly transmitterEntityId?: string;
  readonly online: boolean;
}

type IrSnapshot = Pick<Snapshot, 'devices' | 'entities' | 'states'>;

function isFoxyir(device: Device): boolean {
  return (
    device.manufacturer?.toLowerCase() === FOXYIR_MANUFACTURER &&
    device.model?.toLowerCase() === FOXYIR_MODEL
  );
}

function suffixMatches(
  entry: EntityRegistryEntry,
  state: HassEntity | undefined,
  suffix: string,
): boolean {
  const label = (entry.name ?? entry.original_name ?? '').toLowerCase().replaceAll(' ', '_');
  const haEntityId = state?.attributes?.haus_ha_entity_id;
  const uniqueId = entry.unique_id?.toLowerCase() ?? '';
  return (
    entry.entity_id.endsWith(`_${suffix}`) ||
    label === suffix ||
    label.endsWith(`_${suffix}`) ||
    (typeof haEntityId === 'string' && haEntityId.endsWith(`_${suffix}`)) ||
    uniqueId.endsWith(`_${suffix}`) ||
    uniqueId.endsWith(`-${suffix}`) ||
    uniqueId.includes(`${suffix}:`)
  );
}

function usable(entry: EntityRegistryEntry): boolean {
  return !entry.disabled_by;
}

/** Every Haus-compatible IR device; the app unlocks remote management when this is non-empty. */
export function findIrDevices(snapshot: IrSnapshot): IrDevice[] {
  const states = new Map(snapshot.states.map((state) => [state.entity_id, state]));
  const devices: IrDevice[] = [];
  for (const device of snapshot.devices) {
    if (!isFoxyir(device)) continue;
    const entries = snapshot.entities.filter(
      (entry) => entry.device_id === device.id && usable(entry),
    );
    const receiver =
      entries.find(
        (entry) =>
          entry.entity_id.startsWith('sensor.') &&
          suffixMatches(entry, states.get(entry.entity_id), 'ir_received'),
      ) ??
      entries.find(
        (entry) =>
          entry.entity_id.startsWith('sensor.') &&
          parseIrReception(states.get(entry.entity_id)?.state) !== null,
      );
    if (!receiver) continue;
    const transmitter = entries.find(
      (entry) =>
        entry.entity_id.startsWith('text.') &&
        suffixMatches(entry, states.get(entry.entity_id), 'ir_transmit'),
    );
    devices.push({
      deviceId: device.id,
      name: device.name_by_user || device.name || 'IR receiver',
      receiverEntityId: receiver.entity_id,
      ...(transmitter ? { transmitterEntityId: transmitter.entity_id } : {}),
      online: (states.get(receiver.entity_id)?.state ?? 'unavailable') !== 'unavailable',
    });
  }
  return devices.sort(
    (a, b) => a.name.localeCompare(b.name) || a.deviceId.localeCompare(b.deviceId),
  );
}

/** Latest code seen by a device, or null when the sensor is empty/unavailable/foreign. */
export function readIrReception(
  states: readonly Pick<HassEntity, 'entity_id' | 'state'>[],
  device: Pick<IrDevice, 'receiverEntityId'>,
): IrReception | null {
  const state = states.find((entry) => entry.entity_id === device.receiverEntityId);
  return state ? parseIrReception(state.state) : null;
}

/** Builds the HA action that makes a transmit-capable device emit `code`. */
export function irTransmitAction(
  device: Pick<IrDevice, 'transmitterEntityId'>,
  code: string,
): HausAction | null {
  if (!device.transmitterEntityId) return null;
  return {
    domain: 'text',
    service: 'set_value',
    target: { entity_id: device.transmitterEntityId },
    service_data: { value: code },
  };
}

/** The scene or automation action a key triggers (`scene.turn_on` / `automation.trigger`). */
export function bindingAction(binding: {
  kind: 'scene' | 'automation';
  entityId: string;
}): HausAction {
  return binding.kind === 'scene'
    ? { domain: 'scene', service: 'turn_on', target: { entity_id: binding.entityId } }
    : {
        domain: 'automation',
        service: 'trigger',
        target: { entity_id: binding.entityId },
        service_data: { skip_condition: false },
      };
}
