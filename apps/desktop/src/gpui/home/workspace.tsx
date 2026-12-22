/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useMemo, type ReactNode } from 'react';
import { useWindowSize, type KeyEvent } from '@kgx/react';
import type { CameraClientApi } from '@haus/client/camera';
import {
  ClientHomeWorkspace,
  type ClientHostBridgeContext,
  type ClientPlatformPort,
} from '@haus/client/home';
import type { CapabilityManifest } from '@haus/core/capabilities';
import type { Preferences } from '@haus/core/preferences';
import type { AlertsTransport, CameraPreviewSnapshot, ManagementPort } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import type { RegistryController } from '@haus/ha/ui/registry';
import type { DeviceControl } from '@haus/ha/view/home/actions';
import { homeTouchBarModel } from '@kgx/touchbar';
import type {
  BrandIconPort,
  HomeRoute,
  HomeSessionStatusInfo,
  StatisticsRequest,
} from '@haus/ui/components';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { useTouchBar } from '@kgx/touchbar/react';
import desktopPackage from '../../../package.json' with { type: 'json' };
import { encodeHomeKitQr } from '@haus/client/qr';
import type { HostCameraStreams } from '@haus/host/camera/streams';
import { logIpcError } from '@haus/host/logging/logger';
import type { HostSystemPorts } from '@haus/host/runtime/servers-port';
import type { SidebarBackdrop } from '@kgx/platform-materials';
import { demoCameraPreviewSrc } from '../camera/preview-image.js';
import { usePrewarmCameras } from '../camera/prewarm.js';
import { GpuiServersView } from '../management/servers.js';
import { GpuiMediaCategoryBanner, GpuiUniversalMediaView } from '../media/view.js';
import { createNodeTextFilePicker, type GpuiPlatform } from '../platform.js';
import { useGpuiBrandIconPort } from './device-icon.js';

declare global {
  var hausGpuiRoute: HomeRoute | undefined;
}

export interface HomeWorkspaceProps {
  snapshot: Snapshot;
  preferences: Preferences;
  systemTheme?: 'light' | 'dark';
  reducedTransparency?: boolean;
  platform?: Pick<
    GpuiPlatform,
    | 'haptics'
    | 'clipboard'
    | 'showContextMenu'
    | 'openExternal'
    | 'openPaths'
    | 'toggleFullscreen'
    | 'isFullscreen'
    | 'windowControls'
  >;
  animateEntrance?: boolean;
  alertsTransport?: AlertsTransport;
  management?: ManagementPort;
  system?: HostSystemPorts;
  brandIcons?: BrandIconPort;
  subscribeKeyDown?: (listener: (event: KeyEvent) => void) => () => void;
  sidebar?: SidebarBackdrop;
  streaming?: { hub: string; streams: HostCameraStreams };
  cameraApi?: CameraClientApi;
  demo?: boolean;
  disabled?: boolean;
  canFavorite?: boolean;
  registry?: Pick<
    RegistryController,
    'saveRoom' | 'deleteRoom' | 'moveDevices' | 'updateDevice' | 'updateEntity'
  >;
  statistics?: StatisticsRequest;
  fetchCameraSnapshot?: (id: string, cachedOnly?: boolean) => Promise<CameraPreviewSnapshot | null>;
  onApplySceneEntities?: (entities: Record<string, unknown>) => Promise<void>;
  sessionMeta?: HomeSessionStatusInfo;
  capabilities?: CapabilityManifest;
  notice?: ReactNode;
  onControl: DeviceControl;
  onFavorite: (id: string, favorite: boolean) => void;
  onTheme: (theme: Preferences['theme']) => void;
  onGrouping: (enabled: boolean) => void;
  onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  onResetLightGroups?: () => void;
  onToggleDemo?: (enabled: boolean) => void;
  onManage?: (url: string) => void;
  onConnect?: () => void;
  onRefresh?: () => void;
  onDisconnect?: () => void;
}

function GpuiWorkspaceHostBridge({
  ctx,
  streaming,
  demo,
}: {
  readonly ctx: ClientHostBridgeContext;
  readonly streaming?: HomeWorkspaceProps['streaming'];
  readonly demo?: boolean;
}) {
  usePrewarmCameras(streaming, ctx.home.allCameras, demo);
  useTouchBar(homeTouchBarModel(ctx.heading, ctx.route), (id) => {
    if (id === 'search') ctx.openSearch();
    else if (id === 'home' || id === 'rooms' || id === 'scenes') ctx.go(id);
  });
  return null;
}

