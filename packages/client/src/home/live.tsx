/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { CapabilityManifest } from '@haus/core/capabilities';
import type { HubSecuritySnapshot } from '@haus/core/hub';
import type { HomeInvitation } from '@haus/core/pairing';
import type { Preferences } from '@haus/core/preferences';
import type { AlertsTransport, CameraPreviewSnapshot, ManagementPort } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import type { DeviceIntent, DeviceTarget } from '@haus/ha/view/home/actions';
import {
  HomeOnboardingFlow,
  InvitationScreen,
  type DeviceHome,
  type DiscoveredHomeServer,
  type HomeOnboardingConnectRequest,
  type ProvisionWifi,
  type HomeSessionStatusInfo,
} from '@haus/ui/components';
import type { HapticPort } from '@kgx/haptics';
import { KgxUiProvider, Text } from '@kgx/ui';
import type { PortalPort, UiContentHost, UiHostAdapter } from '@kgx/host';
import type { AdaptiveSource, DesktopWindowControlsMode, SafeAreaInsets } from '@kgx/ui';
import type {
  CameraClientApi,
  CameraHttpViewer,
  CameraQrEncoder,
  CameraStreamPort,
  CameraStreamingContext,
} from '../camera/ports.js';
import { createCameraClientApi } from '../camera/transport.js';
import { FULL_RIGHTS, LOOK_ONLY, type HomeRights } from '@haus/host/home/rights';
import type { SidebarBackdropPort } from './shell.js';
import type { ClientHomeWorkspaceProps } from './workspace-types.js';

export interface ClientLiveSession {
  readonly embedded?: boolean;
  readonly url: string;
  readonly name: string;
  readonly securityTier?: 'local-only' | 'trusted-lan' | 'public';
  readonly transport?: string;
}

export interface ClientLiveHomeState {
  readonly session: ClientLiveSession | null;
  readonly sessionKind: 'haus-hub' | 'home-assistant';
  readonly snapshot: Snapshot | null;
  readonly preferences: Preferences;
  readonly preferenceStatus: 'syncing' | 'synced' | 'offline';
  readonly servers: readonly DiscoveredHomeServer[];
  readonly scanning: boolean;
  readonly busy: boolean;
  readonly offline: boolean;
  readonly pairingUrl: string | null;
  readonly error: string | null;
  readonly hubSecurity?: HubSecuritySnapshot;
  readonly capabilities?: CapabilityManifest;
  /** What the person may do in this home. Everything, unless something is said. */
  readonly rights?: HomeRights;
  /** Every home this device is let into, where it can have more than one. */
  readonly homes?: readonly DeviceHome[];
}

export interface ClientLiveHomeRuntime {
  readonly localLights?: import('@haus/core/device').LocalPort;
  readonly provisionWifi?: ProvisionWifi;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ClientLiveHomeState;
  readonly registry?: ClientHomeWorkspaceProps['registry'];
  readonly alertsTransport?: AlertsTransport;
  readonly managementPort?: ManagementPort;
  readonly readStatistics?: ClientHomeWorkspaceProps['statistics'];
  readonly readCameraSnapshot?: (
    id: string,
    cachedOnly?: boolean,
  ) => Promise<CameraPreviewSnapshot | null>;
  readonly applySceneEntities?: (entities: Record<string, unknown>) => Promise<void>;
  readonly createCameraViewer: (hub: string) => CameraHttpViewer;
  start(): Promise<void>;
  scan(explicitHa?: boolean): Promise<void>;
  connect(address: string, code?: string, explicitHa?: boolean): Promise<void>;
  cancelPairing(): void;
  /** Comes into a home that has opened itself for this device. */
  join?(invitation: HomeInvitation): Promise<void>;
  reconnect(): Promise<void>;
  disconnect(): Promise<void>;
  /** The devices that help the hub, and whether this one does. */
  readonly helpers?: HomeSessionStatusInfo['helpers'];
  /** The watch of this phone. */
  readonly wrist?: HomeSessionStatusInfo['watch'];
  /** Notifications of this phone. */
  readonly surface?: HomeSessionStatusInfo['notes'];
  openHome?(id: string): Promise<void>;
  forgetHome?(id: string): Promise<void>;
  controlDevice(target: DeviceTarget, intent: DeviceIntent, value?: unknown): Promise<void>;
  setFavorite(id: string, favorite: boolean): Promise<void>;
  setTheme(theme: Preferences['theme']): Promise<void>;
  setLightGrouping(enabled: boolean): Promise<void>;
  savePreferences(patch: Partial<Preferences>): Promise<void>;
  resetSeparatedLightGroups(): Promise<void>;
  openDeviceAddress(url: string, open: (url: string, hub: string) => Promise<void>): Promise<void>;
}

