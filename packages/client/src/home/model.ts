/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { Preferences } from '@haus/core/preferences';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import { accessoriesForCategory, homeCategorySummaries } from '@haus/ha/view/categories';
import { homeControls } from '@haus/ha/view/controls/home';
import { deviceDisplayName, deviceSource } from '@haus/ha/view/device-name';
import { stripOutlets } from '@haus/ha/view/device-relationships';
import { resolveDeviceAppearance } from '@haus/ha/view/device-state';
import {
  availableAction,
  availableDeviceActions,
  buildHomeInventory,
  lightAction,
  lightCommand,
  updateFavorite,
  type DeviceControl,
  type DeviceIntent,
  type DeviceTarget,
} from '@haus/ha/view/home/actions';
import { toDeviceBrandIconInput } from '@haus/ha/view/home/device-icon';
import { buildHomeView, roomTemperatureFor } from '@haus/ha/view/home-view';
import { normalizeHome } from '@haus/ha/view/normalize';
import { describeAccessory } from '@haus/ha/view/presentation';
import { groupNumberedLights, orderRoomDevices } from '@haus/ha/view/room-devices';
import { groupScenes, sceneCard } from '@haus/ha/view/scene-presentation';
import type { HausAccessory } from '@haus/ha/view/types';
import { getCategoryMetadata } from '@haus/ui/categories';
import type {
  DeviceBrandIconInput,
  DeviceTileBatteryData,
  DeviceTileData,
  LightEffectOption,
  UiIconName,
} from '@haus/ui/components';
import { resolveAccessoryIconName } from './device-icon.js';

export interface HomeDevice extends DeviceTileData {
  readonly id: string;
  readonly accessory: HausAccessory;
  readonly active: boolean;
  readonly pending?: boolean;
  readonly pendingSince?: number;
  readonly accent?: string;
  readonly colorSwatch?: string;
  readonly lightEffect?: LightEffectOption;
  readonly groupCount?: number;
  readonly battery?: DeviceTileBatteryData;
  readonly sourceBadge?: string;
  readonly iconName: UiIconName;
  readonly deviceIcon: DeviceBrandIconInput;
  readonly stateKey: string;
}

export interface HomeRoom {
  readonly id: string;
  readonly name: string;
  readonly devices: readonly HomeDevice[];
}

export type HomeDashboard = ReturnType<typeof homeDashboard>;

export {
  availableAction,
  availableDeviceActions,
  buildHomeInventory,
  lightAction,
  lightCommand,
  updateFavorite,
  type DeviceControl,
  type DeviceIntent,
  type DeviceTarget,
};

function dashboardView(
  snapshot: Snapshot,
  preferences: Preferences,
  model = normalizeHome(snapshot),
) {
  return buildHomeView({
    model,
    snapshot,
    preferences,
    route: { kind: 'home' },
    search: '',
    selectedLightGroup: null,
  });
}

