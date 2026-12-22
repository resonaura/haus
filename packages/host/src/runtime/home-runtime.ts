/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostMediaManagementPort } from '@haus/core/media';
import { defaults, type Preferences } from '@haus/core/preferences';
import type { AlertsTransport, CameraPreviewSnapshot } from '@haus/core/transport';
import type { CredentialStore } from '@haus/ha/native-types';
import { HomeAssistantConnection } from '@haus/ha/native/connection';
import type { HausAction, Snapshot } from '@haus/ha/types';
import { OptimisticHomeBridge } from '@haus/ha/ui/optimistic-bridge';
import type { RegistryController } from '@haus/ha/ui/registry';
import {
  availableDeviceActions,
  lightAction,
  updateFavorite,
  type DeviceIntent,
  type DeviceTarget,
} from '@haus/ha/view/home/actions';
import type { HttpFetch } from '@haus/ipc/http';
import { disposeSharedCameraSnapshotWorker } from '@haus/media/camera';
import { createDiscoveryTask, type DiscoveryTask } from '../discovery.js';
import type { HubConnectionStore } from '../hub/security/store.js';
import { HubConnection } from '../hub/connection.js';
import { observeDesktopOperation } from '../logging/logger.js';
import type { NativeEvent, NativeSession } from '../types.js';
import { connectHome, reconnectHome } from './connect.js';
import {
  createHostCameraHelper,
  createHostPreferenceSession,
  createHostRuntimePorts,
  handleHaRuntimeEvent,
  readHostCameraSnapshot,
  readHostStatistics,
} from './ha-bridge.js';
import {
  createHostRegistryController,
  dispatchHostDeviceActions,
  loadHostHomeSession,
  routeHostHubEvent,
  runHostServerScan,
} from './optimistic-bridge.js';
import { createHostRuntimeSystem, type HostSystemPorts } from './servers-port.js';
import {
  createHostScopedFetch,
  createInitialHomeState,
  hasHaCredentialStore,
  type HostHomeAppearance,
  type HostHomeRuntimeOptions,
  type HostHomeState,
} from './state.js';

const PREFERENCES_MS = 15_000;

/** A single composition root owns authenticated transport, confirmed facts, and optimistic intent. */
export class HostHomeRuntime<TBrandIcons = undefined> {
  private readonly connection: HubConnection;
  private readonly ha?: HomeAssistantConnection;
  private readonly optimistic: OptimisticHomeBridge;
  private readonly listeners = new Set<() => void>();
  private readonly lifetime = new AbortController();
  private generation = 0;
  readonly localLights: import('@haus/core/device').LocalPort;
  readonly registry: RegistryController;
  readonly alertsTransport: AlertsTransport;
  readonly managementPort: HostMediaManagementPort;
  readonly brandIcons?: TBrandIcons;
  private readonly brandInvalidationListeners = new Set<(revision?: string) => void>();
  private readonly systemAccess: ReturnType<typeof createHostRuntimeSystem>;
  private discovery?: DiscoveryTask;
  private boot?: Promise<void>;
  private preferenceSync?: ReturnType<typeof createHostPreferenceSession>;
  private readonly hubLive?: ReturnType<typeof createHostRuntimePorts>['hubLive'];
  private readonly allowSnapshotWorker: boolean;
  private readonly runtimeLabel: string;
  private state: HostHomeState = createInitialHomeState();