export interface ClientLiveWorkspaceRenderContext {
  readonly key: string;
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly animateEntrance: boolean;
  readonly streaming?: CameraStreamingContext;
  readonly cameraApi?: CameraClientApi;
  readonly disabled: boolean;
  readonly canFavorite: boolean;
  readonly sessionMeta: HomeSessionStatusInfo;
  readonly capabilities?: CapabilityManifest;
  readonly notice: ReactNode;
  readonly onControl: (target: DeviceTarget, intent: DeviceIntent, value?: unknown) => void;
  readonly onFavorite: (id: string, favorite: boolean) => void;
  readonly onTheme: (theme: Preferences['theme']) => void;
  readonly onGrouping: (enabled: boolean) => void;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onResetLightGroups: () => void;
  readonly onToggleDemo: (enabled: boolean) => void;
  readonly onConnect: () => void;
  readonly onManage?: (url: string) => void;
  readonly onRefresh: () => void;
  readonly onDisconnect: () => void;
}

export interface ClientLiveDemoRenderContext {
  readonly sessionMeta: HomeSessionStatusInfo;
  readonly onToggleDemo: (enabled: boolean) => void;
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
}

export interface ClientLiveHomeProps {
  readonly runtime: ClientLiveHomeRuntime;
  readonly viewportSize: { readonly width: number; readonly height: number };
  readonly safeArea?: SafeAreaInsets;
  readonly host?: UiHostAdapter;
  readonly contentHost?: UiContentHost;
  readonly portal?: PortalPort;
  readonly adaptive?: AdaptiveSource;
  readonly haptics?: HapticPort;
  readonly windowControls?: DesktopWindowControlsMode;
  readonly fullscreen?: boolean;
  readonly openExternal?: (url: string, hub: string) => Promise<void>;
  readonly streams?: CameraStreamPort;
  readonly sidebar?: SidebarBackdropPort;
  readonly encodeQr?: CameraQrEncoder;
  readonly systemTheme?: 'light' | 'dark';
  readonly reducedTransparency?: boolean;
  /** What a link asks this device to join. Nothing happens until the person says yes. */
  readonly invitation?: HomeInvitation;
  /** The person has answered it, one way or the other. */
  readonly onInvitationDone?: () => void;
  /** Looks for hubs at once. Off where searching asks for a permission first. */
  readonly autoScan?: boolean;
  readonly onExploreDemo?: () => void;
  readonly renderWorkspace: (ctx: ClientLiveWorkspaceRenderContext) => ReactNode;
  readonly renderDemo: (ctx: ClientLiveDemoRenderContext) => ReactNode;
  /** Coming into a home on a device without a keyboard, instead of the usual pages. */
  readonly renderOnboarding?: (ctx: ClientLiveOnboardingRenderContext) => ReactNode;
}

export interface ClientLiveOnboardingRenderContext {
  readonly servers: readonly DiscoveredHomeServer[];
  readonly scanning: boolean;
  readonly busy: boolean;
  readonly pairingUrl: string | null;
  readonly error: string | null;
  readonly onScan: () => void;
  readonly onConnect: (request: HomeOnboardingConnectRequest) => void;
  readonly onCancelPairing: () => void;
  readonly onExploreDemo?: () => void;
}

