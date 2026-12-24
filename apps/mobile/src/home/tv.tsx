/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  ClientLiveHome,
  useDemoHomeState,
  type ClientLiveWorkspaceRenderContext,
} from '@haus/client/home';
import { encodeQrPayload } from '@haus/client/qr';
import { TvHome, TvOnboarding, TvScreen, useTvSettings } from '@haus/client/tv';
import { registerGlassPorts } from '@kgx/renderer-mobile/glass';
import appManifest from '../../package.json';
import { HubCameraVideo } from '../media/camera-video';
import { createNativePlatform } from '../platform/native';
import { tvSettings } from '../storage/tv-settings';
import { useDevice, useForeground, type Device } from './device';
import { MobileRuntime } from './runtime';

registerGlassPorts();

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

function TvApp() {
  const [runtime] = useState(() => new MobileRuntime(createNativePlatform()));
  useEffect(() => () => runtime.dispose(), [runtime]);
  useForeground(runtime);
  const device = useDevice();
  const [demo, setDemo] = useState(false);
  if (demo) return <DemoTv device={device} onLeave={() => setDemo(false)} />;
  return (
    <ClientLiveHome
      {...device}
      runtime={runtime}
      streams={runtime.cameras?.streams}
      // A TV has nothing else to begin with, and no page to ask before the search.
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

/**
 * Haus on Apple TV and Android TV: the same homes and rights as on a phone, for a remote. It has
 * one screen, so there are no addresses of pages and nothing of the phone's navigation.
 */
export function TvRoot() {
  return (
    <SafeAreaProvider>
      <TvApp />
    </SafeAreaProvider>
  );
}
