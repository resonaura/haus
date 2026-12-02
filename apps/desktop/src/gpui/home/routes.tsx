/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, type ReactNode, type RefObject } from 'react';
import type { RemotesPort } from '@haus/core/remote';
import { mergeRoomIcons, type ManagementPort } from '@haus/core/transport';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import type { RegistryController } from '@haus/ha/ui/registry';
import { isActiveLight } from '@haus/ha/view/room-devices';
import type { Preferences } from '@haus/ha/view/preferences';
import { useOnNow } from '@haus/ui/controls';
import {
  AttentionBanner,
  AttentionFeed,
  HomeSections,
  RemotesWorkspace,
  RoomSection,
  UiIcon,
  type PortableAttentionItem,
  type PortableHomeNotice,
  type SidebarContextualNav,
} from '@haus/ui/components';
import { Box, Stack, Text } from '@haus/ui/primitives';
import type { GpuiAddDeviceRequest } from '../management/add-device.js';
import { GpuiAppsView } from '../management/apps.js';
import { GpuiAutomationsView } from '../management/automations.js';
import { GpuiDevicesInventoryView } from '../management/devices.js';
import { GpuiHiddenView } from '../management/hidden.js';
import { GpuiIntegrationsView } from '../management/integrations.js';
import { GpuiRoomDetailView } from '../management/room-detail.js';
import { GpuiRoomsView } from '../management/rooms.js';
import { GpuiScenesView } from '../management/scenes.js';
import { GpuiServersView } from '../management/servers.js';
import type { GpuiSystemPorts } from '../management/servers-port.js';
import type { GpuiPlatform } from '../platform.js';
import type { HomeRoute } from '../shell.js';
import type { DeviceControl } from './cards.js';
import { roomIcon } from './navigation.js';
import { Statistics, type StatisticsRequest } from './history.js';
import { SettingsView, type HomeSessionStatusInfo } from './settings-view.js';
import { homeDashboard, type HomeDevice } from './model.js';

type HomeDashboard = ReturnType<typeof homeDashboard>;

function deviceCountCaption(count: number): string {
  return `${count} ${count === 1 ? 'device' : 'devices'}`;
}

function CategoryDevicesContent({
  category,
  home,
  roomIcons,
  userLightOffRef,
  renderDevices,
  onGo,
}: {
  readonly category: HomeDashboard['categories'][number];
  readonly home: HomeDashboard;
  readonly roomIcons: Readonly<Record<string, string>>;
  readonly userLightOffRef?: RefObject<Map<string, number>>;
  readonly renderDevices: (devices: readonly HomeDevice[]) => ReactNode;
  readonly onGo: (route: HomeRoute) => void;
}) {
  const onNowEnabled = category.id === 'lights';
  const getId = useCallback((item: HomeDevice) => item.id, []);
  const isActive = useCallback((item: HomeDevice) => isActiveLight(item.accessory), []);
  const isAvailable = useCallback((item: HomeDevice) => item.available, []);
  const onNow = useOnNow({
    items: category.devices,
    enabled: onNowEnabled,
    getId,
    isActive,
    isAvailable,
    userDismissedRef: userLightOffRef,
  });

  const active = onNowEnabled ? onNow.items : [];
  const retained = onNowEnabled ? onNow.retained : new Set<string>();
  const remaining = category.devices.filter((item) => !retained.has(item.id));

  if (!category.devices.length) {
    return <Text tone="muted">No devices in this category.</Text>;
  }

  const byArea = new Map<string, HomeDevice[]>();
  for (const item of remaining) {
    const key = item.accessory.areaId || 'unassigned';
    byArea.set(key, [...(byArea.get(key) ?? []), item]);
  }
  const orderedAreaIds = [
    ...home.navigationRooms.map((room) => room.id).filter((id) => byArea.has(id)),
    ...[...byArea.keys()].filter((id) => !home.navigationRooms.some((room) => room.id === id)),
  ];

  return (
    <Stack gapPx={0}>
      {onNowEnabled && active.length > 0 && (
        <Box
          motion={{
            initial: { opacity: 0 },
            animate: { opacity: 1 },
            durationMs: 220,
            ease: 'easeOut',
          }}
        >
          <RoomSection
            name="On Now"
            icon={<UiIcon name="lightbulb" size={18} />}
            caption={deviceCountCaption(active.length)}
          >
            {renderDevices(active)}
          </RoomSection>
        </Box>
      )}
      {orderedAreaIds.map((areaId) => {
        const roomDevices = byArea.get(areaId) ?? [];
        const roomInfo = home.navigationRooms.find((item) => item.id === areaId);
        return (
          <RoomSection
            key={areaId}
            name={roomInfo?.name ?? 'Unassigned'}
            icon={
              roomInfo ? (
                <UiIcon name={roomIcon(roomInfo.name, roomIcons[roomInfo.id])} size={18} />
              ) : (
                <UiIcon name="layout-grid" size={18} />
              )
            }
            caption={deviceCountCaption(roomDevices.length)}
            onOpen={roomInfo ? () => onGo(`room:${roomInfo.id}`) : undefined}
          >
            {renderDevices(roomDevices)}
          </RoomSection>
        );
      })}
    </Stack>
  );
}

