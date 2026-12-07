/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { setAccessoryFavorite, type Preferences } from '@haus/core/preferences';
import { buildInventoryRecords } from '@haus/core/transport';
import type { HausAction, Snapshot } from '../../types.js';
import { buildAction } from '../controls/action.js';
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

export type DeviceIntent =
  | 'toggle'
  | 'press'
  | 'run'
  | 'brightness'
  | 'color'
  | 'temperature'
  | 'effect'
  | 'hvac-mode'
  | 'climate-temperature'
  | 'water-temperature'
  | 'heater-mode'
  | 'play-pause'
  | 'volume'
  | 'media-mute'
  | 'media-source'
  | 'remote-command'
  | 'media-next'
  | 'media-previous'
  | 'media-stop'
  | 'media-seek'
  | 'media-join'
  | 'media-unjoin'
  | 'media-announce'
  | 'sound-mode'
  | 'open'
  | 'close'
  | 'stop'
  | 'lock'
  | 'unlock'
  | 'select'
  | 'percentage'
  | 'value'
  | 'position'
  | 'update-install'
  | 'update-skip';

export type DeviceTarget = string | readonly string[];

export type DeviceControl = (target: DeviceTarget, intent: DeviceIntent, value?: unknown) => void;

export function availableAction(
  snapshot: Snapshot,
  id: string,
  intent: DeviceIntent,
  value?: unknown,
): HausAction | undefined {
  const entity = snapshot.states.find((candidate) => candidate.entity_id === id);
  if (!entity) return undefined;
  try {
    if (intent === 'remote-command') {
      if (['unavailable', 'unknown'].includes(entity.state)) return undefined;
      if (!Object.hasOwn(snapshot.services.remote ?? {}, 'send_command')) return undefined;
      return {
        domain: 'remote',
        service: 'send_command',
        target: { entity_id: id },
        service_data: { command: String(value ?? ''), delay_secs: 0 },
      };
    }
    if (intent === 'media-next' || intent === 'media-previous') {
      const service = intent === 'media-next' ? 'media_next_track' : 'media_previous_track';
      if (['unavailable', 'unknown'].includes(entity.state)) return undefined;
      if (!Object.hasOwn(snapshot.services.media_player ?? {}, service)) return undefined;
      return { domain: 'media_player', service, target: { entity_id: id } };
    }
    const action = buildAction(entity, intent, value);
    return Object.hasOwn(snapshot.services[action.domain] ?? {}, action.service)
      ? action
      : undefined;
  } catch {
    return undefined;
  }
}

export function availableDeviceActions(
  snapshot: Snapshot,
  target: DeviceTarget,
  intent: DeviceIntent,
  value?: unknown,
): HausAction[] {
  const ids = typeof target === 'string' ? [target] : [...new Set(target)];
  const actions = ids.flatMap((id) => {
    const action = availableAction(snapshot, id, intent, value);
    return action ? [action] : [];
  });
  if (typeof target === 'string' || intent !== 'toggle') return actions;

  const service = actions.some((action) => action.service === 'turn_off') ? 'turn_off' : 'turn_on';
  return actions.flatMap((action) =>
    Object.hasOwn(snapshot.services[action.domain] ?? {}, service) ? [{ ...action, service }] : [],
  );
}
