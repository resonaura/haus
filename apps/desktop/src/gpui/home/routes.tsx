import type { CameraPreviewSnapshot } from '../../shared/camera.js';
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { type ReactNode, type RefObject } from 'react';
import { type DeviceControl, type HomeDashboard, type HomeDevice } from '@haus/client/home';
import {
  ConnectedAutomationsView,
  ConnectedDevicesInventoryView,
  ConnectedHiddenView,
  ConnectedIntegrationsView,
  ConnectedRoomDetailView,
  ConnectedRoomsView,
  ConnectedScenesView,
  type AddDeviceRequest,
} from '@haus/client/management';
import type { RemotesPort } from '@haus/core/remote';
import { mergeRoomIcons, type ManagementPort } from '@haus/core/transport';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import type { RegistryController } from '@haus/ha/ui/registry';
import type { Preferences } from '@haus/ha/view/preferences';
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
  type HomeRoute,
  type HomeSessionStatusInfo,
  type PortableAttentionItem,
  type PortableHomeNotice,
  type SidebarContextualNav,
  type StatisticsRequest,
} from '@haus/ui/components';
import { Stack, Text } from '@haus/ui/primitives';
import desktopPackage from '../../../package.json' with { type: 'json' };
import { encodeHomeKitQr } from '../../shared/qr.js';
import { GpuiServersView } from '../management/servers.js';
import type { GpuiSystemPorts } from '../management/servers-port.js';
import { CategoryDevicesContent } from '../media/category-devices.js';
import { GpuiUniversalMediaView } from '../media/view.js';
import { createNodeTextFilePicker, type GpuiPlatform } from '../platform.js';
import { LiveCameraThumbnail } from './cameras.js';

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
  fetchCameraSnapshot?: (id: string, cachedOnly?: boolean) => Promise<CameraPreviewSnapshot | null>;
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
        snapshot={snapshot}
        preferences={preferences}
        management={management}
        roomIcons={roomIcons}
        userLightOffRef={userLightOffRef}
        renderDevices={renderDevices}
        onControl={onControl}
        onPreferencesPatch={onPreferencesPatch}
        onGo={onGo}
      />
    );
  }
  const pickTextFile = openPaths ? createNodeTextFilePicker(openPaths) : undefined;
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
  switch (route) {
    case 'audio':
      return (
        <GpuiUniversalMediaView
          snapshot={snapshot}
          preferences={preferences}
          management={management}
          onControl={onControl}
          onPreferencesPatch={onPreferencesPatch}
          onGo={onGo}
        />
      );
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
      return renderDevices(home.favorites);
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
          requestRpc={system?.requestRpc}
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
        <ConnectedHiddenView
          snapshot={snapshot}
          preferences={preferences}
          home={home}
          renderDevices={renderDevices}
          renderScenes={renderScenes}
          renderCameraPreview={(camera, index) => (
            <LiveCameraThumbnail
              cameraId={camera.id}
              name={camera.name}
              demo={demo}
              demoScene={camera.demoScene}
              index={index}
              fetchSnapshot={fetchCameraSnapshot}
            />
          )}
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
          appVersion={desktopPackage.version}
          preferences={preferences}
          disabled={disabled}
          canEditPreferences={canFavorite}
          sessionMeta={sessionMeta}
          management={management}
          sessionKind={system?.sessionKind}
          encodeQr={encodeHomeKitQr}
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
