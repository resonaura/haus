/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState, type ReactNode } from 'react';
import type { CapabilityManifest } from '@haus/core/capabilities';
import type { Preferences } from '@haus/core/preferences';
import type { Snapshot } from '@haus/ha/types';
import type { DeviceControl } from '@haus/ha/view/home/actions';
import type { HomeSessionStatusInfo } from '@haus/ui/components';
import { colorToken } from '@kgx/ir';
import { RemoteShell, RemoteText } from '@kgx/ui';
import type {
  CameraModalVideoRenderer,
  CameraQrEncoder,
  CameraStreamingContext,
  DemoCameraPreviewResolver,
} from '../camera/ports.js';
import { createAbilities } from '../home/abilities.js';
import { resolveModalDevice } from '../home/cards.js';
import { homeMark } from '../home/links/index.js';
import { homeDashboard } from '../home/model.js';
import { CameraScreen, CamerasPage, type TvCameraSnapshot } from './cameras.js';
import { DevicePanel } from './panel.js';
import { OverviewPage, RoomPage, RoomsPage, ScenesPage } from './pages.js';
import { SettingsPage, SignOutPanel } from './settings.js';

/** What this TV remembers by itself. It is about the screen and not about the home. */
export interface TvSettings {
  readonly camerasShown: boolean;
}

type Tab = 'home' | 'rooms' | 'scenes' | 'cameras' | 'settings';

export interface TvHomeProps {
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly disabled: boolean;
  readonly sessionMeta: HomeSessionStatusInfo;
  readonly capabilities?: CapabilityManifest;
  readonly version?: string;
  readonly settings: TvSettings;
  readonly onSettings: (settings: TvSettings) => void;
  readonly encodeQr?: CameraQrEncoder;
  readonly streaming?: CameraStreamingContext;
  readonly readCamera?: TvCameraSnapshot;
  readonly demoPreview?: DemoCameraPreviewResolver;
  readonly renderCameraVideo?: CameraModalVideoRenderer;
  readonly onControl: DeviceControl;
  readonly onTheme: (theme: Preferences['theme']) => void;
  readonly onRefresh: () => void;
  readonly onDisconnect: () => void;
}

type Overlay =
  | { readonly kind: 'device'; readonly id: string }
  | { readonly kind: 'camera'; readonly id: string }
  | { readonly kind: 'sign-out' };

/** The home on a TV: read across the room, and used with the arrows, Select and Back alone. */
export function TvHome({
  snapshot,
  preferences,
  disabled,
  sessionMeta,
  capabilities,
  version,
  settings,
  onSettings,
  encodeQr,
  streaming,
  readCamera,
  demoPreview,
  renderCameraVideo,
  onControl,
  onTheme,
  onRefresh,
  onDisconnect,
}: TvHomeProps) {
  const [tab, setTab] = useState<Tab>('home');
  const [room, setRoom] = useState<string>();
  const [lastRoom, setLastRoom] = useState<string>();
  const [overlay, setOverlay] = useState<Overlay>();
  const dashboard = useMemo(() => homeDashboard(snapshot, preferences), [preferences, snapshot]);
  const abilities = useMemo(() => createAbilities(capabilities), [capabilities]);

  const tabs = (
    [
      { value: 'home', label: 'Home', shown: true },
      { value: 'rooms', label: 'Rooms', shown: abilities.shows('rooms') },
      { value: 'scenes', label: 'Scenes', shown: abilities.shows('scenes') },
      { value: 'cameras', label: 'Cameras', shown: abilities.shows('cameras') },
      { value: 'settings', label: 'Settings', shown: true },
    ] satisfies readonly { value: Tab; label: string; shown: boolean }[]
  ).filter((entry) => entry.shown);
  // A hub that can do less than before takes a tab away also while it is open.
  const open = tabs.some((entry) => entry.value === tab) ? tab : 'home';
  const openRoom =
    open === 'rooms' ? dashboard.rooms.find((entry) => entry.id === room) : undefined;

  const close = () => setOverlay(undefined);
  const device =
    overlay?.kind === 'device'
      ? resolveModalDevice(dashboard.devices, overlay.id, preferences)
      : undefined;
  const camera =
    overlay?.kind === 'camera' && settings.camerasShown && abilities.shows('cameras')
      ? dashboard.allCameras.find((entry) => entry.id === overlay.id)
      : undefined;
  const page = {
    dashboard,
    snapshot,
    disabled,
    onControl,
    onOpen: (id: string) => setOverlay({ kind: 'device', id }),
  };

  let layer: ReactNode = null;
  if (device) {
    const area = snapshot.areas.find((entry) => entry.area_id === device.accessory.areaId);
    layer = (
      <DevicePanel
        key={device.id}
        device={device}
        room={area?.name}
        snapshot={snapshot}
        disabled={disabled}
        home={homeMark(capabilities?.hub.hubId)}
        route={area ? `room:${area.area_id}` : 'devices'}
        encodeQr={encodeQr}
        onControl={onControl}
        onClose={close}
      />
    );
  } else if (camera) {
    layer = (
      <CameraScreen
        key={camera.id}
        camera={camera}
        streaming={streaming}
        renderVideo={renderCameraVideo}
        still={demoPreview?.(camera.demoScene)}
        onClose={close}
      />
    );
  } else if (overlay?.kind === 'sign-out') {
    layer = (
      <SignOutPanel
        name={sessionMeta.url ?? 'Demo home'}
        onSignOut={onDisconnect}
        onClose={close}
      />
    );
  }

  return (
    <RemoteShell
      id="tv"
      tabsLabel="Pages"
      tabs={tabs}
      value={open}
      onChange={(next) => {
        setRoom(undefined);
        setLastRoom(undefined);
        setTab(next);
      }}
      onBack={() => {
        if (!openRoom) return false;
        setRoom(undefined);
        return true;
      }}
      status={
        <RemoteText size={13} color={colorToken(disabled ? 'warning' : 'textSecondary')}>
          {disabled ? 'Waiting for the hub. What is shown may be old.' : sessionMeta.statusText}
        </RemoteText>
      }
      overlay={layer}
    >
      {open === 'home' && <OverviewPage {...page} scenesShown={abilities.shows('scenes')} />}
      {open === 'rooms' &&
        (openRoom ? (
          <RoomPage
            key={openRoom.id}
            {...page}
            room={openRoom}
            scenes={dashboard.roomScenes(openRoom.id)}
          />
        ) : (
          <RoomsPage
            dashboard={dashboard}
            opened={lastRoom}
            onOpenRoom={(id) => {
              setLastRoom(id);
              setRoom(id);
            }}
          />
        ))}
      {open === 'scenes' && <ScenesPage {...page} />}
      {open === 'cameras' && (
        <CamerasPage
          cameras={dashboard.allCameras}
          allowed={settings.camerasShown}
          read={readCamera}
          demoPreview={demoPreview}
          onAllow={() => onSettings({ ...settings, camerasShown: true })}
          onOpen={(id) => setOverlay({ kind: 'camera', id })}
        />
      )}
      {open === 'settings' && (
        <SettingsPage
          session={sessionMeta}
          theme={preferences.theme}
          cameras={abilities.shows('cameras') ? settings.camerasShown : undefined}
          version={version}
          onTheme={onTheme}
          onCameras={(camerasShown) => onSettings({ ...settings, camerasShown })}
          onRefresh={onRefresh}
          onSignOut={() => setOverlay({ kind: 'sign-out' })}
        />
      )}
    </RemoteShell>
  );
}