  constructor(
    store: HubConnectionStore & Partial<CredentialStore>,
    options: HostHomeRuntimeOptions<TBrandIcons>,
    fetchFn?: HttpFetch,
    private readonly discover: (options?: { explicitHa?: boolean }) => DiscoveryTask = (opts) =>
      createDiscoveryTask(3500, undefined, undefined, opts),
    private readonly appearance?: HostHomeAppearance,
  ) {
    this.allowSnapshotWorker = fetchFn === undefined;
    this.runtimeLabel = options.runtimeLabel ?? 'Host';
    if (appearance) this.state = createInitialHomeState(appearance.theme);
    const scopedFetch = createHostScopedFetch(fetchFn, this.lifetime.signal);
    this.localLights = { request: scopedFetch };
    this.optimistic = new OptimisticHomeBridge({
      send: (action) => this.requestRpc({ type: 'call_service', ...action }),
      onProjectedSnapshot: (snapshot) => this.update({ snapshot }),
      onNotice: (error) => this.update({ error }),
    });
    this.connection = new HubConnection(store, (event) => this.onHubEvent(event), scopedFetch);
    this.connection.capabilities.subscribe((capabilities) => this.update({ capabilities }));
    const openExternal = options.openBrowser;
    if (hasHaCredentialStore(store) && openExternal) {
      this.ha = new HomeAssistantConnection(
        store,
        (event) => this.onHaEvent(event),
        (url) => openExternal(url, url),
      );
    }
    this.registry = createHostRegistryController({
      optimistic: this.optimistic,
      getGeneration: () => this.generation,
      isConnected: () => !this.state.offline && !this.state.busy && this.activeConnected,
      commitSnapshot: (snapshot) => this.commitServerSnapshot(snapshot),
      request: this.requestRpc,
    });
    const sessionKind = () => this.state.sessionKind;
    const isConnected = () => this.activeConnected && !this.state.offline;
    this.systemAccess = createHostRuntimeSystem({
      stateDirectory: options.stateDirectory,
      getHubAccess: () =>
        sessionKind() === 'haus-hub' ? this.connection.getTerminalAccess() : null,
      getHelper: () =>
        sessionKind() === 'haus-hub' && this.connection.serverUrl
          ? this.createCameraViewer(this.connection.serverUrl)
          : null,
      getRequestRpc: () => this.requestRpc,
      getSessionKind: sessionKind,
    });
    const ports = createHostRuntimePorts({
      sessionKind,
      isConnected,
      request: this.requestRpc,
      hubConnection: this.connection,
      haConnection: this.ha,
      liveEnabled: this.allowSnapshotWorker,
      syncPreferences: () => void this.preferenceSync?.sync(),
      onMediaMeters: options.onMediaMeters,
    });
    this.alertsTransport = ports.alertsTransport;
    this.managementPort = ports.managementPort;
    this.hubLive = ports.hubLive;
    this.brandIcons = options.createBrandIcons?.({
      sessionKind,
      isConnected,
      hubConnection: this.connection,
      haConnection: this.ha,
      subscribeInvalidation: (listener) => (
        this.brandInvalidationListeners.add(listener),
        () => this.brandInvalidationListeners.delete(listener)
      ),
    });
  }

  private get activeConnected(): boolean {
    return this.state.sessionKind === 'home-assistant'
      ? Boolean(this.ha?.connected)
      : this.connection.connected;
  }

  getSnapshot = () => this.state;
  getConfirmedSnapshot = () => this.optimistic.confirmed;
  requestRpc = <T = unknown>(message: Record<string, unknown>): Promise<T> =>
    observeDesktopOperation('haus:request', () =>
      this.state.sessionKind === 'home-assistant' && this.ha
        ? this.ha.request<T>(message)
        : this.connection.request<T>(message),
    );
  readStatistics = (message: Record<string, unknown>): Promise<unknown> =>
    readHostStatistics(
      Boolean(this.state.session && !this.state.offline),
      message,
      this.requestRpc,
    );
  readCameraSnapshot = (id: string, cachedOnly = false): Promise<CameraPreviewSnapshot | null> =>
    this.state.session
      ? readHostCameraSnapshot(
          this.state.sessionKind,
          this.connection,
          this.ha,
          id,
          this.allowSnapshotWorker,
          cachedOnly || this.state.offline,
        )
      : Promise.resolve(null);
  get systemPorts(): HostSystemPorts {
    return this.systemAccess.snapshotPorts();
  }
  applySceneEntities = (entities: Record<string, unknown>): Promise<void> =>
    this.dispatchActions(
      [
        {
          domain: 'scene',
          service: 'apply',
          target: { entity_id: 'scene.preview' },
          service_data: { entities },
        },
      ],
      'Could not preview scene.',
    );
  createCameraViewer = (hub: string) =>
    createHostCameraHelper({
      hub,
      sessionKind: () => this.state.sessionKind,
      isConnected: () => this.activeConnected,
      currentUrl: () => this.state.session?.url,
      scope: () =>
        (this.state.sessionKind === 'home-assistant' ? this.ha : this.connection)?.credentialScope,
      hubConnection: this.connection,
      request: this.requestRpc,
    });
  subscribe = (listener: () => void) => (
    this.listeners.add(listener),
    () => this.listeners.delete(listener)
  );

  start(): Promise<void> {
    this.boot ??= this.perform('The saved Hub session could not be opened.', async () => {
      const hubSession = await this.connection.getSession();
      if (hubSession) return this.loadHome(hubSession, 'haus-hub');
      const haSession = await this.ha?.getSession();
      if (haSession) await this.loadHome(haSession, 'home-assistant');
    });
    return this.boot;
  }

  scan(explicitHa = false): Promise<void> {
    const task = this.discover({ explicitHa });
    this.discovery?.cancel();
    this.discovery = task;
    return runHostServerScan({
      task,
      isCurrent: () => this.discovery === task,
      clearTask: () => (this.discovery = undefined),
      update: this.update,
    });
  }

