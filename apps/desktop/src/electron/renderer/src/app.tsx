/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePrewarmCameras, type CameraModalVideoProps } from '@haus/client/camera';
import {
  ClientHomeWorkspace,
  ClientLiveHome,
  useDemoHomeState,
  type ClientHostBridgeContext,
  type ClientPlatformPort,
  type WorkspaceKeyEvent,
} from '@haus/client/home';
import { ConnectedServersView, type ClientTerminalSurfaceProps } from '@haus/client/management';
import { ConnectedMediaCategoryBanner, ConnectedUniversalMediaView } from '@haus/client/media';
import { encodeHomeKitQr, encodeQrPayload } from '@haus/client/qr';
import { resolveDemoSceneKey } from '@haus/core/transport';
import { homeTouchBarModel } from '@kgx/touchbar';
import type { HomeSessionStatusInfo } from '@haus/ui/components';
import { HAUS_DOM_HOST } from '@haus/ui/web';
import { TouchBarProvider, useTouchBar } from '@kgx/touchbar/react';
import desktopPackage from '../../../../package.json' with { type: 'json' };
import type { ElectronWindowChrome } from '@kgx/host-electron/shared';
import {
  createElectronClientBridge,
  useElectronSystemAudio,
  type ElectronClientContext,
} from './bridge.js';
import { ElectronCameraVideo } from './camera-video.js';
import { WebXtermTerminal } from './terminal.js';

