/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState } from 'react';
import {
  ClientLiveHome,
  useDemoHomeState,
  type ClientLiveWorkspaceRenderContext,
} from '@haus/client/home';
import { encodeQrPayload } from '@haus/client/qr';
import { TvHome, TvOnboarding, TvScreen, useTvSettings } from '@haus/client/tv';
import appManifest from '../../package.json';
import { HubCameraVideo } from '../media/camera-video';
import { tvSettings } from '../storage/tv-settings';
import type { Device } from './device';
import type { MobileRuntime } from './runtime';

function LiveTv({
  runtime,
  device,
  context,
}: {
  readonly runtime: MobileRuntime;
  readonly device: Device;
  readonly context: ClientLiveWorkspaceRenderContext;
}) {
  const [settings, setSettings] = useTvSettings(tvSettings);
  const { cameras } = runtime;
  return (
    <TvScreen {...device} contentHost={device.host} preferences={context.preferences}>
      <TvHome
        snapshot={context.snapshot}
        preferences={context.preferences}
        disabled={context.disabled}
        sessionMeta={context.sessionMeta}
        capabilities={context.capabilities}
        version={appManifest.version}
        settings={settings}
        onSettings={setSettings}
        encodeQr={encodeQrPayload}
        streaming={context.streaming}
        readCamera={runtime.readCameraSnapshot}
        renderCameraVideo={
          cameras && ((video) => <HubCameraVideo key={video.id} {...video} cameras={cameras} />)
        }
        onControl={context.onControl}
        onTheme={context.onTheme}
        onRefresh={context.onRefresh}
        onDisconnect={context.onDisconnect}
      />
    </TvScreen>
  );
}

function DemoTv({ device, onLeave }: { readonly device: Device; readonly onLeave: () => void }) {
  const demo = useDemoHomeState();
  const [settings, setSettings] = useTvSettings(tvSettings);
  return (
    <TvScreen {...device} contentHost={device.host} preferences={demo.preferences}>
      <TvHome
        {...demo}
        disabled={false}
        sessionMeta={{ hasSession: false, statusText: 'Demo home', syncStatus: 'synced' }}
        version={appManifest.version}
        settings={settings}
        onSettings={setSettings}
        encodeQr={encodeQrPayload}
        onTheme={(theme) => demo.onPreferencesPatch({ theme })}
        onRefresh={() => undefined}
        onDisconnect={onLeave}
      />
    </TvScreen>
  );
}

/** Haus on Apple TV and Android TV: the same homes and rights as on a phone, for a remote. */
export function TvApp({
  runtime,
  device,
}: {
  readonly runtime: MobileRuntime;
  readonly device: Device;
}) {
  const [demo, setDemo] = useState(false);
  if (demo) return <DemoTv device={device} onLeave={() => setDemo(false)} />;
  return (
    <ClientLiveHome
      {...device}
      runtime={runtime}
      streams={runtime.cameras?.streams}
      // A TV has nothing else to begin with, and asks for no permission to look around.
      autoScan
      onExploreDemo={() => setDemo(true)}
      renderOnboarding={(onboarding) => <TvOnboarding {...onboarding} />}
      renderWorkspace={(context) => (
        <LiveTv key={context.key} runtime={runtime} device={device} context={context} />
      )}
      renderDemo={() => <DemoTv device={device} onLeave={() => undefined} />}
    />
  );
}
