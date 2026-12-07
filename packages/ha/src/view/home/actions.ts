/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { setAccessoryFavorite, type Preferences } from '@haus/core/preferences';
import { buildInventoryRecords } from '@haus/core/transport';
import type { HausAction, Snapshot } from '../../types.js';
import { resolveDeviceHausId } from '../device-identity.js';
import { deviceTelemetryRegistry } from '../device-telemetry.js';
import { buildHomeView } from '../home-view.js';
import { normalizeHome } from '../normalize.js';
import { deviceArea } from '../registry.js';
import type { HausAccessory } from '../types.js';

export function lightAction(snapshot: Snapshot, id: string): HausAction | undefined {
  const entity = snapshot.states.find((state) => state.entity_id === id);
  if (
    !id.startsWith('light.') ||
    (entity?.state !== 'on' && entity?.state !== 'off') ||
    !snapshot.services.light?.turn_on ||
    !snapshot.services.light?.turn_off
  )
    return undefined;
  return {
    domain: 'light',
    service: entity.state === 'on' ? 'turn_off' : 'turn_on',
    target: { entity_id: id },
  };
}

export function lightCommand(snapshot: Snapshot, id: string) {
  const action = lightAction(snapshot, id);
  return action ? { type: 'call_service', ...action } : undefined;
}

export function updateFavorite(
  snapshot: Snapshot,
  preferences: Preferences,
  id: string,
  favorite: boolean,
): Preferences | undefined {
  const view = buildHomeView({
    model: normalizeHome(snapshot),
    snapshot,
    preferences,
    route: { kind: 'home' },
    search: '',
    selectedLightGroup: null,
  });
  const accessory = view.visibleAccessories.find(
    (item) => item.primaryEntityId === id || item.entityIds.includes(id),
  );
  if (!accessory || view.isFavorite(accessory) === favorite) return undefined;
  return {
    ...preferences,
    favorites: setAccessoryFavorite(preferences.favorites, accessory, favorite),
  };
}

export function buildHomeInventory(snapshot: Snapshot, accessories: readonly HausAccessory[]) {
  const telemetryRegistry = deviceTelemetryRegistry(snapshot);
  return buildInventoryRecords({
    devices: snapshot.devices,
    entities: snapshot.entities,
    states: snapshot.states,
    accessories,
    effectiveEntities: telemetryRegistry.values(),
    resolveEffectiveEntity: (entityId) => telemetryRegistry.get(entityId),
    resolveAreaId: deviceArea,
    resolveHausId: ({ device, category, areaId, used }) =>
      resolveDeviceHausId(device, snapshot, { category, areaId, used }),
  });
}