function demoPreviewImageUrl(demoScene: string | undefined, index = 0): string {
  const key = resolveDemoSceneKey(demoScene, index);
  return `./images/${key}.jpg`;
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

function useWindowChromeState(): ElectronWindowChrome {
  const systemScheme = useSystemColorScheme();
  const [chrome, setChrome] = useState<ElectronWindowChrome>(() => ({
    platform: window.hausElectron?.platform ?? 'darwin',
    controls: window.hausElectron?.platform === 'darwin' ? 'native-left' : 'none',
    trafficLights: window.hausElectron?.platform === 'darwin',
    fullscreen: false,
    maximized: false,
    dark: systemScheme === 'dark',
    reducedTransparency: false,
    material: 'none',
  }));

  useEffect(() => {
    const electron = window.hausElectron;
    if (!electron) return;
    let alive = true;
    void electron.getWindowChrome().then(
      (initial) => {
        if (alive) setChrome(initial);
      },
      () => undefined,
    );
    const stop = electron.onWindowChrome((next) => {
      if (alive) setChrome(next);
    });
    return () => {
      alive = false;
      stop();
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.material = chrome.material;
    document.documentElement.dataset.theme = chrome.dark ? 'dark' : 'light';
  }, [chrome.dark, chrome.material]);

  return chrome;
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

function ElectronHostBridge({
  ctx,
  bridge,
  hub,
  demo,
}: {
  readonly ctx: ClientHostBridgeContext;
  readonly bridge?: ElectronClientContext;
  readonly hub?: string;
  readonly demo?: boolean;
}) {
  const streaming = useMemo(
    () => (bridge && hub ? { hub, streams: bridge.streams } : undefined),
    [bridge, hub],
  );
  usePrewarmCameras(streaming, ctx.home.allCameras, demo);
  useTouchBar(homeTouchBarModel(ctx.heading, ctx.route), (id) => {
    if (id === 'search') ctx.openSearch();
    else if (id === 'home' || id === 'rooms' || id === 'scenes') ctx.go(id);
  });
  return null;
}

function renderElectronTerminal(surface: ClientTerminalSurfaceProps) {
  return <WebXtermTerminal key={surface.surfaceKey} {...surface} />;
}

function renderElectronCameraVideo(video: CameraModalVideoProps) {
  return <ElectronCameraVideo {...video} />;
}

function ElectronDemoWorkspace({
  viewportSize,
  platform,
  systemTheme,
  reducedTransparency,
  sessionMeta,
  onConnect,
  onDisconnect,
  onToggleDemo,
}: {
  readonly viewportSize: { readonly width: number; readonly height: number };
  readonly platform?: ClientPlatformPort;
  readonly systemTheme: 'light' | 'dark';
  readonly reducedTransparency: boolean;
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
      rendererName="Electron"
      appVersion={desktopPackage.version}
      systemTheme={systemTheme}
      reducedTransparency={reducedTransparency}
      platform={platform}
      subscribeKeyDown={subscribeWindowKeyDown}
      demoPreviewSrc={demoPreviewImageUrl}
      encodeQr={encodeHomeKitQr}
      renderCameraVideo={renderElectronCameraVideo}
      demo
      canFavorite
      sessionMeta={sessionMeta}
      onConnect={onConnect}
      onDisconnect={onDisconnect}
      onToggleDemo={onToggleDemo}
      renderHostBridge={(ctx) => <ElectronHostBridge ctx={ctx} demo />}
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
          renderTerminalSurface={renderElectronTerminal}
        />
      )}
    />
  );
}

export function ElectronApp() {
  const electron = window.hausElectron;
  const viewportSize = useViewportSize();
  const chrome = useWindowChromeState();
  const systemTheme = chrome.dark ? 'dark' : 'light';
  const forceDemo = useMemo(
    () => new URLSearchParams(window.location.search).get('demo') === '1',
    [],
  );
  const [showDemo, setShowDemo] = useState(() => !electron || forceDemo);

  const bridge = useMemo(
    () => (electron ? createElectronClientBridge(electron) : undefined),
    [electron],
  );
  useEffect(() => () => bridge?.dispose(), [bridge]);

  const systemAudio = useElectronSystemAudio(electron);
  const platform = useMemo<ClientPlatformPort | undefined>(
    () => bridge?.getPlatform(chrome),
    [bridge, chrome],
  );

  const handleExploreDemo = useCallback(() => setShowDemo(true), []);
  const handleExitDemo = useCallback(() => {
    if (bridge) setShowDemo(false);
  }, [bridge]);

  const content =
    !bridge || showDemo ? (
      <ElectronDemoWorkspace
        viewportSize={viewportSize}
        platform={platform}
        systemTheme={systemTheme}
        reducedTransparency={chrome.reducedTransparency}
        onConnect={bridge ? handleExitDemo : undefined}
      />
    ) : (
      <ClientLiveHome
        host={HAUS_DOM_HOST}
        runtime={bridge.runtime}
        viewportSize={viewportSize}
        haptics={bridge.haptics}
        windowControls={chrome.controls}
        fullscreen={chrome.fullscreen}
        openExternal={platform?.openExternal}
        streams={bridge.streams}
        encodeQr={encodeQrPayload}
        systemTheme={systemTheme}
        reducedTransparency={chrome.reducedTransparency}
        onExploreDemo={handleExploreDemo}
        renderDemo={({ sessionMeta, onToggleDemo, onConnect, onDisconnect }) => (
          <ElectronDemoWorkspace
            viewportSize={viewportSize}
            platform={platform}
            systemTheme={systemTheme}
            reducedTransparency={chrome.reducedTransparency}
            sessionMeta={sessionMeta}
            onToggleDemo={onToggleDemo}
            onConnect={onConnect}
            onDisconnect={onDisconnect}
          />
        )}
        renderWorkspace={({ key, streaming, ...workspace }) => (
          <ClientHomeWorkspace
            host={HAUS_DOM_HOST}
            key={key}
            {...workspace}
            viewportSize={viewportSize}
            rendererName="Electron"
            appVersion={desktopPackage.version}
            systemTheme={systemTheme}
            reducedTransparency={chrome.reducedTransparency}
            platform={platform}
            subscribeKeyDown={subscribeWindowKeyDown}
            registry={bridge.registry}
            statistics={bridge.runtime.readStatistics}
            fetchCameraSnapshot={bridge.runtime.readCameraSnapshot}
            management={bridge.managementPort}
            sessionKind={bridge.runtime.getSnapshot().sessionKind}
            requestRpc={bridge.requestRpc}
            serversPort={bridge.serversPort}
            brandIcons={bridge.brandIcons}
            onApplySceneEntities={bridge.runtime.applySceneEntities}
            alertsTransport={bridge.alertsTransport}
            streaming={streaming}
            systemAudio={systemAudio}
            demoPreviewSrc={demoPreviewImageUrl}
            encodeQr={encodeHomeKitQr}
            renderCameraVideo={renderElectronCameraVideo}
            renderHostBridge={(ctx) => (
              <ElectronHostBridge ctx={ctx} bridge={bridge} hub={streaming?.hub} />
            )}
            renderAudioWorkspace={({ onGo, onControl }) => (
              <ConnectedUniversalMediaView
                snapshot={workspace.snapshot}
                preferences={workspace.preferences}
                management={bridge.managementPort}
                systemAudio={systemAudio}
                encodeQr={encodeQrPayload}
                onControl={onControl}
                onPreferencesPatch={workspace.onPreferencesPatch}
                onGo={onGo}
              />
            )}
            renderMediaCategoryBanner={({ onGo, onControl }) => (
              <ConnectedMediaCategoryBanner
                snapshot={workspace.snapshot}
                preferences={workspace.preferences}
                management={bridge.managementPort}
                systemAudio={systemAudio}
                encodeQr={encodeQrPayload}
                onControl={onControl}
                onPreferencesPatch={workspace.onPreferencesPatch}
                onGo={onGo}
              />
            )}
            renderServers={({ columns, copyText, onGo, onContextualSidebarChange }) => (
              <ConnectedServersView
                snapshot={workspace.snapshot}
                preferences={workspace.preferences}
                columns={columns}
                serversPort={bridge.serversPort}
                terminal={bridge.terminalPort}
                onCopyText={copyText}
                onSaved={workspace.onRefresh}
                onPreferencesPatch={workspace.onPreferencesPatch}
                onGo={onGo}
                onContextualSidebarChange={onContextualSidebarChange}
                renderTerminalSurface={renderElectronTerminal}
              />
            )}
          />
        )}
      />
    );

  return bridge ? <TouchBarProvider port={bridge.touchBar}>{content}</TouchBarProvider> : content;
}
