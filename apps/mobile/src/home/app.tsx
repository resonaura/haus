/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { AppState, BackHandler, Linking, useColorScheme, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ClientHomeWorkspace,
  ClientLiveHome,
  useDemoHomeState,
  type ClientLiveWorkspaceRenderContext,
  type ClientPlatformPort,
} from '@haus/client/home';
import { ConnectedServersView } from '@haus/client/management';
import { ConnectedMediaCategoryBanner, ConnectedUniversalMediaView } from '@haus/client/media';
import { encodeHomeKitQr, encodeQrPayload } from '@haus/client/qr';
import { UniversalMediaWorkspace, type HomeRoute } from '@haus/ui/components';
import { NativeAdaptiveSource, nativePortal, REACT_NATIVE_HOST } from '@kgx/renderer-mobile';
import appManifest from '../../package.json';
import { HubCameraVideo } from '../media/camera-video';
import { useMobileMediaWorkspaceProps } from '../media/session-bridge';
import { mobileHaptics } from '../platform/haptics';
import type { MobileRuntime } from './runtime';

const platform: ClientPlatformPort = {
  haptics: mobileHaptics,
  windowControls: 'none',
  openExternal: async (url) => {
    const { protocol } = new URL(url);
    if (protocol === 'https:' || protocol === 'http:') await Linking.openURL(url);
  },
  subscribeBack: (listener) => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', listener);
    return () => subscription.remove();
  },
};

/** What every screen needs from the device: size, safe areas, keyboard, text size, colours. */
function useDevice() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [adaptive] = useState(() => new NativeAdaptiveSource());
  const systemTheme = useColorScheme() === 'light' ? ('light' as const) : ('dark' as const);
  useLayoutEffect(() => adaptive.setSafeArea(insets), [adaptive, insets]);
  return useMemo(
    () => ({
      host: REACT_NATIVE_HOST,
      portal: nativePortal,
      adaptive,
      viewportSize: { width, height },
      systemTheme,
    }),
    [adaptive, height, systemTheme, width],
  );
}

type Device = ReturnType<typeof useDevice>;

interface Place {
  readonly requestedRoute?: HomeRoute;
  readonly onRouteChange: (route: HomeRoute) => void;
}

const shared = {
  rendererName: 'React Native',
  appVersion: appManifest.version,
  platform,
  encodeQr: encodeHomeKitQr,
};

function DemoHome({
  device,
  place,
  onConnect,
  ...session
}: {
  readonly device: Device;
  readonly place: Place;
  readonly onConnect?: () => void;
} & Pick<
  Parameters<typeof ClientHomeWorkspace>[0],
  'sessionMeta' | 'onToggleDemo' | 'onDisconnect'
>) {
  const demo = useDemoHomeState();
  return (
    <ClientHomeWorkspace
      {...shared}
      {...device}
      {...place}
      {...demo}
      {...session}
      demo
      canFavorite
      onConnect={onConnect}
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
      renderServers={({ columns, onGo, onContextualSidebarChange }) => (
        <ConnectedServersView
          snapshot={demo.snapshot}
          preferences={demo.preferences}
          columns={columns}
          demo
          onPreferencesPatch={demo.onPreferencesPatch}
          onGo={onGo}
          onContextualSidebarChange={onContextualSidebarChange}
        />
      )}
    />
  );
}

/** Speakers and intercom. The microphone and its permission belong to this device. */
function AudioWorkspace({
  runtime,
  snapshot,
  preferences,
}: Pick<ClientLiveWorkspaceRenderContext, 'snapshot' | 'preferences'> & {
  readonly runtime: MobileRuntime;
}) {
  const props = useMobileMediaWorkspaceProps({
    snapshot,
    preferences,
    triggerActions: async (actions) => {
      await Promise.all(
        actions.map((action) => runtime.home?.requestRpc({ type: 'call_service', ...action })),
      );
    },
    patchPreferences: runtime.savePreferences,
    ...(runtime.request ? { requestHub: runtime.request } : {}),
    onError: runtime.report,
  });
  return <UniversalMediaWorkspace {...props} />;
}

function LiveHome({
  runtime,
  device,
  place,
  context: { key, ...workspace },
}: {
  readonly runtime: MobileRuntime;
  readonly device: Device;
  readonly place: Place;
  readonly context: ClientLiveWorkspaceRenderContext;
}) {
  const { home, cameras } = runtime;
  const { snapshot, preferences } = workspace;
  return (
    <ClientHomeWorkspace
      key={key}
      {...shared}
      {...device}
      {...place}
      {...workspace}
      registry={runtime.registry}
      alertsTransport={runtime.alertsTransport}
      management={runtime.managementPort}
      statistics={runtime.readStatistics}
      sessionKind={runtime.getSnapshot().sessionKind}
      requestRpc={home?.requestRpc}
      serversPort={home?.serversPort}
      brandIcons={home?.brandIcons}
      fetchCameraSnapshot={runtime.readCameraSnapshot}
      renderCameraVideo={
        cameras && ((video) => <HubCameraVideo key={video.id} {...video} cameras={cameras} />)
      }
      onApplySceneEntities={runtime.applySceneEntities}
      renderAudioWorkspace={() => (
        <AudioWorkspace runtime={runtime} snapshot={snapshot} preferences={preferences} />
      )}
      renderMediaCategoryBanner={({ onGo, onControl }) => (
        <ConnectedMediaCategoryBanner
          snapshot={snapshot}
          preferences={preferences}
          management={runtime.managementPort}
          encodeQr={encodeQrPayload}
          onControl={onControl}
          onPreferencesPatch={runtime.savePreferences}
          onGo={onGo}
        />
      )}
      renderServers={({ columns, onGo, onContextualSidebarChange }) => (
        <ConnectedServersView
          snapshot={snapshot}
          preferences={preferences}
          columns={columns}
          serversPort={home?.serversPort}
          onSaved={workspace.onRefresh}
          onPreferencesPatch={runtime.savePreferences}
          onGo={onGo}
          onContextualSidebarChange={onContextualSidebarChange}
        />
      )}
    />
  );
}

/** The whole client on a phone or a tablet. Screens and behaviour come from `@haus/client`. */
export function MobileApp({
  runtime,
  requestedRoute,
  onRouteChange,
}: { readonly runtime: MobileRuntime } & Place) {
  const device = useDevice();
  const [demo, setDemo] = useState(false);
  const place = useMemo(() => ({ requestedRoute, onRouteChange }), [requestedRoute, onRouteChange]);

  useEffect(() => {
    // iOS is 'inactive' under a notification or the app switcher, and the home stays in view.
    const follow = (state: string | null | undefined) => runtime.setActive(state !== 'background');
    follow(AppState.currentState);
    const subscription = AppState.addEventListener('change', follow);
    return () => subscription.remove();
  }, [runtime]);

  const explore = useCallback(() => setDemo(true), []);
  if (demo) return <DemoHome device={device} place={place} onConnect={() => setDemo(false)} />;
  return (
    <ClientLiveHome
      {...device}
      runtime={runtime}
      haptics={mobileHaptics}
      openExternal={platform.openExternal}
      streams={runtime.cameras?.streams}
      encodeQr={encodeQrPayload}
      // Searching asks for access to the local network, so it waits for the person to want it.
      autoScan={false}
      onExploreDemo={explore}
      renderDemo={(session) => <DemoHome device={device} place={place} {...session} />}
      renderWorkspace={(context) => (
        <LiveHome runtime={runtime} device={device} place={place} context={context} />
      )}
    />
  );
}
