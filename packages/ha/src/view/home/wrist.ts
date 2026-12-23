/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { Preferences } from '@haus/core/preferences';
import {
  WRIST_LIMITS,
  WRIST_SCHEMA,
  type WristDial,
  type WristGlance,
  type WristIcon,
  type WristOrder,
  type WristPress,
  type WristTile,
} from '@haus/core/wrist';
import type { HassEntity, Snapshot } from '../../types.js';
import { homeControls } from '../controls/home.js';
import {
  controlTarget,
  glance,
  simpleControls,
  toSimpleDevice,
  type SimpleDevice,
} from '../controls/simple.js';
import type { DeviceIntent, DeviceTarget } from './actions.js';
import { buildHomeView } from '../home-view.js';
import { normalizeHome } from '../normalize.js';
import { groupNumberedLights, orderRoomDevices } from '../room-devices.js';
import type { HausAccessory } from '../types.js';

/** What a tap may do, the likeliest first. The rest is for a bigger screen. */
const TAPS = ['toggle', 'press', 'run', 'lock', 'unlock', 'play-pause', 'open', 'close'] as const;
const LEADS = new Set<DeviceIntent>(['toggle', 'lock', 'unlock', 'open', 'close', 'play-pause']);

const ICONS: Readonly<Record<string, WristIcon>> = {
  light: 'light',
  switch: 'plug',
  input_boolean: 'plug',
  climate: 'climate',
  water_heater: 'climate',
  humidifier: 'climate',
  cover: 'cover',
  valve: 'cover',
  lock: 'lock',
  fan: 'fan',
  media_player: 'media',
  sensor: 'sensor',
  binary_sensor: 'sensor',
  scene: 'scene',
  script: 'scene',
};

export interface WristHome {
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly home: string;
  readonly name: string;
  readonly control: boolean;
  /** The hub is heard now, and `snapshot` is not only remembered. */
  readonly live: boolean;
}

const short = (value: string, most: number): string =>
  value.length > most ? `${value.slice(0, most - 1).trimEnd()}…` : value;

function pressOf(device: SimpleDevice, snapshot: Snapshot): WristPress | undefined {
  const buttons = simpleControls(device, snapshot).filter((item) => item.kind === 'button');
  for (const act of TAPS) {
    const button = buttons.find(({ intent }) => intent === act);
    // A cover offers both ways. The tap takes the one that changes something.
    if (!button || (act === 'open' && device.active)) continue;
    return {
      act,
      label: button.label,
      ...(LEADS.has(act) ? { want: device.active ? ('off' as const) : ('on' as const) } : {}),
      ...(button.guarded ? { ask: true as const } : {}),
    };
  }
  return undefined;
}

function dialOf(device: SimpleDevice, snapshot: Snapshot): WristDial | undefined {
  const stepper = simpleControls(device, snapshot).find((item) => item.kind === 'stepper');
  if (!stepper) return undefined;
  const { intent, label, value, min, max, step, unit } = stepper;
  return { act: intent, label, value, min, max, step, unit };
}

function tileOf(device: SimpleDevice, snapshot: Snapshot, room?: string): WristTile {
  const offers = device.available && !device.accessory.powerStrip;
  const press = offers ? pressOf(device, snapshot) : undefined;
  const dial = offers ? dialOf(device, snapshot) : undefined;
  return {
    id: device.id,
    name: short(device.name, 40),
    ...(room ? { room: short(room, 40) } : {}),
    icon: ICONS[device.id.split('.')[0]] ?? 'other',
    text: short(glance(device), 40),
    on: device.active,
    live: device.available,
    ...(press ? { press } : {}),
    ...(dial ? { dial } : {}),
  };
}

const sceneTile = (scene: HassEntity, snapshot: Snapshot): WristTile => ({
  id: scene.entity_id,
  name: short(String(scene.attributes.friendly_name ?? scene.entity_id), 40),
  icon: 'scene',
  text: '',
  on: false,
  live: scene.state !== 'unavailable',
  ...(snapshot.services.scene?.turn_on ? { press: { act: 'run', label: 'Run' } } : {}),
});

