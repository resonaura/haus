/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  createCameraClientApi,
  usePrewarmCameras,
  type CameraModalVideoProps,
} from '@haus/client/camera';
import {
  ClientHomeWorkspace,
  useDemoHomeState,
  type ClientHostBridgeContext,
  type ClientPlatformPort,
  type WorkspaceKeyEvent,
} from '@haus/client/home';
import { ConnectedServersView } from '@haus/client/management';
import { ConnectedMediaCategoryBanner, ConnectedUniversalMediaView } from '@haus/client/media';
import { encodeHomeKitQr, encodeQrPayload } from '@haus/client/qr';
import { resolveDemoSceneKey } from '@haus/core/transport';
import type { HomeSessionStatusInfo } from '@haus/ui/components';
import { HAUS_DOM_HOST } from '@haus/ui/web';
import { KgxUiProvider, Text } from '@kgx/ui';
import webPackage from '../package.json' with { type: 'json' };
import { WebCameraVideo } from './components/camera-video.js';
import { WebPairingGate } from './components/pairing-gate.js';
import { WebHubRuntime } from './hub/runtime.js';

function demoPreviewImageUrl(demoScene: string | undefined, index = 0): string {
  const key = resolveDemoSceneKey(demoScene, index);
  return `/images/${key}.jpg`;
}