export function HomeWorkspace(props: HomeWorkspaceProps) {
  const { width, height } = useWindowSize();
  const systemTheme = props.systemTheme ?? 'dark';
  const dark =
    (props.preferences.theme === 'system' ? systemTheme : props.preferences.theme) === 'dark';
  const resolvedBrandIcons = useGpuiBrandIconPort(props.brandIcons, props.preferences, dark);

  const clientPlatform = useMemo<ClientPlatformPort | undefined>(() => {
    const isMac = process.platform === 'darwin';
    const openPaths = props.platform?.openPaths;
    return {
      ...props.platform,
      trafficLights: isMac,
      preferNativeContextMenu: isMac,
      pickTextFile: openPaths ? createNodeTextFilePicker(openPaths) : undefined,
    };
  }, [props.platform]);

  const handleRouteChange = useCallback((next: HomeRoute) => {
    globalThis.hausGpuiRoute = next;
  }, []);

  const renderHostBridge = useCallback(
    (ctx: ClientHostBridgeContext) => (
      <GpuiWorkspaceHostBridge ctx={ctx} streaming={props.streaming} demo={props.demo} />
    ),
    [props.demo, props.streaming],
  );

  return (
    <ClientHomeWorkspace
      snapshot={props.snapshot}
      preferences={props.preferences}
      viewportSize={{ width, height }}
      contentHost={HAUS_CONTENT_HOST}
      rendererName="GPUIX Native"
      appVersion={desktopPackage.version}
      initialRoute={globalThis.hausGpuiRoute ?? 'home'}
      onRouteChange={handleRouteChange}
      systemTheme={systemTheme}
      reducedTransparency={props.reducedTransparency}
      platform={clientPlatform}
      animateEntrance={props.animateEntrance}
      alertsTransport={props.alertsTransport}
      management={props.management}
      sessionKind={props.system?.sessionKind}
      capabilities={props.capabilities}
      requestRpc={props.system?.requestRpc}
      brandIcons={resolvedBrandIcons}
      subscribeKeyDown={props.subscribeKeyDown}
      sidebar={props.sidebar}
      streaming={props.streaming}
      cameraApi={props.cameraApi}
      demoPreviewSrc={demoCameraPreviewSrc}
      encodeQr={encodeHomeKitQr}
      demo={props.demo}
      disabled={props.disabled}
      canFavorite={props.canFavorite}
      registry={props.registry}
      statistics={props.statistics}
      fetchCameraSnapshot={props.fetchCameraSnapshot}
      onApplySceneEntities={props.onApplySceneEntities}
      sessionMeta={props.sessionMeta}
      notice={props.notice}
      onLogError={logIpcError}
      renderHostBridge={renderHostBridge}
      renderAudioWorkspace={({ onGo, onControl }) => (
        <GpuiUniversalMediaView
          snapshot={props.snapshot}
          preferences={props.preferences}
          management={props.management}
          onControl={onControl}
          onPreferencesPatch={props.onPreferencesPatch}
          onGo={onGo}
        />
      )}
      renderMediaCategoryBanner={({ onGo, onControl }) => (
        <GpuiMediaCategoryBanner
          snapshot={props.snapshot}
          preferences={props.preferences}
          management={props.management}
          onControl={onControl}
          onPreferencesPatch={props.onPreferencesPatch}
          onGo={onGo}
        />
      )}
      renderServers={({ columns, copyText, onGo, onContextualSidebarChange }) => (
        <GpuiServersView
          snapshot={props.snapshot}
          preferences={props.preferences}
          columns={columns}
          demo={props.demo}
          system={props.system}
          onCopyText={copyText}
          onSaved={props.onRefresh}
          onPreferencesPatch={props.onPreferencesPatch}
          onGo={onGo}
          onContextualSidebarChange={onContextualSidebarChange}
        />
      )}
      onControl={props.onControl}
      onFavorite={props.onFavorite}
      onTheme={props.onTheme}
      onGrouping={props.onGrouping}
      onPreferencesPatch={props.onPreferencesPatch}
      onResetLightGroups={props.onResetLightGroups}
      onToggleDemo={props.onToggleDemo}
      onManage={props.onManage}
      onConnect={props.onConnect}
      onRefresh={props.onRefresh}
      onDisconnect={props.onDisconnect}
    />
  );
}
