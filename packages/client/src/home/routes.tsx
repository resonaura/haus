/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode, RefObject } from 'react';
import type { Preferences } from '@haus/core/preferences';
import type { RemotesPort } from '@haus/core/remote';
import { mergeRoomIcons, type ManagementPort, type RpcRequest } from '@haus/core/transport';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import type { RegistryController } from '@haus/ha/ui/registry';
import {
  AttentionBanner,
  AttentionFeed,
  ConnectedAppsView,
  ConnectedSettingsView,
  HomeSections,
  RemotesWorkspace,
  RoomSection,
  StatisticsWorkspaceView,
  UiIcon,
  roomIcon,
  type HomeKitBridgeQrSvg,
  type HomeRoute,
  type HomeSessionStatusInfo,
  type PickTextFileFn,
  type PortableAttentionItem,
  type PortableHomeNotice,
  type StatisticsRequest,
} from '@haus/ui/components';
import { Stack, Text } from '@kgx/ui';
import { ConnectedAutomationsView } from '../management/automations.js';
import { ConnectedDevicesInventoryView } from '../management/devices.js';
import { ConnectedHiddenView } from '../management/hidden.js';
import { ConnectedIntegrationsView } from '../management/integrations.js';
import { ConnectedRoomDetailView } from '../management/room-detail.js';
import { ConnectedRoomsView } from '../management/rooms.js';
import { ConnectedScenesView } from '../management/scenes.js';
import type { AddDeviceRequest } from '../management/add-device.js';
import { CategoryDevicesContent } from '../media/category-devices.js';
import type { DeviceControl } from '@haus/ha/view/home/actions';
import type { HomeDashboard, HomeDevice } from './model.js';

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
  sessionKind,
  requestRpc,
  remotes,
  statistics,
  sessionMeta,
  appVersion,
  encodeQr,
  alertsNotices = [],
  alertsError,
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
  pickTextFile,
  renderDevices,
  renderScenes,
  renderCameras,
  renderHiddenCameraPreview,
  renderAudioWorkspace,
  renderMediaCategoryBanner,
  renderServers,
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
  sessionKind?: 'haus-hub' | 'home-assistant';
  requestRpc?: RpcRequest;
  remotes?: RemotesPort;
  statistics?: StatisticsRequest;
  sessionMeta?: HomeSessionStatusInfo;
  appVersion?: string;
  encodeQr?: (setupUri: string) => HomeKitBridgeQrSvg | undefined;
  alertsNotices?: readonly PortableHomeNotice[];
  alertsError?: string;
  onDismissNotice?: (notificationId: string) => void;
  onReviewNotice?: (notice: PortableHomeNotice) => void;
  onOpenEntity?: (entityId: string) => void;
  onOpenCamera?: (id: string) => void;
  onGo: (route: HomeRoute) => void;
  onControl: DeviceControl;
  onApplySceneEntities?: (entities: Record<string, unknown>) => Promise<void>;
  onSaved?: () => void;
  integrationsRefreshSignal?: number;
  onAddDevice?: (request?: AddDeviceRequest) => void;
  onTheme: (theme: Preferences['theme']) => void;
  onGrouping: (enabled: boolean) => void;
  onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  onResetLightGroups?: () => void;
  onToggleDemo?: (enabled: boolean) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
  openExternal?: (url: string) => Promise<void>;
  pickTextFile?: PickTextFileFn;
  renderDevices: (devices: readonly HomeDevice[]) => ReactNode;
  renderScenes: (
    scenes: readonly HassEntity[],
    showAccessoryCount?: boolean,
    horizontal?: boolean,
  ) => ReactNode;
  renderCameras: (cameras: HomeDashboard['cameras']) => ReactNode;
  renderHiddenCameraPreview: (
    camera: HomeDashboard['hiddenCameras'][number],
    index: number,
  ) => ReactNode;
  renderAudioWorkspace: () => ReactNode;
  renderMediaCategoryBanner?: () => ReactNode;
  renderServers: () => ReactNode;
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
        mediaHeader={category.id === 'media' ? renderMediaCategoryBanner?.() : null}
        renderDevices={renderDevices}
        onGo={onGo}
      />
    );
  }
  if (room) {
    return (
      <ConnectedRoomDetailView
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
  if (
    sessionMeta?.embedded &&
    ['audio', 'cameras', 'media', 'apps', 'servers', 'remotes', 'scripts', 'statistics'].includes(
      route,
    )
  )
    return <Text tone="muted">This feature is unavailable on this Hub.</Text>;
  switch (route) {
    case 'audio':
      return renderAudioWorkspace();
    case 'cameras':
      return home.allCameras.length > 0 ? (
        <Stack gapPx={12}>{renderCameras(home.allCameras)}</Stack>
      ) : (
        <Text tone="muted">No cameras in this home.</Text>
      );
    case 'scenes':
      return (
        <ConnectedScenesView
          snapshot={snapshot}
          scenes={home.sceneGroups.flatMap((g) => g.items)}
          home={home}
          demo={demo}
          management={management}
          pickTextFile={pickTextFile}
          renderScenes={renderScenes}
          onApplyScene={(sceneId) => onControl(sceneId, 'run')}
          onApplySceneEntities={onApplySceneEntities}
          onSaved={onSaved}
        />
      );
    case 'remotes':
      return remotes ? <RemotesWorkspace port={remotes} /> : null;
    case 'favorites':
      return home.favorites.length > 0 ? (
        renderDevices(home.favorites)
      ) : (
        <Text tone="muted">No favorites yet. Open a device and tap the heart to keep it here.</Text>
      );
    case 'rooms':
      return (
        <ConnectedRoomsView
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
        <ConnectedDevicesInventoryView
          snapshot={snapshot}
          home={home}
          registry={registry}
          onOpenEntity={onOpenEntity}
          onSaved={onSaved}
        />
      );
    case 'integrations':
      return (
        <ConnectedIntegrationsView
          snapshot={snapshot}
          home={home}
          columns={columns}
          demo={demo}
          management={management}
          requestRpc={requestRpc}
          refreshSignal={integrationsRefreshSignal}
          openExternal={openExternal}
          pickTextFile={pickTextFile}
          onOpenEntity={onOpenEntity}
          onAddDevice={onAddDevice}
          onSaved={onSaved}
        />
      );
    case 'addons':
      return (
        <ConnectedAppsView
          canManage={Boolean(demo || snapshot.user.is_admin)}
          columns={columns}
          demo={demo}
          sessionKind={sessionKind}
          management={management}
          requestRpc={requestRpc}
          openExternal={openExternal}
          onSaved={onSaved}
        />
      );
    case 'servers':
      return renderServers();
    case 'hidden':
      return (
        <ConnectedHiddenView
          snapshot={snapshot}
          preferences={preferences}
          home={home}
          renderDevices={renderDevices}
          renderScenes={renderScenes}
          renderCameraPreview={renderHiddenCameraPreview}
          onOpenCamera={(id) => onOpenCamera?.(id)}
          onPreferencesPatch={onPreferencesPatch}
        />
      );
    case 'automations':
      return (
        <ConnectedAutomationsView
          snapshot={snapshot}
          automations={home.automations}
          columns={columns}
          demo={demo}
          disabled={disabled}
          management={management}
          pickTextFile={pickTextFile}
          onControl={onControl}
          onApplySceneEntities={onApplySceneEntities}
          onSaved={onSaved}
        />
      );
    case 'settings':
      return (
        <ConnectedSettingsView
          demo={Boolean(demo)}
          homeName={snapshot.config.location_name}
          versionText={
            typeof snapshot.config.version === 'string' ? snapshot.config.version : undefined
          }
          appVersion={appVersion}
          preferences={preferences}
          disabled={disabled}
          canEditPreferences={canFavorite}
          sessionMeta={sessionMeta}
          management={management}
          sessionKind={sessionKind}
          encodeQr={encodeQr}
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
      return <StatisticsWorkspaceView request={statistics} />;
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