  connect(address: string, code?: string, explicitHa = false): Promise<void> {
    return this.perform(
      explicitHa ? 'Could not connect to Home Assistant.' : 'Could not connect to the Haus Hub.',
      () =>
        connectHome(
          { address, code, explicitHa },
          {
            state: this.getSnapshot,
            update: this.update,
            cancelDiscovery: () => this.discovery?.cancel(),
            stopPreferenceSync: () => this.stopPreferenceSync(),
            loadHome: (session, kind) => this.loadHome(session, kind),
            hub: this.connection,
            ha: this.ha,
            runtimeLabel: this.runtimeLabel,
          },
        ),
    );
  }

  cancelPairing(): void {
    if (this.state.busy) return;
    this.connection.cancelPairing();
    this.update({ pairingUrl: null, error: null });
  }

  private clearSessionState = (): void =>
    this.update({ session: null, snapshot: this.optimistic.reset(true), offline: false });

  reconnect(): Promise<void> {
    return this.perform('The home server is unavailable.', () =>
      reconnectHome({
        state: this.getSnapshot,
        hub: this.connection,
        ha: this.ha,
        loadHome: (session, kind) => this.loadHome(session, kind),
        clearSession: this.clearSessionState,
      }),
    );
  }

  disconnect(): Promise<void> {
    return this.perform('The saved session could not be removed.', async () => {
      this.stopPreferenceSync();
      this.hubLive?.stop();
      this.optimistic.reset();
      this.update({ offline: true, preferenceStatus: 'offline' });
      if (this.state.sessionKind === 'home-assistant' && this.ha) await this.ha.disconnect();
      else await this.connection.disconnect();
      const theme = this.state.preferences.theme;
      this.update({
        session: null,
        sessionKind: 'haus-hub',
        capabilities: undefined,
        snapshot: this.optimistic.reset(true),
        preferences: { ...defaults, theme },
        offline: false,
      });
    });
  }

  toggleLight(id: string): Promise<void> {
    const action = this.state.snapshot && lightAction(this.state.snapshot, id);
    return action
      ? this.dispatchActions(
          [action],
          'The command could not be confirmed. Check the light before trying again.',
        )
      : Promise.resolve();
  }

  controlDevice(target: DeviceTarget, intent: DeviceIntent, value?: unknown): Promise<void> {
    if (!this.state.snapshot) return Promise.resolve();
    return this.dispatchActions(
      availableDeviceActions(this.state.snapshot, target, intent, value),
      'The command could not be confirmed. Check the device before trying again.',
    );
  }

  private dispatchActions(actions: readonly HausAction[], failure: string): Promise<void> {
    return dispatchHostDeviceActions({
      actions,
      failure,
      state: this.getSnapshot,
      isConnected: () => this.activeConnected,
      getGeneration: () => this.generation,
      optimistic: this.optimistic,
      ha: this.ha,
      hub: this.connection,
      commitServerSnapshot: this.commitServerSnapshot,
      publishHome: this.publishHome,
      update: this.update,
    });
  }

  setTheme(theme: Preferences['theme']): Promise<void> {
    return this.perform('Could not save desktop appearance.', async () => {
      await this.appearance?.save(theme);
      this.update({ preferences: { ...this.state.preferences, theme } });
    });
  }

  openDeviceAddress(url: string, open: (url: string, hub: string) => Promise<void>): Promise<void> {
    return this.perform('Could not open this device in the browser.', async () => {
      if (this.state.session) await open(url, this.state.session.url);
    });
  }
  setLightGrouping = (autoGroupLights: boolean) =>
    this.updateSharedPreferences({ autoGroupLights }, 'Could not update light grouping.');
  savePreferences = (patch: Partial<Preferences>) =>
    this.updateSharedPreferences(patch, 'Could not save desktop preferences.');
  resetSeparatedLightGroups = () =>
    this.updateSharedPreferences(
      { disabledLightGroups: [] },
      'Could not reset separated light groups.',
    );
  setFavorite(id: string, favorite: boolean): Promise<void> {
    return this.perform('Could not update favorites.', async () => {
      const { snapshot, preferences } = this.state;
      if (!snapshot || !this.canSyncPreferences()) return;
      const next = updateFavorite(snapshot, preferences, id, favorite);
      if (!next) return;
      this.update({ preferences: next });
      await this.preferenceSync?.sync();
    });
  }
  dispose(): void {
    this.generation++;
    this.optimistic.dispose();
    this.discovery?.cancel();
    this.stopPreferenceSync();
    this.hubLive?.stop();
    this.systemAccess.terminal.closeAll();
    this.connection.dispose();
    this.ha?.dispose();
    disposeSharedCameraSnapshotWorker();
    this.lifetime.abort();
    this.listeners.clear();
  }
  private canSyncPreferences(): boolean {
    const { offline, preferenceStatus, sessionKind } = this.state;
    return (
      !offline &&
      (sessionKind !== 'haus-hub' || Boolean(preferenceStatus === 'synced' && this.preferenceSync))
    );
  }
  private updateSharedPreferences(patch: Partial<Preferences>, failure: string): Promise<void> {
    return this.perform(failure, async () => {
      if (!this.canSyncPreferences()) return;
      this.update({ preferences: { ...this.state.preferences, ...patch } });
      await this.preferenceSync?.sync();
    });
  }

