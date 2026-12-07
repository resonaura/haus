/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useWindowInsets, useWindowSize, type KeyEvent } from '@gpuix/react';
import {
  HomeOnboardingFlow,
  type HomeOnboardingConnectRequest,
  type HomeSessionStatusInfo,
} from '@haus/ui/components';
import { HausUiProvider, Text } from '@haus/ui/primitives';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { createCameraClientApi } from '@haus/client/camera';
import { encodeQrPayload } from '../../shared/qr.js';
import type { SidebarBackdrop } from '../../platform/sidebar.js';
import { resolveGpuiWindowControlsPlacement } from '../../platform/window-controls.js';
import type { GpuiPlatform } from '../platform.js';
import { Preview } from '../preview.js';
import { HomeWorkspace } from './workspace.js';
import type { GpuiHomeRuntime } from './runtime.js';
import type { GpuiCameraStreams } from '../camera/stream.js';

export function LiveHome({
  runtime,
  platform,
  streams,
  sidebar,
  subscribeKeyDown,
  systemTheme = 'dark',
  reducedTransparency,
  onExploreDemo,
}: {
  runtime: GpuiHomeRuntime;
  platform: GpuiPlatform;
  streams?: GpuiCameraStreams;
  sidebar?: SidebarBackdrop;
  subscribeKeyDown?: (listener: (event: KeyEvent) => void) => () => void;
  systemTheme?: 'light' | 'dark';
  reducedTransparency?: boolean;
  onExploreDemo?: () => void;
}) {
  const state = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot);
  const { snapshot, preferences } = state;
  const { width, height } = useWindowSize();
  const { effective: safeArea } = useWindowInsets();
  const [demoOverride, setDemoOverride] = useState(false);
  const [managingConnection, setManagingConnection] = useState(false);
  const dark = (preferences.theme === 'system' ? systemTheme : preferences.theme) === 'dark';
  const showingWorkspace = Boolean(state.session && snapshot && !managingConnection);
  const animateHomeEntranceRef = useRef(!showingWorkspace);
  if (!showingWorkspace) animateHomeEntranceRef.current = true;
  const fullscreen = platform.isFullscreen?.() ?? false;
  const windowControls =
    platform.windowControls ??
    resolveGpuiWindowControlsPlacement({ platform: process.platform, fullscreen });

  useEffect(() => {
    void runtime.start();
  }, [runtime]);
  useEffect(() => {
    if (!showingWorkspace) sidebar?.update(0, dark);
  }, [dark, showingWorkspace, sidebar]);

  const hubCameraUrl = state.sessionKind === 'haus-hub' ? state.session?.url : undefined;
  const streaming = useMemo(
    () => (streams && hubCameraUrl && !state.offline ? { streams, hub: hubCameraUrl } : undefined),
    [streams, hubCameraUrl, state.offline],
  );
  const cameraApi = useMemo(
    () =>
      hubCameraUrl
        ? createCameraClientApi(runtime.createCameraViewer, hubCameraUrl, {
            encodeQr: encodeQrPayload,
          })
        : undefined,
    [runtime, hubCameraUrl],
  );
  useEffect(() => () => cameraApi?.clear(), [cameraApi]);

  const openExternal = platform.openExternal;
  const controlBlockedRef = useRef(false);
  controlBlockedRef.current = state.busy || state.offline;
  const handleControl = useCallback(
    (
      id: Parameters<typeof runtime.controlDevice>[0],
      intent: Parameters<typeof runtime.controlDevice>[1],
      value?: unknown,
    ) => {
      if (controlBlockedRef.current) return;
      void runtime.controlDevice(id, intent, value);
    },
    [runtime],
  );
  const handleFavorite = useCallback(
    (id: string, favorite: boolean) => void runtime.setFavorite(id, favorite),
    [runtime],
  );
  const handleTheme = useCallback(
    (theme: typeof preferences.theme) => void runtime.setTheme(theme),
    [runtime],
  );
  const handleGrouping = useCallback(
    (enabled: boolean) => void runtime.setLightGrouping(enabled),
    [runtime],
  );
  const handlePreferencesPatch = useCallback(
    (patch: Parameters<typeof runtime.savePreferences>[0]) => void runtime.savePreferences(patch),
    [runtime],
  );
  const handleResetLightGroups = useCallback(
    () => void runtime.resetSeparatedLightGroups(),
    [runtime],
  );
  const handleToggleDemo = useCallback((enabled: boolean) => setDemoOverride(enabled), []);
  const handleConnect = useCallback(() => setManagingConnection(true), []);
  const handleCloseManage = useCallback(() => setManagingConnection(false), []);
  const handleManage = useMemo(
    () =>
      openExternal ? (url: string) => void runtime.openDeviceAddress(url, openExternal) : undefined,
    [openExternal, runtime],
  );
  const handleRefresh = useCallback(() => void runtime.reconnect(), [runtime]);
  const handleDisconnect = useCallback(() => {
    setManagingConnection(false);
    void runtime.disconnect();
  }, [runtime]);
  const handleOnboardingScan = useCallback(
    (explicitHa: boolean) => void runtime.scan(explicitHa),
    [runtime],
  );
  const handleCancelPairing = useCallback(() => runtime.cancelPairing(), [runtime]);
  const handleOnboardingConnect = useCallback(
    async ({ address, code, explicitHa }: HomeOnboardingConnectRequest) => {
      await runtime.connect(address, code, explicitHa);
      const after = runtime.getSnapshot();
      if (after.session && after.snapshot && !after.pairingUrl && !after.error) {
        setManagingConnection(false);
      }
    },
    [runtime],
  );

  const notice = (
    <>
      {state.error && (
        <Text tone="critical" role="alert">
          {state.error}
        </Text>
      )}
      {state.offline && (
        <Text tone="secondary" role="status">
          Waiting for the Hub. Controls are paused.
        </Text>
      )}
      {state.preferenceStatus === 'offline' && !state.offline && !state.busy && state.session && (
        <Text tone="secondary" role="status">
          Could not sync Home settings.
        </Text>
      )}
    </>
  );

  if (showingWorkspace && state.session && snapshot) {
    const sessionMeta: HomeSessionStatusInfo = {
      hasSession: true,
      url: state.session.url,
      kind: state.sessionKind,
      statusText: demoOverride
        ? 'Demo mode (live home paused)'
        : state.offline
          ? 'Reconnecting'
          : 'Connected',
      syncStatus: state.preferenceStatus,
      ...(state.hubSecurity ?? state.session),
    };

    if (demoOverride) {
      return (
        <Preview
          platform={platform}
          sidebar={sidebar}
          subscribeKeyDown={subscribeKeyDown}
          systemTheme={systemTheme}
          reducedTransparency={reducedTransparency}
          animateEntrance
          sessionMeta={sessionMeta}
          onToggleDemo={handleToggleDemo}
          onConnect={handleConnect}
          onDisconnect={() => {
            setDemoOverride(false);
            handleDisconnect();
          }}
        />
      );
    }

    return (
      <HomeWorkspace
        key={state.session.url}
        snapshot={snapshot}
        registry={runtime.registry}
        statistics={runtime.readStatistics}
        fetchCameraSnapshot={runtime.readCameraSnapshot}
        management={runtime.managementPort}
        system={runtime.systemPorts}
        brandIcons={runtime.brandIcons}
        onApplySceneEntities={runtime.applySceneEntities}
        alertsTransport={runtime.alertsTransport}
        platform={platform}
        subscribeKeyDown={subscribeKeyDown}
        preferences={preferences}
        systemTheme={systemTheme}
        reducedTransparency={reducedTransparency}
        animateEntrance={animateHomeEntranceRef.current}
        sidebar={sidebar}
        streaming={streaming}
        cameraApi={cameraApi}
        disabled={state.busy || state.offline}
        canFavorite={!state.busy && !state.offline && state.preferenceStatus === 'synced'}
        sessionMeta={sessionMeta}
        notice={notice}
        onControl={handleControl}
        onFavorite={handleFavorite}
        onTheme={handleTheme}
        onGrouping={handleGrouping}
        onPreferencesPatch={handlePreferencesPatch}
        onResetLightGroups={handleResetLightGroups}
        onToggleDemo={handleToggleDemo}
        onConnect={handleConnect}
        onManage={handleManage}
        onRefresh={handleRefresh}
        onDisconnect={handleDisconnect}
      />
    );
  }

  const onboardingMode = managingConnection
    ? 'manage'
    : state.session
      ? 'session-status'
      : 'connect';
  const sessionSummary = state.session
    ? {
        name: state.session.name,
        url: state.session.url,
        kind: state.sessionKind,
      }
    : null;

  return (
    <HausUiProvider
      mode={dark ? 'dark' : 'light'}
      liquidGlass={preferences.liquidGlass}
      reducedTransparency={reducedTransparency}
      viewportWidth={width}
      viewportHeight={height}
      contentHost={GPUIX_CONTENT_HOST}
      haptics={platform.haptics}
    >
      <HomeOnboardingFlow
        mode={onboardingMode}
        servers={state.servers}
        scanning={state.scanning}
        busy={state.busy}
        offline={state.offline}
        pairingUrl={state.pairingUrl}
        error={state.error}
        notice={
          managingConnection && state.offline ? 'Waiting for the Hub. Controls are paused.' : null
        }
        session={sessionSummary}
        autoScan={Boolean(platform.openExternal)}
        windowControls={windowControls}
        fullscreen={fullscreen}
        safeArea={safeArea}
        onConnect={handleOnboardingConnect}
        onScan={handleOnboardingScan}
        onCancelPairing={handleCancelPairing}
        onReconnect={handleRefresh}
        onDisconnect={handleDisconnect}
        onManageConnection={handleConnect}
        onBack={managingConnection ? handleCloseManage : undefined}
        backLabel={snapshot ? 'Back to home' : 'Back'}
        onExploreDemo={onExploreDemo}
      />
    </HausUiProvider>
  );
}
