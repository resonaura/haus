/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { orderPowerStripOutlets } from '@haus/core/transport';
import { deviceDisplayName } from './device-name.js';
import type { Device, HassEntity, HausAccessory, Snapshot } from './types.js';

const key = (value: unknown) =>
  String(value ?? '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const deviceName = (device?: Device) => key(device?.name_by_user || device?.name);

export function isCameraSpotlight(entity: HassEntity): boolean {
  return (
    entity.entity_id.startsWith('light.') &&
    (entity.attributes.haus_camera_role === 'spotlight' ||
      /(?:^|_)spotlight$/.test(entity.entity_id))
  );
}

export function relatedCameraAccessories(
  accessories: readonly HausAccessory[],
  cameraId: string,
): HausAccessory[] {
  const owner =
    accessories.find((item) => item.primaryEntityId === cameraId) ??
    accessories.find((item) => item.entityIds.includes(cameraId));
  if (!owner) return [];
  return accessories.filter(
    (item) =>
      item === owner ||
      owner.entityIds.includes(item.primaryEntityId) ||
      Boolean(owner.deviceId && item.deviceId === owner.deviceId),
  );
}

export function cameraProviderHint(snapshot: Snapshot, cameraId: string): 'eufy' | undefined {
  return snapshot.devices.some(
    (device) =>
      /eufy/i.test(device.manufacturer ?? '') &&
      snapshot.entities.some(
        (entry) =>
          entry.device_id === device.id &&
          [cameraId, `${cameraId}_internal`].includes(entry.entity_id),
      ),
  )
    ? 'eufy'
    : undefined;
}

/** Join camera transports and control integrations only on an unambiguous identity. */
export function cameraRelationships(snapshot: Snapshot) {
  const registry = new Map(snapshot.entities.map((entry) => [entry.entity_id, entry]));
  const devices = new Map(snapshot.devices.map((device) => [device.id, device]));
  const cameras = snapshot.states.filter((state) => state.entity_id.startsWith('camera.'));
  const ids = new Set(cameras.map((camera) => camera.entity_id));
  const canonical = (camera: HassEntity) =>
    camera.entity_id.endsWith('_internal') && ids.has(camera.entity_id.slice(0, -9))
      ? camera.entity_id.slice(0, -9)
      : camera.entity_id;
  const owners = new Map<string, string>();
  for (const device of snapshot.devices) {
    const direct = cameras.filter(
      (camera) => registry.get(camera.entity_id)?.device_id === device.id,
    );
    const matches = direct.length
      ? direct
      : cameras.filter((camera) => {
          const entry = registry.get(camera.entity_id);
          const owner = devices.get(entry?.device_id ?? '');
          if (
            device.area_id &&
            (entry?.area_id || owner?.area_id) &&
            device.area_id !== (entry?.area_id || owner?.area_id)
          )
            return false;
          const names = [
            deviceName(owner),
            key(camera.attributes.friendly_name),
            key(camera.entity_id.split('.')[1].replace(/_internal$/, '')),
          ];
          return Boolean(deviceName(device) && names.includes(deviceName(device)));
        });
    const candidates = [...new Set(matches.map(canonical))];
    if (candidates.length === 1) owners.set(device.id, candidates[0]);
  }
  const entityOwners = new Map<string, string>();
  for (const state of snapshot.states) {
    const device = registry.get(state.entity_id)?.device_id;
    const owner = device ? owners.get(device) : undefined;
    if (owner) entityOwners.set(state.entity_id, owner);
  }
  const cameraSourceStates = new Map<string, string>();
  for (const source of cameras) {
    const id = canonical(source);
    if (
      id !== source.entity_id &&
      ['generic', 'proxy', 'template'].includes(registry.get(id)?.platform ?? '') &&
      ['unavailable', 'unknown', 'off'].includes(source.state)
    )
      cameraSourceStates.set(id, source.state);
  }
  return {
    entityOwners,
    canonicalCameraIds: new Set(cameras.map(canonical)),
    cameraSourceStates,
  };
}

export function isPowerStrip(device: Device | undefined, members: HassEntity[]) {
  if (
    device?.device_type === 'power_strip' ||
    members.some((entity) => entity.attributes.haus_device_type === 'power_strip')
  ) {
    return members.some((entity) => entity.entity_id.startsWith('switch.'));
  }
  const switches = members.filter((entity) => entity.entity_id.startsWith('switch.'));
  if (switches.length < 2) return false;
  return /power\s*(strip|hub)|surge\s*protector|multi.?socket|mss425|mss620|sw023/i.test(
    `${device?.name_by_user} ${device?.name} ${device?.model}`,
  );
}

export function stripOutlets(accessory: import('./types.js').HausAccessory) {
  const switches = [accessory.state, ...accessory.secondaryEntities].filter(
    (entity) =>
      entity.entity_id.startsWith('switch.') && !['unavailable', 'unknown'].includes(entity.state),
  );
  const individual = switches.filter((entity) => entity.attributes.haus_outlet_role === 'outlet');
  if (individual.length > 0) return individual;
  const nonMaster = switches.filter((entity) => entity.attributes.haus_outlet_role !== 'master');
  return nonMaster.length > 0 ? nonMaster : switches;
}

export function presentPowerOutlets(entities: readonly HassEntity[], name: string) {
  return orderPowerStripOutlets(entities, name).map((outlet) => ({
    ...outlet,
    id: outlet.entity.entity_id,
    label: outlet.isMaster
      ? outlet.label
      : deviceDisplayName(
          String(outlet.entity.attributes.friendly_name ?? outlet.entity.entity_id),
          name,
          'Outlet',
        ),
  }));
}

export function stripMasterOutlet(accessory: import('./types.js').HausAccessory) {
  return [accessory.state, ...accessory.secondaryEntities].find(
    (entity) =>
      entity.entity_id.startsWith('switch.') &&
      entity.attributes.haus_outlet_role === 'master' &&
      !['unavailable', 'unknown'].includes(entity.state),
  );
}