function useViewportSize(): { readonly width: number; readonly height: number } {
  const [size, setSize] = useState(() => ({
    width: window.innerWidth || 1280,
    height: window.innerHeight || 820,
  }));
  useEffect(() => {
    const onResize = () =>
      setSize({ width: window.innerWidth || 1280, height: window.innerHeight || 820 });
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

function useSystemColorScheme(): 'light' | 'dark' {
  const [scheme, setScheme] = useState<'light' | 'dark'>(() =>
    window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
  );
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: light)');
    if (!media) return;
    const onChange = () => setScheme(media.matches ? 'light' : 'dark');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return scheme;
}

function subscribeWindowKeyDown(listener: (event: WorkspaceKeyEvent) => void): () => void {
  const handler = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    // Events originating inside #root already bubble through ClientHomeWorkspace's Box onKeyDown.
    const root = document.getElementById('root');
    if (root && event.target instanceof Node && root.contains(event.target)) return;
    listener({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      preventDefault: () => event.preventDefault(),
    });
  };
  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}

function createWebPlatformPort(): ClientPlatformPort {
  return {
    windowControls: 'none',
    trafficLights: false,
    preferNativeContextMenu: false,
    openExternal: async (url) => {
      try {
        const parsed = new URL(url, window.location.origin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
        }
      } catch {
        // Ignore invalid external URLs
      }
    },
    clipboard: {
      readText: async () => (navigator.clipboard?.readText ? navigator.clipboard.readText() : ''),
      writeText: async (text) => {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      },
    },
  };
}

function renderWebCameraVideo(video: CameraModalVideoProps) {
  return <WebCameraVideo {...video} />;
}

function WebHostBridge({
  ctx,
  runtime,
  hub,
  demo,
}: {
  readonly ctx: ClientHostBridgeContext;
  readonly runtime?: WebHubRuntime;
  readonly hub?: string;
  readonly demo?: boolean;
}) {
  const streaming = useMemo(
    () => (runtime && hub ? { hub, streams: runtime.streams } : undefined),
    [runtime, hub],
  );
  usePrewarmCameras(streaming, ctx.home.allCameras, demo);
  return null;
}

function WebDemoWorkspace({
  viewportSize,
  platform,
  systemTheme,
  sessionMeta,
  onConnect,
  onDisconnect,
  onToggleDemo,
}: {
  readonly viewportSize: { readonly width: number; readonly height: number };
  readonly platform: ClientPlatformPort;
  readonly systemTheme: 'light' | 'dark';
  readonly sessionMeta?: HomeSessionStatusInfo;
  readonly onConnect?: () => void;
  readonly onDisconnect?: () => void;
  readonly onToggleDemo?: (enabled: boolean) => void;
}) {
  const demo = useDemoHomeState();
  return (
    <ClientHomeWorkspace
      host={HAUS_DOM_HOST}
      {...demo}
      viewportSize={viewportSize}
      rendererName="Web"
      appVersion={webPackage.version}
      systemTheme={systemTheme}
      platform={platform}
      subscribeKeyDown={subscribeWindowKeyDown}
      demoPreviewSrc={demoPreviewImageUrl}
      encodeQr={encodeHomeKitQr}
      renderCameraVideo={renderWebCameraVideo}
      demo
      canFavorite
      sessionMeta={sessionMeta}
      onConnect={onConnect}
      onDisconnect={onDisconnect}
      onToggleDemo={onToggleDemo}
      renderHostBridge={(ctx) => <WebHostBridge ctx={ctx} demo />}
      renderAudioWorkspace={({ onGo, onControl }) => (
        <ConnectedUniversalMediaView
          snapshot={demo.snapshot}
          preferences={demo.preferences}
          encodeQr={encodeQrPayload}
          onControl={onControl}
          onPreferencesPatch={demo.onPreferencesPatch}
          onGo={onGo}
        />
      )}
      renderMediaCategoryBanner={({ onGo, onControl }) => (
        <ConnectedMediaCategoryBanner
          snapshot={demo.snapshot}
          preferences={demo.preferences}
          encodeQr={encodeQrPayload}
          onControl={onControl}
          onPreferencesPatch={demo.onPreferencesPatch}
          onGo={onGo}
        />
      )}
      renderServers={({ columns, copyText, onGo, onContextualSidebarChange }) => (
        <ConnectedServersView
          snapshot={demo.snapshot}
          preferences={demo.preferences}
          columns={columns}
          demo
          onCopyText={copyText}
          onPreferencesPatch={demo.onPreferencesPatch}
          onGo={onGo}
          onContextualSidebarChange={onContextualSidebarChange}
        />
      )}
    />
  );
}

export function WebApp() {
  const viewportSize = useViewportSize();
  const systemTheme = useSystemColorScheme();
  const platform = useMemo(() => createWebPlatformPort(), []);
  const runtime = useMemo(() => new WebHubRuntime(), []);
  const state = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot);

  const [showDemo, setShowDemo] = useState(
    () => new URLSearchParams(window.location.search).get('demo') === '1',
  );

  useEffect(() => {
    void runtime.start();
    return () => runtime.dispose();
  }, [runtime]);

  const effectiveDark =
    (state.preferences.theme === 'system' ? systemTheme : state.preferences.theme) === 'dark';

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveDark ? 'dark' : 'light';
  }, [effectiveDark]);

  useEffect(() => {
    const titleName = state.hub?.homeName ?? state.hub?.name;
    document.title = titleName ? `${titleName} — Haus` : 'Haus';
  }, [state.hub?.homeName, state.hub?.name]);

  const hubOrigin = window.location.origin;
  const streaming = useMemo(
    () =>
      state.session && !state.offline ? { hub: hubOrigin, streams: runtime.streams } : undefined,
    [hubOrigin, runtime, state.offline, state.session],
  );
  const cameraApi = useMemo(
    () =>
      state.session
        ? createCameraClientApi(runtime.createCameraViewer, hubOrigin, {
            encodeQr: encodeQrPayload,
          })
        : undefined,
    [hubOrigin, runtime, state.session],
  );
  useEffect(() => () => cameraApi?.clear(), [cameraApi]);

  const handleExploreDemo = useCallback(() => setShowDemo(true), []);
  const handleExitDemo = useCallback(() => setShowDemo(false), []);
  const handleDisconnect = useCallback(() => {
    setShowDemo(false);
    void runtime.logout();
  }, [runtime]);
  const handleRefresh = useCallback(() => void runtime.refreshLiveHome(), [runtime]);

  const sessionMeta = useMemo<HomeSessionStatusInfo | undefined>(() => {
    if (!state.session) return undefined;
    return {
      hasSession: true,
      url: hubOrigin,
      kind: 'haus-hub',
      statusText: showDemo
        ? 'Demo mode (live home paused)'
        : state.offline
          ? 'Reconnecting'
          : 'Connected (browser session)',
      syncStatus: state.preferenceStatus,
      securityTier: state.transport.secure ? 'trusted-lan' : 'local-only',
      transport: state.transport.secure ? 'HTTPS · HttpOnly cookie' : 'HTTP · HttpOnly cookie',
    };
  }, [
    hubOrigin,
    showDemo,
    state.offline,
    state.preferenceStatus,
    state.session,
    state.transport.secure,
  ]);

  if (showDemo) {
    return (
      <WebDemoWorkspace
        viewportSize={viewportSize}
        platform={platform}
        systemTheme={systemTheme}
        sessionMeta={sessionMeta}
        onConnect={handleExitDemo}
        onDisconnect={state.session ? handleDisconnect : undefined}
        onToggleDemo={setShowDemo}
      />
    );
  }

  if (state.phase === 'ready' && state.session && state.snapshot) {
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
      </>
    );

    return (
      <ClientHomeWorkspace
        host={HAUS_DOM_HOST}
        key={state.session.sessionId}
        snapshot={state.snapshot}
        preferences={state.preferences}
        viewportSize={viewportSize}
        rendererName="Web"
        appVersion={webPackage.version}
        systemTheme={systemTheme}
        platform={platform}
        subscribeKeyDown={subscribeWindowKeyDown}
        registry={runtime.registry}
        statistics={runtime.readStatistics}
        fetchCameraSnapshot={runtime.readCameraSnapshot}
        management={runtime.managementPort}
        sessionKind="haus-hub"
        requestRpc={runtime.requestRpc}
        serversPort={runtime.serversPort}
        brandIcons={runtime.brandIcons}
        onApplySceneEntities={runtime.applySceneEntities}
        alertsTransport={runtime.alertsTransport}
        streaming={streaming}
        cameraApi={cameraApi}
        demoPreviewSrc={demoPreviewImageUrl}
        encodeQr={encodeHomeKitQr}
        renderCameraVideo={renderWebCameraVideo}
        disabled={state.busy || state.offline}
        canFavorite={!state.busy && !state.offline && state.preferenceStatus === 'synced'}
        sessionMeta={sessionMeta}
        notice={notice}
        onControl={(target, intent, value) => void runtime.controlDevice(target, intent, value)}
        onFavorite={runtime.setFavorite}
        onTheme={runtime.setTheme}
        onGrouping={runtime.setLightGrouping}
        onPreferencesPatch={runtime.savePreferences}
        onResetLightGroups={runtime.resetSeparatedLightGroups}
        onToggleDemo={setShowDemo}
        onRefresh={handleRefresh}
        onDisconnect={handleDisconnect}
        renderHostBridge={(ctx) => (
          <WebHostBridge ctx={ctx} runtime={runtime} hub={streaming?.hub} />
        )}
        renderAudioWorkspace={({ onGo, onControl }) => (
          <ConnectedUniversalMediaView
            snapshot={state.snapshot!}
            preferences={state.preferences}
            management={runtime.managementPort}
            encodeQr={encodeQrPayload}
            onControl={onControl}
            onPreferencesPatch={runtime.savePreferences}
            onGo={onGo}
          />
        )}
        renderMediaCategoryBanner={({ onGo, onControl }) => (
          <ConnectedMediaCategoryBanner
            snapshot={state.snapshot!}
            preferences={state.preferences}
            management={runtime.managementPort}
            encodeQr={encodeQrPayload}
            onControl={onControl}
            onPreferencesPatch={runtime.savePreferences}
            onGo={onGo}
          />
        )}
        renderServers={({ columns, copyText, onGo, onContextualSidebarChange }) => (
          <ConnectedServersView
            snapshot={state.snapshot!}
            preferences={state.preferences}
            columns={columns}
            serversPort={runtime.serversPort}
            onCopyText={copyText}
            onSaved={handleRefresh}
            onPreferencesPatch={runtime.savePreferences}
            onGo={onGo}
            onContextualSidebarChange={onContextualSidebarChange}
          />
        )}
      />
    );
  }

  return (
    <KgxUiProvider
      host={HAUS_DOM_HOST}
      mode={effectiveDark ? 'dark' : 'light'}
      liquidGlass={state.preferences.liquidGlass}
      viewportWidth={viewportSize.width}
      viewportHeight={viewportSize.height}
    >
      <WebPairingGate
        state={state}
        onRequestPairing={(label) => void runtime.startPairing(label)}
        onCompletePairing={(code, label) => void runtime.completePairing(code, label)}
        onCancelPairing={() => void runtime.cancelPairing()}
        onRetryStatus={() => void runtime.start()}
        onExploreDemo={handleExploreDemo}
      />
    </KgxUiProvider>
  );
}
