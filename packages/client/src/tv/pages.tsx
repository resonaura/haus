/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useRef, type ReactNode } from 'react';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import { availableAction, type DeviceControl } from '@haus/ha/view/home/actions';
import { UiIcon, type UiIconName } from '@haus/ui/components';
import { colorToken } from '@kgx/ir';
import { RemoteSection, RemoteText, RemoteTile, useKgxUi } from '@kgx/ui';
import { resolveColorToCss } from '@kgx/host';
import type { HomeDashboard, HomeDevice, HomeRoom } from '../home/model.js';
import { controlTarget, glance, quickControl } from '@haus/ha/view/controls/simple';

const DEVICES_AT_MOST = 12;
const SCENES_AT_MOST = 10;
/** Four of these fill the page, as five of the usual ones do. */
const WIDE = 206;

function TileIcon({
  name,
  size,
  lit = false,
}: {
  readonly name: UiIconName;
  readonly size: number;
  readonly lit?: boolean;
}) {
  const { theme } = useKgxUi();
  const ink = colorToken(lit ? 'accentForeground' : 'textPrimary');
  return <UiIcon name={name} size={size} color={resolveColorToCss(ink, theme, false)} />;
}

/** Cards of devices. A press does the everyday thing, and holding shows everything else. */
export function DeviceTiles({
  devices,
  snapshot,
  disabled,
  rooms,
  preferFirst = false,
  onControl,
  onOpen,
}: {
  readonly devices: readonly HomeDevice[];
  readonly snapshot: Snapshot;
  readonly disabled: boolean;
  /** Names of rooms by id, where cards of more than one are together. */
  readonly rooms?: ReadonlyMap<string, string>;
  readonly preferFirst?: boolean;
  readonly onControl: DeviceControl;
  readonly onOpen: (id: string) => void;
}) {
  return devices.map((device, index) => {
    const quick = disabled ? undefined : quickControl(device, snapshot);
    const room = device.accessory.areaId && rooms?.get(device.accessory.areaId);
    const state = device.available ? glance(device) : 'Not reachable';
    return (
      <RemoteTile
        key={device.id}
        id={`tv-device-${device.id}`}
        title={device.name}
        detail={room ? `${state} · ${room}` : state}
        active={device.active}
        dimmed={!device.available || disabled}
        preferred={preferFirst && index === 0}
        icon={(size, lit) => <TileIcon name={device.iconName} size={size} lit={lit} />}
        onPress={() =>
          quick ? onControl(controlTarget(device), quick.intent, quick.value) : onOpen(device.id)
        }
        onHold={() => onOpen(device.id)}
      />
    );
  });
}

export function SceneTiles({
  scenes,
  dashboard,
  snapshot,
  disabled,
  preferFirst = false,
  onControl,
}: {
  readonly scenes: readonly HassEntity[];
  readonly dashboard: HomeDashboard;
  readonly snapshot: Snapshot;
  readonly disabled: boolean;
  readonly preferFirst?: boolean;
  readonly onControl: DeviceControl;
}) {
  return scenes.map((scene, index) => {
    const card = dashboard.sceneCard(scene);
    const applying = snapshot.pendingEntityIds?.includes(scene.entity_id) ?? false;
    const runs = Boolean(availableAction(snapshot, scene.entity_id, 'run'));
    return (
      <RemoteTile
        key={scene.entity_id}
        id={`tv-scene-${scene.entity_id}`}
        title={card.title}
        detail={applying ? 'Applying…' : runs ? card.room : 'Not available now'}
        dimmed={disabled || !runs}
        preferred={preferFirst && index === 0}
        width={WIDE}
        icon={(size) => <TileIcon name="sparkles" size={size} />}
        // The hub is asked once. While it applies the scene another press asks for nothing.
        onPress={() => {
          if (!disabled && runs && !applying) onControl(scene.entity_id, 'run');
        }}
      />
    );
  });
}

function Quiet({ children }: { readonly children: ReactNode }) {
  return (
    <RemoteText size={13} lines={3} color={colorToken('textSecondary')}>
      {children}
    </RemoteText>
  );
}

export interface PageProps {
  readonly dashboard: HomeDashboard;
  readonly snapshot: Snapshot;
  readonly disabled: boolean;
  readonly onControl: DeviceControl;
  readonly onOpen: (id: string) => void;
}