export function HomeRouteContent({
  route,
  home,
  snapshot,
  preferences,
  category,
  room,
  columns = 3,
  userLightOffRef,
  demo,
  disabled,
  canFavorite,
  registry,
  management,
  system,
  remotes,
  statistics,
  sessionMeta,
  alertsNotices = [],
  alertsError,
  fetchCameraSnapshot,
  onDismissNotice,
  onReviewNotice,
  onOpenEntity,
  onOpenCamera,
  onGo,
  onControl,
  onApplySceneEntities,
  onSaved,
  integrationsRefreshSignal,
  onAddDevice,
  onTheme,
  onGrouping,
  onPreferencesPatch,
  onResetLightGroups,
  onToggleDemo,
  onConnect,
  onDisconnect,
  openExternal,
  openPaths,
  onCopyText,
  onServerSidebarChange,
  renderDevices,
  renderScenes,
  renderCameras,
}: {
  route: HomeRoute;
  home: HomeDashboard;
  snapshot: Snapshot;
  preferences: Preferences;
  category?: HomeDashboard['categories'][number];
  room?: HomeDashboard['navigationRooms'][number];
  columns?: number;
  userLightOffRef?: RefObject<Map<string, number>>;
  demo?: boolean;
  disabled: boolean;
  canFavorite: boolean;
  registry?: Pick<
    RegistryController,
    'saveRoom' | 'deleteRoom' | 'moveDevices' | 'updateDevice' | 'updateEntity'
  >;
  management?: ManagementPort;
  system?: GpuiSystemPorts;
  remotes?: RemotesPort;
  statistics?: StatisticsRequest;
  sessionMeta?: HomeSessionStatusInfo;
  alertsNotices?: readonly PortableHomeNotice[];
  alertsError?: string;
  fetchCameraSnapshot?: (id: string) => Promise<string | null>;
  onDismissNotice?: (notificationId: string) => void;
  onReviewNotice?: (notice: PortableHomeNotice) => void;
  onOpenEntity?: (entityId: string) => void;
  onOpenCamera?: (id: string) => void;
  onGo: (route: HomeRoute) => void;
  onControl: DeviceControl;
  onApplySceneEntities?: (entities: Record<string, unknown>) => Promise<void>;
  onSaved?: () => void;
  integrationsRefreshSignal?: number;
  onAddDevice?: (request?: GpuiAddDeviceRequest) => void;
  onTheme: (theme: Preferences['theme']) => void;
  onGrouping: (enabled: boolean) => void;
  onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  onResetLightGroups?: () => void;
  onToggleDemo?: (enabled: boolean) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
  openExternal?: (url: string) => Promise<void>;
  openPaths?: GpuiPlatform['openPaths'];
  onCopyText?: (text: string) => void;
  onServerSidebarChange?: (context: SidebarContextualNav | undefined) => void;
  renderDevices: (devices: readonly HomeDevice[]) => ReactNode;
  renderScenes: (
    scenes: readonly HassEntity[],
    showAccessoryCount?: boolean,
    horizontal?: boolean,
  ) => ReactNode;
  renderCameras: (cameras: typeof home.cameras) => ReactNode;
}): ReactNode {
  const roomIcons = mergeRoomIcons(snapshot.areas, preferences.roomIcons);
  if (category) {
    return (
      <CategoryDevicesContent
        key={category.id}
        category={category}
        home={home}
        roomIcons={roomIcons}
        userLightOffRef={userLightOffRef}
        renderDevices={renderDevices}
        onGo={onGo}
      />
    );
  }
  if (room) {
    return (
      <GpuiRoomDetailView
        key={room.id}
        roomId={room.id}
        snapshot={snapshot}
        home={home}
        renderDevices={renderDevices}
        renderCameras={renderCameras}
        renderScenes={renderScenes}
        onGo={onGo}
      />
    );
  }
  switch (route) {
    case 'cameras':
      return home.allCameras.length > 0 ? (
        <Stack gapPx={12}>{renderCameras(home.allCameras)}</Stack>
      ) : (
        <Text tone="muted">No cameras in this home.</Text>
      );
    case 'scenes':
      return (
        <GpuiScenesView
          snapshot={snapshot}
          scenes={home.sceneGroups.flatMap((g) => g.items)}
          home={home}
          demo={demo}
          management={management}
          openPaths={openPaths}
          renderScenes={renderScenes}
          onApplyScene={(sceneId) => onControl(sceneId, 'run')}
          onApplySceneEntities={onApplySceneEntities}
          onSaved={onSaved}
        />
      );
    case 'remotes':
      return remotes ? <RemotesWorkspace port={remotes} /> : null;
    case 'favorites':
      return renderDevices(home.favorites);
    case 'rooms':
      return (
        <GpuiRoomsView
          snapshot={snapshot}
          preferences={preferences}
          columns={columns}
          registry={registry}
          onPreferencesPatch={onPreferencesPatch}
          onOpenRoom={(id) => onGo(`room:${id}`)}
          onOpenDevices={() => onGo('devices')}
        />
      );
    case 'devices':
      return (
        <GpuiDevicesInventoryView
          snapshot={snapshot}
          home={home}
          registry={registry}
          onOpenEntity={onOpenEntity}
          onSaved={onSaved}
        />
      );
    case 'integrations':
      return (
        <GpuiIntegrationsView
          snapshot={snapshot}
          home={home}
          columns={columns}
          demo={demo}
          management={management}
          requestRpc={system?.requestRpc}
          refreshSignal={integrationsRefreshSignal}
          openExternal={openExternal}
          openPaths={openPaths}
          onOpenEntity={onOpenEntity}
          onAddDevice={onAddDevice}
          onSaved={onSaved}
        />
      );
    case 'addons':
      return (
        <GpuiAppsView
          snapshot={snapshot}
          columns={columns}
          demo={demo}
          sessionKind={system?.sessionKind}
          management={management}
          requestRpc={system?.requestRpc}
          openExternal={openExternal}
          onSaved={onSaved}
        />
      );
    case 'servers':
      return (
        <GpuiServersView
          snapshot={snapshot}
          preferences={preferences}
          columns={columns}
          demo={demo}
          system={system}
          onCopyText={onCopyText}
          onSaved={onSaved}
          onPreferencesPatch={onPreferencesPatch}
          onGo={onGo}
          onContextualSidebarChange={onServerSidebarChange}
        />
      );
    case 'hidden':
      return (
        <GpuiHiddenView
          snapshot={snapshot}
          preferences={preferences}
          home={home}
          demo={demo}
          fetchCameraSnapshot={fetchCameraSnapshot}
          renderDevices={renderDevices}
          renderScenes={renderScenes}
          onOpenCamera={(id) => onOpenCamera?.(id)}
          onPreferencesPatch={onPreferencesPatch}
        />
      );
    case 'automations':
      return (
        <GpuiAutomationsView
          snapshot={snapshot}
          automations={home.automations}
          columns={columns}
          demo={demo}
          disabled={disabled}
          management={management}
          openPaths={openPaths}
          onControl={onControl}
          onApplySceneEntities={onApplySceneEntities}
          onSaved={onSaved}
        />
      );
    case 'settings':
      return (
        <SettingsView
          demo={Boolean(demo)}
          homeName={snapshot.config.location_name}
          versionText={
            typeof snapshot.config.version === 'string' ? snapshot.config.version : undefined
          }
          preferences={preferences}
          disabled={disabled}
          canEditPreferences={canFavorite}
          sessionMeta={sessionMeta}
          management={management}
          sessionKind={system?.sessionKind}
          onToggleDemo={onToggleDemo}
          onConnect={onConnect}
          onDisconnect={onDisconnect}
          onTheme={onTheme}
          onGrouping={onGrouping}
          onPreferencesPatch={onPreferencesPatch}
          onResetLightGroups={onResetLightGroups}
          onNavigate={onGo}
        />
      );
    case 'statistics':
      return <Statistics request={statistics} />;
    case 'attention': {
      const attentionItems: readonly PortableAttentionItem[] = home.attention;
      return (
        <AttentionFeed
          notices={alertsNotices}
          attention={attentionItems}
          error={alertsError}
          onDismissNotice={onDismissNotice}
          onReviewNotice={onReviewNotice}
          onOpenEntity={onOpenEntity}
        />
      );
    }
    default:
      return (
        <HomeSections
          cameraCount={home.cameras.length}
          onCameras={() => onGo('cameras')}
          cameras={
            home.cameras.length ? (
              renderCameras(home.cameras)
            ) : (
              <Text tone="muted">No cameras on Home</Text>
            )
          }
          scenes={home.homeScenes.length ? renderScenes(home.homeScenes, false, true) : undefined}
          onScenes={() => onGo('scenes')}
          quick={
            home.quick.cards.length
              ? {
                  title: home.quick.usingFavorites ? 'Quick controls' : 'At your fingertips',
                  subtitle: home.quick.usingFavorites
                    ? 'Pinned for one-tap access.'
                    : demo
                      ? 'Ranked by the changes you make here.'
                      : 'The controls you reach for most.',
                  action: 'Favorites',
                  onAction: () => onGo('favorites'),
                  content: renderDevices(home.quick.cards),
                }
              : undefined
          }
          attention={
            alertsNotices.length + home.homeAttention.length > 0 && (
              <AttentionBanner
                titles={[
                  ...alertsNotices.map((item) => item.title),
                  ...home.homeAttention.map((item) => item.title),
                ].slice(0, 2)}
                count={alertsNotices.length + home.homeAttention.length}
                onOpen={() => onGo('attention')}
                portable
              />
            )
          }
          rooms={home.rooms.map((item) => (
            <RoomSection
              key={item.id}
              name={item.name}
              icon={<UiIcon name={roomIcon(item.name, roomIcons[item.id])} size={18} />}
              caption={`${item.devices.length} devices`}
              onOpen={() => onGo(`room:${item.id}`)}
            >
              {renderDevices(item.devices)}
            </RoomSection>
          ))}
          portable
        />
      );
  }
}
