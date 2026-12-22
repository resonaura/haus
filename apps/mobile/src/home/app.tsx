/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, BackHandler, Linking, Platform } from 'react-native';
import {
  ClientHomeWorkspace,
  ClientLiveHome,
  handoffNotice,
  homeMark,
  parseHandoff,
  parseHomeLink,
  useDemoHomeState,
  type ClientLiveWorkspaceRenderContext,
  type ClientPlatformPort,
} from '@haus/client/home';
import { ConnectedServersView } from '@haus/client/management';
import { ConnectedMediaCategoryBanner, ConnectedUniversalMediaView } from '@haus/client/media';
import { encodeHomeKitQr, encodeQrPayload } from '@haus/client/qr';
import { UniversalMediaWorkspace, type HomeRoute } from '@haus/ui/components';
import { Text } from '@kgx/ui';
import appManifest from '../../package.json';
import { HubCameraVideo } from '../media/camera-video';
import { useMobileMediaWorkspaceProps } from '../media/session-bridge';
import { mobileHaptics } from '../platform/haptics';
import { useDevice, type Device } from './device';
import type { MobileRuntime } from './runtime';
import { TvApp } from './tv';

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

interface Place {
  /** The address that opened the app: a page, or something to go on with from a TV or a watch. */
  readonly link?: string;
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
      requestedRoute={place.link ? parseHomeLink(place.link) : undefined}
      onRouteChange={place.onRouteChange}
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
  const { link, onRouteChange } = place;
  const mark = homeMark(workspace.capabilities?.hub.hubId);
  const handoff = useMemo(() => (link ? parseHandoff(link, mark) : undefined), [link, mark]);
  const notice = handoffNotice(handoff);
  return (
    <ClientHomeWorkspace
      key={key}
      {...shared}
      {...device}
      {...workspace}
      requestedRoute={link ? parseHomeLink(link) : undefined}
      requestedDevice={handoff?.status === 'ready' ? handoff.handoff.device : undefined}
      onRouteChange={onRouteChange}
      notice={
        <>
          {workspace.notice}
          {notice && <Text role="status">{notice}</Text>}
        </>
      }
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
  link,
  onRouteChange,
}: { readonly runtime: MobileRuntime } & Place) {
  const device = useDevice();
  const [demo, setDemo] = useState(false);
  const place = useMemo(() => ({ link, onRouteChange }), [link, onRouteChange]);

  useEffect(() => {
    // iOS is 'inactive' under a notification or the app switcher, and the home stays in view.
    const follow = (state: string | null | undefined) => runtime.setActive(state !== 'background');
    follow(AppState.currentState);
    const subscription = AppState.addEventListener('change', follow);
    return () => subscription.remove();
  }, [runtime]);

  const explore = useCallback(() => setDemo(true), []);
  if (Platform.isTV) return <TvApp runtime={runtime} device={device} />;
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