  private loadHome(session: NativeSession, kind: 'haus-hub' | 'home-assistant'): Promise<void> {
    return loadHostHomeSession({
      session,
      kind,
      ha: this.ha,
      hub: this.connection,
      optimistic: this.optimistic,
      getPreferences: () => this.state.preferences,
      syncPreferences: () => this.startPreferenceSync().sync(),
      commitSnapshot: this.commitServerSnapshot,
      update: this.update,
      markOffline: this.markOffline,
    }).finally(() =>
      kind === 'haus-hub' && this.connection.connected
        ? this.hubLive?.start()
        : this.hubLive?.stop(),
    );
  }

  private onHubEvent(event: NativeEvent): void {
    routeHostHubEvent({
      event,
      active: Boolean(this.state.session && this.state.sessionKind === 'haus-hub'),
      optimistic: this.optimistic,
      onBrandInvalidated: (version) => {
        for (const listener of this.brandInvalidationListeners) listener(version);
      },
      onOffline: this.markOffline,
      onPublishHome: this.publishHome,
      onSecurityUpdate: (hubSecurity) => this.update({ hubSecurity }),
      onProjected: (snapshot) => this.update({ snapshot, offline: false }),
      onSyncPreferences: () => void this.preferenceSync?.sync(),
    });
  }

  private onHaEvent(event: NativeEvent): void {
    if (!this.state.session || this.state.sessionKind !== 'home-assistant' || !this.ha) return;
    handleHaRuntimeEvent(
      event,
      this.ha,
      () => this.optimistic.confirmed,
      (snapshot) => this.commitServerSnapshot(snapshot, { offline: false }),
      this.markOffline,
      (delta) => {
        const next = this.optimistic.applyDelta(delta);
        if (next && next !== 'ignored') this.update({ snapshot: next, offline: false });
      },
    );
  }

  private publishHome = (): void => {
    const snapshot = this.connection.currentHome();
    if (!snapshot) return;
    this.commitServerSnapshot(snapshot, { offline: false });
    if (!this.preferenceSync) void this.startPreferenceSync().sync();
  };

  private commitServerSnapshot = (snapshot: Snapshot, extra?: Partial<HostHomeState>): void => {
    const projected = this.optimistic.commitSnapshot(snapshot);
    const prefs = this.optimistic.mergeLightMemoryPreferences(
      this.state.session?.url,
      this.state.preferences,
    );
    this.update({ ...extra, ...(prefs ? { preferences: prefs } : {}), snapshot: projected });
  };

  private markOffline = (error?: string): void => {
    this.update({ offline: true, snapshot: this.optimistic.reset(), ...(error ? { error } : {}) });
  };

  private startPreferenceSync() {
    if (this.preferenceSync) return this.preferenceSync;
    this.preferenceSync = createHostPreferenceSession({
      getPreferences: () => this.state.preferences,
      applyPreferences: (preferences) => {
        this.optimistic.hydrateLightMemory(this.state.session?.url, preferences);
        const snapshot = this.optimistic.confirmed ? this.optimistic.project() : undefined;
        this.update({ preferences, ...(snapshot !== undefined ? { snapshot } : {}) });
      },
      connection: this.connection,
      onStatus: (preferenceStatus) => this.update({ preferenceStatus }),
      intervalMs: PREFERENCES_MS,
    });
    return this.preferenceSync;
  }

  private stopPreferenceSync(): void {
    this.preferenceSync?.stop();
    this.preferenceSync = undefined;
  }
  private async perform(message: string, operation: () => Promise<void>): Promise<void> {
    if (this.state.busy) return;
    this.update({ busy: true, error: null });
    try {
      await operation();
    } catch (error) {
      const preserved =
        error instanceof Error && error.message && this.state.sessionKind === 'home-assistant';
      this.update({ error: preserved ? error.message : message });
    } finally {
      this.update({ busy: false });
    }
  }

  private update = (patch: Partial<HostHomeState>): void => {
    if ('session' in patch && patch.session?.url !== this.state.session?.url) {
      this.generation++;
      this.optimistic.reset(patch.session === null);
    }
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  };
}