/** Platform-neutral live home controller owning onboarding, session status, and workspace handoff. */
export function ClientLiveHome({
  runtime,
  viewportSize,
  safeArea,
  host,
  contentHost,
  portal,
  adaptive,
  haptics,
  windowControls,
  fullscreen = false,
  openExternal,
  streams,
  sidebar,
  encodeQr,
  systemTheme = 'dark',
  reducedTransparency,
  invitation,
  onInvitationDone,
  autoScan = Boolean(openExternal),
  onExploreDemo,
  renderWorkspace,
  renderDemo,
  renderOnboarding,
}: ClientLiveHomeProps) {
  const state = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot);
  const { snapshot, preferences, rights = FULL_RIGHTS } = state;
  const [demoOverride, setDemoOverride] = useState(false);
  const [managingConnection, setManagingConnection] = useState(false);
  const dark = (preferences.theme === 'system' ? systemTheme : preferences.theme) === 'dark';
  const showingWorkspace = Boolean(state.session && snapshot && !managingConnection);
  const animateHomeEntranceRef = useRef(!showingWorkspace);
  if (!showingWorkspace) animateHomeEntranceRef.current = true;

  useEffect(() => {
    void runtime.start();
  }, [runtime]);
  useEffect(() => {
    if (!showingWorkspace) sidebar?.update(0, dark);
  }, [dark, showingWorkspace, sidebar]);

  const hubCameraUrl =
    state.sessionKind === 'haus-hub' && !state.session?.embedded ? state.session?.url : undefined;
  const streaming = useMemo<CameraStreamingContext | undefined>(
    () => (streams && hubCameraUrl && !state.offline ? { streams, hub: hubCameraUrl } : undefined),
    [streams, hubCameraUrl, state.offline],
  );
  const cameraApi = useMemo(
    () =>
      hubCameraUrl
        ? createCameraClientApi(runtime.createCameraViewer, hubCameraUrl, { encodeQr })
        : undefined,
    [encodeQr, runtime, hubCameraUrl],
  );
  useEffect(() => () => cameraApi?.clear(), [cameraApi]);

  const controlBlockedRef = useRef(false);
  controlBlockedRef.current = state.busy || state.offline;
  const handleControl = useCallback(
    (target: DeviceTarget, intent: DeviceIntent, value?: unknown) => {
      if (controlBlockedRef.current) return;
      void runtime.controlDevice(target, intent, value);
    },
    [runtime],
  );
  const handleFavorite = useCallback(
    (id: string, favorite: boolean) => void runtime.setFavorite(id, favorite),
    [runtime],
  );
  const handleTheme = useCallback(
    (theme: Preferences['theme']) => void runtime.setTheme(theme),
    [runtime],
  );
  const handleGrouping = useCallback(
    (enabled: boolean) => void runtime.setLightGrouping(enabled),
    [runtime],
  );
  const handlePreferencesPatch = useCallback(
    (patch: Partial<Preferences>) => void runtime.savePreferences(patch),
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

  const { join } = runtime;
  const handleJoin = async () => {
    if (!invitation || !join) return;
    await join(invitation);
    if (runtime.getSnapshot().error) return;
    setManagingConnection(false);
    onInvitationDone?.();
  };

  const { homes: known } = state;
  const { openHome, forgetHome } = runtime;
  const homes = useMemo(
    () =>
      known && openHome && forgetHome
        ? {
            homes: known,
            onOpen: (id: string) => void openHome(id),
            onForget: (id: string) => void forgetHome(id),
            onAdd: handleConnect,
          }
        : undefined,
    [forgetHome, handleConnect, known, openHome],
  );

  const asked = join ? invitation : undefined;
  const notice = (
    <>
      {state.error && (
        <Text tone="critical" role="alert">
          {state.error}
        </Text>
      )}
      {!rights.control && !state.error && (
        <Text tone="secondary" role="status">
          {LOOK_ONLY}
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

  if (showingWorkspace && state.session && snapshot && !asked) {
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
      ...(state.session.embedded ? { embedded: true } : {}),
      ...(homes ? { homes } : {}),
      ...(runtime.helpers ? { helpers: runtime.helpers } : {}),
      ...(runtime.wrist ? { watch: runtime.wrist } : {}),
      ...(runtime.surface ? { notes: runtime.surface } : {}),
    };

    if (demoOverride) {
      return renderDemo({
        sessionMeta,
        onToggleDemo: handleToggleDemo,
        onConnect: handleConnect,
        onDisconnect: () => {
          setDemoOverride(false);
          handleDisconnect();
        },
      });
    }

    return renderWorkspace({
      key: state.session.url,
      snapshot,
      preferences,
      animateEntrance: animateHomeEntranceRef.current,
      streaming,
      cameraApi,
      disabled: state.busy || state.offline,
      canFavorite:
        rights.personalize && !state.busy && !state.offline && state.preferenceStatus === 'synced',
      sessionMeta,
      capabilities: state.sessionKind === 'haus-hub' ? state.capabilities : undefined,
      notice,
      onControl: handleControl,
      onFavorite: handleFavorite,
      onTheme: handleTheme,
      onGrouping: handleGrouping,
      onPreferencesPatch: rights.personalize ? handlePreferencesPatch : undefined,
      onResetLightGroups: handleResetLightGroups,
      onToggleDemo: handleToggleDemo,
      onConnect: handleConnect,
      onManage: handleManage,
      onRefresh: handleRefresh,
      onDisconnect: handleDisconnect,
    });
  }

  const onboardingMode = managingConnection
    ? 'manage'
    : state.session
      ? 'session-status'
      : 'connect';
  const sessionSummary = state.session
    ? { name: state.session.name, url: state.session.url, kind: state.sessionKind }
    : null;

  return (
    <KgxUiProvider
      host={host}
      mode={dark ? 'dark' : 'light'}
      liquidGlass={preferences.liquidGlass}
      reducedTransparency={reducedTransparency}
      viewportWidth={viewportSize.width}
      viewportHeight={viewportSize.height}
      contentHost={contentHost}
      portal={portal}
      adaptive={adaptive}
      haptics={haptics}
    >
      {asked ? (
        <InvitationScreen
          hubUrl={asked.hubUrl}
          busy={state.busy}
          error={state.error ?? undefined}
          windowControls={windowControls}
          fullscreen={fullscreen}
          safeArea={safeArea}
          onJoin={() => void handleJoin()}
          onDecline={() => onInvitationDone?.()}
        />
      ) : renderOnboarding ? (
        renderOnboarding({
          servers: state.servers,
          scanning: state.scanning,
          busy: state.busy,
          pairingUrl: state.pairingUrl,
          error: state.error,
          onScan: () => handleOnboardingScan(false),
          onConnect: (request) => void handleOnboardingConnect(request),
          onCancelPairing: handleCancelPairing,
          onExploreDemo,
        })
      ) : (
        <HomeOnboardingFlow
          localLights={runtime.localLights}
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
          autoScan={autoScan}
          windowControls={windowControls}
          fullscreen={fullscreen}
          safeArea={safeArea}
          onConnect={handleOnboardingConnect}
          onProvision={runtime.provisionWifi}
          onScan={handleOnboardingScan}
          onCancelPairing={handleCancelPairing}
          onReconnect={handleRefresh}
          onDisconnect={handleDisconnect}
          onManageConnection={handleConnect}
          onBack={managingConnection ? handleCloseManage : undefined}
          backLabel={snapshot ? 'Back to home' : 'Back'}
          onExploreDemo={onExploreDemo}
        />
      )}
    </KgxUiProvider>
  );
}
