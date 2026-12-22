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
  formatHomeLink,
  parseHomeLink,
  useDemoHomeState,
  type ClientHostBridgeContext,
  type ClientPlatformPort,
  type WorkspaceKeyEvent,
} from '@haus/client/home';
import { ConnectedServersView } from '@haus/client/management';
import { ConnectedMediaCategoryBanner, ConnectedUniversalMediaView } from '@haus/client/media';
import { encodeHomeKitQr, encodeQrPayload } from '@haus/client/qr';
import { defaults } from '@haus/core/preferences';
import { resolveDemoSceneKey } from '@haus/core/transport';
import type { HomeRoute, HomeSessionStatusInfo } from '@haus/ui/components';
import { HAUS_DOM_HOST } from '@haus/ui/web';
import { KgxUiProvider, Text } from '@kgx/ui';
import webPackage from '../package.json' with { type: 'json' };
import { WebCameraVideo } from './components/camera-video.js';
import { WebPairingGate } from './components/pairing-gate.js';
import { isTvWindow, WebTv } from './components/tv.js';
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

/** The page is in the address, so a reload keeps it, a link opens it and Back leaves it. */
function useRouteInAddress() {
  const [route, setRoute] = useState(() => parseHomeLink(window.location.hash));
  useEffect(() => {
    const follow = () => setRoute(parseHomeLink(window.location.hash) ?? 'home');
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  const publish = useCallback((next: HomeRoute) => {
    // The list of everything exists only on narrow windows; it is not a place to link to.
    if (next !== 'menu') window.location.hash = formatHomeLink(next);
  }, []);
  return { initialRoute: route, requestedRoute: route, onRouteChange: publish };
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
  const address = useRouteInAddress();
  if (isTvWindow())
    return (
      <WebTv
        {...demo}
        disabled={false}
        viewportSize={viewportSize}
        systemTheme={systemTheme}
        sessionMeta={sessionMeta ?? DEMO_SESSION}
        version={webPackage.version}
        demoPreview={demoPreviewImageUrl}
        renderCameraVideo={renderWebCameraVideo}
        onTheme={(theme) => demo.onPreferencesPatch({ theme })}
        onRefresh={() => undefined}
        onDisconnect={() => onConnect?.()}
      />
    );
  return (
    <ClientHomeWorkspace
      {...address}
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

const DEMO_SESSION: HomeSessionStatusInfo = {
  hasSession: false,
  statusText: 'Demo home',
  syncStatus: 'synced',
};

const SIGNED_OUT = {
  snapshot: null,
  preferences: defaults,
  preferenceStatus: 'offline',
  offline: false,
  error: null,
  capabilities: undefined,
} as const;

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

  const { home } = state;
  const address = useRouteInAddress();
  const { snapshot, preferences, preferenceStatus, offline, error, capabilities } =
    home?.getSnapshot() ?? SIGNED_OUT;
  const effectiveDark =
    (preferences.theme === 'system' ? systemTheme : preferences.theme) === 'dark';

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveDark ? 'dark' : 'light';
  }, [effectiveDark]);

  useEffect(() => {
    const titleName = state.hub?.homeName ?? state.hub?.name;
    document.title = titleName ? `${titleName} — Haus` : 'Haus';
  }, [state.hub?.homeName, state.hub?.name]);

  const hubOrigin = window.location.origin;
  const streaming = useMemo(
    () => (state.session && !offline ? { hub: hubOrigin, streams: runtime.streams } : undefined),
    [hubOrigin, runtime, offline, state.session],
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
  const handleRefresh = useCallback(() => void home?.refresh(), [home]);

  const sessionMeta = useMemo<HomeSessionStatusInfo | undefined>(() => {
    if (!state.session) return undefined;
    return {
      hasSession: true,
      url: hubOrigin,
      kind: 'haus-hub',
      statusText: showDemo
        ? 'Demo mode (live home paused)'
        : offline
          ? 'Reconnecting'
          : 'Connected (browser session)',
      syncStatus: preferenceStatus,
      securityTier: state.transport.secure ? 'trusted-lan' : 'local-only',
      transport: state.transport.secure ? 'HTTPS · HttpOnly cookie' : 'HTTP · HttpOnly cookie',
      ...(state.helpers ? { helpers: state.helpers } : {}),
    };
  }, [
    hubOrigin,
    showDemo,
    offline,
    preferenceStatus,
    state.session,
    state.helpers,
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

  if (isTvWindow() && state.session && home && snapshot && sessionMeta)
    return (
      <WebTv
        key={state.session.sessionId}
        snapshot={snapshot}
        preferences={preferences}
        capabilities={capabilities}
        disabled={state.busy || offline}
        viewportSize={viewportSize}
        systemTheme={systemTheme}
        sessionMeta={sessionMeta}
        version={webPackage.version}
        streaming={streaming}
        readCamera={runtime.readCameraSnapshot}
        renderCameraVideo={renderWebCameraVideo}
        onControl={(target, intent, value) => void home.controlDevice(target, intent, value)}
        onTheme={(theme) => void home.setTheme(theme)}
        onRefresh={handleRefresh}
        onDisconnect={handleDisconnect}
      />
    );

  if (state.phase === 'ready' && state.session && home && snapshot) {
    const notice = (
      <>
        {error && (
          <Text tone="critical" role="alert">
            {error}
          </Text>
        )}
        {offline && (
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
        {...address}
        snapshot={snapshot}
        preferences={preferences}
        viewportSize={viewportSize}
        rendererName="Web"
        appVersion={webPackage.version}
        systemTheme={systemTheme}
        platform={platform}
        subscribeKeyDown={subscribeWindowKeyDown}
        registry={home.registry}
        statistics={home.readStatistics}
        fetchCameraSnapshot={runtime.readCameraSnapshot}
        management={home.managementPort}
        sessionKind="haus-hub"
        capabilities={capabilities}
        requestRpc={home.requestRpc}
        serversPort={home.serversPort}
        brandIcons={home.brandIcons}
        onApplySceneEntities={home.applySceneEntities}
        alertsTransport={home.alertsTransport}
        streaming={streaming}
        cameraApi={cameraApi}
        demoPreviewSrc={demoPreviewImageUrl}
        encodeQr={encodeHomeKitQr}
        renderCameraVideo={renderWebCameraVideo}
        disabled={state.busy || offline}
        canFavorite={!state.busy && !offline && preferenceStatus === 'synced'}
        sessionMeta={sessionMeta}
        notice={notice}
        onControl={(target, intent, value) => void home.controlDevice(target, intent, value)}
        onFavorite={home.setFavorite}
        onTheme={home.setTheme}
        onGrouping={home.setLightGrouping}
        onPreferencesPatch={home.savePreferences}
        onResetLightGroups={home.resetSeparatedLightGroups}
        onToggleDemo={setShowDemo}
        onRefresh={handleRefresh}
        onDisconnect={handleDisconnect}
        renderHostBridge={(ctx) => (
          <WebHostBridge ctx={ctx} runtime={runtime} hub={streaming?.hub} />
        )}
        renderAudioWorkspace={({ onGo, onControl }) => (
          <ConnectedUniversalMediaView
            snapshot={snapshot}
            preferences={preferences}
            management={home.managementPort}
            encodeQr={encodeQrPayload}
            onControl={onControl}
            onPreferencesPatch={home.savePreferences}
            onGo={onGo}
          />
        )}
        renderMediaCategoryBanner={({ onGo, onControl }) => (
          <ConnectedMediaCategoryBanner
            snapshot={snapshot}
            preferences={preferences}
            management={home.managementPort}
            encodeQr={encodeQrPayload}
            onControl={onControl}
            onPreferencesPatch={home.savePreferences}
            onGo={onGo}
          />
        )}
        renderServers={({ columns, copyText, onGo, onContextualSidebarChange }) => (
          <ConnectedServersView
            snapshot={snapshot}
            preferences={preferences}
            columns={columns}
            serversPort={home.serversPort}
            onCopyText={copyText}
            onSaved={handleRefresh}
            onPreferencesPatch={home.savePreferences}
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
      liquidGlass={preferences.liquidGlass}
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