export function homeDashboard(snapshot: Snapshot, preferences: Preferences) {
  const model = normalizeHome(snapshot);
  const view = dashboardView(snapshot, preferences, model);
  const areasById = new Map(snapshot.areas.map((area) => [area.area_id, area.name]));
  const roomNameForEntity = (entityId: string): string | undefined => {
    const entry = snapshot.entities.find((item) => item.entity_id === entityId);
    const areaId =
      entry?.area_id ??
      (entry?.device_id
        ? snapshot.devices.find((item) => item.id === entry.device_id)?.area_id
        : undefined);
    return areaId ? areasById.get(areaId) : undefined;
  };
  const cameraCard = (camera: HassEntity) => {
    const name =
      typeof camera.attributes.friendly_name === 'string'
        ? camera.attributes.friendly_name
        : camera.entity_id;
    const room = roomNameForEntity(camera.entity_id);
    const demoScene =
      typeof camera.attributes.demo_scene === 'string' ? camera.attributes.demo_scene : undefined;
    return {
      id: camera.entity_id,
      name,
      room,
      label: deviceDisplayName(name, room, 'Camera'),
      demoScene,
      available: camera.state !== 'unknown' && camera.state !== 'unavailable',
    };
  };
  const cameras = view.homeCameras.map(cameraCard);
  const isDevice = (item: HausAccessory) => !item.primaryEntityId.startsWith('camera.');
  const tile = (item: HausAccessory): HomeDevice => {
    const room = item.areaId ? areasById.get(item.areaId) : undefined;
    const outlets = item.powerStrip ? stripOutlets(item) : [];
    const effectiveState = item.powerStrip
      ? { ...item.state, state: outlets.some((outlet) => outlet.state === 'on') ? 'on' : 'off' }
      : item.state;
    const appearance = resolveDeviceAppearance(effectiveState);
    const active = item.availability === 'available' && appearance.active;
    const domain = item.primaryEntityId.split('.')[0];
    const fallbackName =
      item.category === 'network'
        ? [item.manufacturer, item.model]
            .filter(Boolean)
            .join(' ')
            .replace(/\beero\s+eero\b/gi, 'eero') || 'Router'
        : domain.charAt(0).toUpperCase() + domain.slice(1).replaceAll('_', ' ');
    const stateText = item.powerStrip
      ? `${outlets.length} outlets · ${outlets.filter((outlet) => outlet.state === 'on').length} on`
      : describeAccessory(item);
    return {
      id: item.primaryEntityId,
      accessory: item,
      name: deviceDisplayName(item.name, room, fallbackName),
      category: item.category,
      categoryLabel: getCategoryMetadata(item.category).label,
      state: stateText,
      stateKey: `${effectiveState.state}:${stateText}`,
      available: item.availability === 'available',
      active,
      pending: item.pending,
      pendingSince: item.pendingSince,
      favorite: view.isFavorite(item),
      accent: active ? appearance.actualColor : undefined,
      colorSwatch: active ? appearance.actualColor : undefined,
      lightEffect: active ? appearance.effect : undefined,
      groupCount: item.lightGroup?.members.length,
      battery:
        typeof item.batteryLevel === 'number' || typeof item.batteryCharging === 'boolean'
          ? { level: item.batteryLevel, charging: item.batteryCharging }
          : undefined,
      sourceBadge: deviceSource(item.name),
      iconName: resolveAccessoryIconName(item),
      deviceIcon: toDeviceBrandIconInput(item),
    };
  };
  const tiles = (items: HausAccessory[], scope?: string) =>
    orderRoomDevices(
      groupNumberedLights(
        items.filter(isDevice),
        preferences.autoGroupLights !== false,
        preferences.disabledLightGroups,
      ),
      preferences,
      scope ? preferences.deviceOrder?.[scope] : undefined,
    ).map(tile);
  const rooms: HomeRoom[] = view.homeRooms.flatMap((room) => {
    const accessories = room.accessories.filter(isDevice);
    if (!accessories.length) return [];
    return [{ id: room.id, name: room.name, devices: tiles(accessories, `home:room:${room.id}`) }];
  });
  const quick = homeControls(view.homeAccessories, preferences.favorites, preferences.manualUsage);
  const inventory = buildHomeInventory(snapshot, model.accessories);
  const categories = homeCategorySummaries(
    view.navigationCategories,
    view.homeAccessories,
    snapshot.services,
    view.indoorTemperature,
  ).map(({ accessories, ...category }) => ({ ...category, devices: tiles(accessories) }));
  return {
    rooms,
    cameras,
    allCameras: view.appCameras.map(cameraCard),
    allAccessories: model.accessories,
    navigationRooms: view.navigationRooms,
    inventory,
    registeredDeviceCount: inventory.length,
    roomDevices: (id: string) =>
      tiles(view.visibleAccessories.filter((item) => item.areaId === id)),
    roomRawAccessories: (id: string) =>
      view.visibleAccessories.filter((item) => item.areaId === id && isDevice(item)),
    roomDevicesForCategory: (id: string, categoryId: string) =>
      tiles(
        accessoriesForCategory(
          view.visibleAccessories.filter((item) => item.areaId === id),
          categoryId,
          { services: snapshot.services, excludeCameras: true },
        ),
      ),
    roomTemperature: (id: string) =>
      roomTemperatureFor(
        view.visibleAccessories.filter((item) => item.areaId === id),
        snapshot,
      ),
    devices: tiles(view.visibleAccessories),
    hiddenAccessories: view.hiddenAccessories,
    hiddenDevices: tiles(view.hiddenAccessories),
    hiddenCameras: view.hiddenCameraMatches.map(cameraCard),
    hiddenScenes: view.hiddenSceneMatches,
    hiddenCount: view.hiddenCount,
    favorites: tiles(view.visibleAccessories.filter(view.isFavorite)),
    quick: { cards: quick.controls.map(tile), usingFavorites: quick.usingFavorites },
    categories,
    sceneGroups: groupScenes(view.appScenes, model),
    sceneCard: (scene: HassEntity) => sceneCard(scene, snapshot, model),
    homeScenes: view.sortedHomeScenes,
    attention: view.appAttention,
    homeAttention: view.homeAttention,
    roomScenes: view.scenesForRoom,
    roomCameras: (id: string) => view.camerasForRoom(id).map(cameraCard),
    automations: snapshot.states.filter((entity) => entity.entity_id.startsWith('automation.')),
  };
}

export function collectDismissedLightIds(
  devices: readonly HomeDevice[] | undefined,
  target: DeviceTarget,
  intent: DeviceIntent,
  value?: unknown,
): string[] {
  if (!devices?.length) return [];
  if (intent !== 'toggle' && !(intent === 'brightness' && Number(value ?? 0) <= 0)) return [];
  const targets = Array.isArray(target) ? target : [target];
  return devices
    .filter(
      (item) =>
        item.active &&
        (targets.includes(item.id) ||
          item.accessory.entityIds.some((entityId) => targets.includes(entityId))),
    )
    .map((item) => item.id);
}