export function OverviewPage({
  dashboard,
  scenesShown,
  ...page
}: PageProps & {
  readonly scenesShown: boolean;
}) {
  const rooms = new Map(page.snapshot.areas.map((area) => [area.area_id, area.name]));
  const [title, devices] = useEverydayDevices(dashboard, page.snapshot);
  const scenes = scenesShown ? dashboard.homeScenes.slice(0, SCENES_AT_MOST) : [];
  const troubled = (severity?: string) => {
    const ids = new Set(
      dashboard.homeAttention
        .filter((item) => severity === undefined || item.severity === severity)
        .map((item) => item.entityId),
    );
    return dashboard.devices.filter((device) =>
      device.accessory.entityIds.some((id) => ids.has(id)),
    );
  };
  // Water, smoke and gas come before everything. A low battery waits at the end.
  const urgent = troubled('critical');
  const rest = troubled().filter((device) => !urgent.includes(device));
  return (
    <>
      {urgent.length > 0 && (
        <RemoteSection title="Look now">
          <DeviceTiles {...page} devices={urgent} rooms={rooms} preferFirst />
        </RemoteSection>
      )}
      <RemoteSection title={title}>
        {devices.length === 0 && <Quiet>Nothing here yet. Choose favorites on your phone.</Quiet>}
        <DeviceTiles {...page} devices={devices} rooms={rooms} preferFirst={urgent.length === 0} />
      </RemoteSection>
      {scenes.length > 0 && (
        <RemoteSection title="Scenes" layout="row">
          <SceneTiles {...page} scenes={scenes} dashboard={dashboard} />
        </RemoteSection>
      )}
      {rest.length > 0 && (
        <RemoteSection title="Needs a look">
          <DeviceTiles {...page} devices={rest} rooms={rooms} />
        </RemoteSection>
      )}
    </>
  );
}

/**
 * What is within reach on the first page: favorites, or what is used often and then what can be
 * switched. Cards stay where they are while the page is open, whatever is used meanwhile.
 */
function useEverydayDevices(
  dashboard: HomeDashboard,
  snapshot: Snapshot,
): readonly [title: string, devices: readonly HomeDevice[]] {
  const { favorites, quick, devices } = dashboard;
  const offered = favorites.length
    ? favorites
    : [...quick.cards, ...devices.filter((device) => quickControl(device, snapshot))];
  const order = useRef<readonly string[]>([]);
  const byId = new Map(offered.map((device) => [device.id, device]));
  const kept = order.current.filter((id) => byId.has(id));
  const known = new Set(kept);
  order.current = [...kept, ...[...byId.keys()].filter((id) => !known.has(id))];
  return [
    favorites.length ? 'Favorites' : 'Devices',
    order.current.slice(0, DEVICES_AT_MOST).flatMap((id) => byId.get(id) ?? []),
  ];
}

export function RoomsPage({
  dashboard,
  opened,
  onOpenRoom,
}: {
  readonly dashboard: HomeDashboard;
  /** The room that was open last, which has the focus on coming back. */
  readonly opened?: string;
  readonly onOpenRoom: (id: string) => void;
}) {
  const { rooms } = dashboard;
  return (
    <RemoteSection title="Rooms">
      {rooms.length === 0 && <Quiet>No rooms with devices yet.</Quiet>}
      {rooms.map((room, index) => (
        <RemoteTile
          key={room.id}
          id={`tv-room-${room.id}`}
          title={room.name}
          detail={summary(room, dashboard.roomTemperature(room.id))}
          preferred={opened ? room.id === opened : index === 0}
          width={WIDE}
          onPress={() => onOpenRoom(room.id)}
        />
      ))}
    </RemoteSection>
  );
}

function summary(room: HomeRoom, temperature: string): string {
  const on = room.devices.filter((device) => device.active).length;
  const known = /\d/.test(temperature) ? temperature : '';
  return [known, on > 0 ? `${on} on` : 'All off'].filter(Boolean).join(' · ');
}

export function RoomPage({
  room,
  scenes,
  dashboard,
  ...page
}: PageProps & {
  readonly room: HomeRoom;
  readonly scenes: readonly HassEntity[];
}) {
  return (
    <>
      <RemoteSection title={room.name}>
        <DeviceTiles {...page} devices={room.devices} preferFirst />
      </RemoteSection>
      {scenes.length > 0 && (
        <RemoteSection title="Scenes" layout="row">
          <SceneTiles {...page} scenes={scenes} dashboard={dashboard} />
        </RemoteSection>
      )}
    </>
  );
}

export function ScenesPage({ dashboard, ...page }: PageProps) {
  const groups = dashboard.sceneGroups;
  if (groups.length === 0) return <Quiet>No scenes yet. Make one on your phone.</Quiet>;
  return groups.map((group, index) => (
    <RemoteSection key={group.id} title={group.name}>
      <SceneTiles {...page} scenes={group.items} dashboard={dashboard} preferFirst={index === 0} />
    </RemoteSection>
  ));
}