function wristHome({ snapshot, preferences }: WristHome) {
  const model = normalizeHome(snapshot);
  const view = buildHomeView({
    model,
    snapshot,
    preferences,
    route: { kind: 'home' },
    search: '',
    selectedLightGroup: null,
  });
  const names = new Map(snapshot.areas.map((area) => [area.area_id, area.name]));
  const roomOf = ({ areaId }: HausAccessory) => (areaId ? names.get(areaId) : undefined);
  const devices = (items: readonly HausAccessory[], scope?: string): readonly SimpleDevice[] =>
    orderRoomDevices(
      groupNumberedLights(
        items.filter((item) => !item.primaryEntityId.startsWith('camera.')),
        preferences.autoGroupLights !== false,
        preferences.disabledLightGroups,
      ),
      preferences,
      scope ? preferences.deviceOrder?.[scope] : undefined,
    ).map((item) => toSimpleDevice(item, roomOf(item)));
  return { view, devices, roomOf };
}

/** The picture of a home that a watch gets, without the numbering of whoever sends it. */
export function wristGlance(home: WristHome): Omit<WristGlance, 'source' | 'number'> {
  const { snapshot, preferences } = home;
  const { view, devices, roomOf } = wristHome(home);
  const tiles = new Map<string, WristTile>();
  let bytes = 2_048;
  /** The names of those that still fit. What does not fit is left out whole. */
  const place = (items: readonly WristTile[]): readonly string[] =>
    items.flatMap((tile) => {
      if (tiles.has(tile.id)) return [tile.id];
      // A letter of another script is up to three bytes, and a room says the name once more.
      const size = JSON.stringify(tile).length * 2 + tile.id.length + 8;
      if (tiles.size >= WRIST_LIMITS.tiles || bytes + size > WRIST_LIMITS.glanceBytes) return [];
      bytes += size;
      tiles.set(tile.id, tile);
      return [tile.id];
    });
  const show = (items: readonly SimpleDevice[]) =>
    place(items.map((device) => tileOf(device, snapshot, roomOf(device.accessory))));

  const liked = view.visibleAccessories.filter(view.isFavorite);
  const favorites = show(
    devices(
      liked.length
        ? liked
        : homeControls(view.homeAccessories, preferences.favorites, preferences.manualUsage)
            .controls,
    ),
  );
  const scenes = place(
    view.sortedHomeScenes.slice(0, WRIST_LIMITS.scenes).map((scene) => sceneTile(scene, snapshot)),
  );
  const rooms = view.homeRooms.flatMap((room) => {
    const ids = show(devices(room.accessories, `home:room:${room.id}`));
    return ids.length ? [{ id: room.id, name: short(room.name, 40), tiles: ids }] : [];
  });
  return {
    schema: WRIST_SCHEMA,
    home: home.home,
    name: short(home.name, 40),
    control: home.control,
    live: home.live,
    tiles: [...tiles.values()],
    favorites,
    scenes,
    rooms,
    alerts: [...view.homeAttention]
      .sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'))
      .slice(0, WRIST_LIMITS.alerts)
      .map(({ id, title, description, severity }) => ({
        id: short(id, 120),
        title: short(title, 60),
        text: short(description, 120),
        ...(severity === 'critical' ? { critical: true as const } : {}),
      })),
    lightsOn: view.homeAccessories.filter(
      (item) => item.category === 'lights' && toSimpleDevice(item).active,
    ).length,
  };
}

export interface WristCommand {
  readonly target: DeviceTarget;
  readonly intent: DeviceIntent;
  readonly value?: unknown;
}

/** What an order from a watch is on this home: the lights of a group, and a dial in its own unit. */
export function wristCommand(home: WristHome, order: WristOrder): WristCommand | undefined {
  const { snapshot } = home;
  if (
    snapshot.states.some(
      ({ entity_id }) => entity_id === order.tile && entity_id.startsWith('scene.'),
    )
  )
    return order.act === 'run' ? { target: order.tile, intent: 'run' } : undefined;
  const { view, devices } = wristHome(home);
  const device = devices(view.visibleAccessories).find(({ id }) => id === order.tile);
  if (!device) return undefined;
  const control = simpleControls(device, snapshot).find(({ intent }) => intent === order.act);
  if (!control || control.kind === 'choice') return undefined;
  const target = controlTarget(device);
  if (control.kind === 'button') return { target, intent: control.intent };
  if (order.value === undefined) return undefined;
  const { send = (value: number) => value } = control;
  return { target, intent: control.intent, value: send(order.value) };
}
