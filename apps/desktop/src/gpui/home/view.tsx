/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useWindowInsets, useWindowSize, type KeyEvent } from '@gpuix/react';
import { ClientLiveHome } from '@haus/client/home';
import { encodeQrPayload } from '@haus/client/qr';
import type { HostCameraStreams } from '@haus/host/camera/streams';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import type { SidebarBackdrop } from '../../platform/sidebar.js';
import { resolveGpuiWindowControlsPlacement } from '../../platform/window-controls.js';
import type { GpuiPlatform } from '../platform.js';
import { Preview } from '../preview.js';
import type { GpuiHomeRuntime } from './runtime.js';
import { HomeWorkspace } from './workspace.js';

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
  streams?: HostCameraStreams;
  sidebar?: SidebarBackdrop;
  subscribeKeyDown?: (listener: (event: KeyEvent) => void) => () => void;
  systemTheme?: 'light' | 'dark';
  reducedTransparency?: boolean;
  onExploreDemo?: () => void;
}) {
  const { width, height } = useWindowSize();
  const { effective: safeArea } = useWindowInsets();
  const fullscreen = platform.isFullscreen?.() ?? false;
  const windowControls =
    platform.windowControls ??
    resolveGpuiWindowControlsPlacement({ platform: process.platform, fullscreen });

  return (
    <ClientLiveHome
      runtime={runtime}
      viewportSize={{ width, height }}
      safeArea={safeArea}
      contentHost={GPUIX_CONTENT_HOST}
      haptics={platform.haptics}
      windowControls={windowControls}
      fullscreen={fullscreen}
      openExternal={platform.openExternal}
      streams={streams}
      sidebar={sidebar}
      encodeQr={encodeQrPayload}
      systemTheme={systemTheme}
      reducedTransparency={reducedTransparency}
      onExploreDemo={onExploreDemo}
      renderDemo={({ sessionMeta, onToggleDemo, onConnect, onDisconnect }) => (
        <Preview
          platform={platform}
          sidebar={sidebar}
          subscribeKeyDown={subscribeKeyDown}
          systemTheme={systemTheme}
          reducedTransparency={reducedTransparency}
          animateEntrance
          sessionMeta={sessionMeta}
          onToggleDemo={onToggleDemo}
          onConnect={onConnect}
          onDisconnect={onDisconnect}
        />
      )}
      renderWorkspace={({ key, streaming: liveStreaming, ...workspace }) => (
        <HomeWorkspace
          key={key}
          {...workspace}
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
          systemTheme={systemTheme}
          reducedTransparency={reducedTransparency}
          sidebar={sidebar}
          streaming={streams && liveStreaming ? { streams, hub: liveStreaming.hub } : undefined}
        />
      )}
    />
  );
}
