/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HttpFetch } from '@haus/ipc/http';
import { randomUUID } from 'node:crypto';
import type { NativeEvent, NativeSession } from '../types.js';
import { embeddedOperation, embeddedAddress } from '@haus/core/hub';
import { DesktopHubSessionManager } from '../hub-session.js';
import { createHubNativeSession, emitHubSessionEvent } from './security/session.js';
import type { HomeCache } from '@haus/core/hub';
import {
  SERVICES,
  mapPairingNotifications,
  commissioningNotifications,
  activateEmbeddedScenes,
  pairingDismissSessionId,
  translateService,
} from './commands.js';
import { HubIntegrationFlowManager } from './flows.js';
import { handleHubIntegrationRpc } from './management/hub-requests.js';
import { handleHubRegistryRpc } from './management/hub-registry.js';
import { HubRulesBridge } from './management/hub-automations.js';
import {
  applyHubRefreshPayloads,
  applyHubStateDelta,
  CoalescedHubRefresh,
  createInitialHubRefreshState,
  readCachedHubHome,
  fetchHubRefreshPayloads,
  dispatchHubCommandsParallel,
  shouldRefreshAfterCommands,
  type HubRefreshSnapshotState,
} from './management/hub-live-state.js';
import { HubPairingClient } from './pairing/client.js';
import { HubSnapshot } from './snapshot.js';
import { HubProviders } from './providers.js';
import { HubApps } from './apps.js';
import { HubCommissioningClient } from './commissioning.js';
import { HubHomeKitPublishing } from './homekit-publishing.js';
import { HubBrandIconsClient } from './management/hub-brand-icons.js';
import { createHostHubSyncWiring, type HostHubSyncWiring } from './management/hub-sync-wiring.js';
import { routeManagement } from './management/hub-forward.js';
import { HubAppLogStreamManager } from './management/app-logs.js';
import * as transport from './transport.js';
import type { HubConnectionStore } from './security/store.js';
import { HubMonitor } from './management/monitor.js';

const DEVICES_MS = 30000;

/** A Haus Hub session that presents Hub devices through the HA-shaped view the renderer consumes. */
export class HubConnection {
  private readonly manager: DesktopHubSessionManager;
  private readonly flows: HubIntegrationFlowManager;
  private readonly snapshotClient: HubSnapshot;
  private readonly providerClient: HubProviders;
  private readonly appClient: HubApps;
  private readonly appLogs: HubAppLogStreamManager;
  private readonly commissioningClient: HubCommissioningClient;
  private readonly homekitClient: HubHomeKitPublishing;
  private readonly brandIcons: HubBrandIconsClient;
  private readonly homeCache: HomeCache;
  private readonly rules: HubRulesBridge;
  private readonly refresher: CoalescedHubRefresh;
  private readonly fetchFn: HttpFetch;
  private readonly pairing: HubPairingClient;
  private readonly syncWiring: HostHubSyncWiring;
  private readonly snapshot: HubRefreshSnapshotState = createInitialHubRefreshState();
  private hubName = 'Haus Hub';
  private readonly monitor: HubMonitor;
  private generation = 0;

  constructor(
    store: HubConnectionStore,
    private readonly emit: (event: NativeEvent) => void,
    fetchFn: HttpFetch = globalThis.fetch.bind(globalThis),
  ) {
    this.manager = new DesktopHubSessionManager({
      store,
      fetchFn,
      emit: (e) => emitHubSessionEvent(e, this.emit),
    });
    this.monitor = new HubMonitor(
      this.manager,
      this.emit,
      () => this.refresh(false),
      async () => {
        const bearer = this.manager.bearer();
        if (bearer) await this.loadIdentity(bearer.url);
        if (this.manager.embedded) await this.capabilities.refresh();
        else {
          this.brandIcons.probeVersion();
          this.syncWiring.sync(false);
        }
      },
      () => this.hubName,
    );
    this.fetchFn = this.manager.request;
    this.pairing = new HubPairingClient(this.manager, this.fetchFn);
    this.snapshotClient = new HubSnapshot({
      manager: this.manager,
      cache: store.cameraSnapshots,
      fetchFn: this.fetchFn,
      ensureSession: () => this.getSession(),
    });
    const api = (path: string, init?: { method?: string; body?: unknown }) => this.api(path, init);
    this.providerClient = new HubProviders(api);
    this.appClient = new HubApps(api);
    this.appLogs = new HubAppLogStreamManager(this.fetchFn);
    this.commissioningClient = new HubCommissioningClient(api);
    this.homekitClient = new HubHomeKitPublishing(api);
    this.brandIcons = new HubBrandIconsClient(api, emit);
    this.rules = new HubRulesBridge({
      api,
      refresh: () => this.refresh(true),
      getView: () => this.snapshot.view,
      embeddedRevision: () => (this.manager.embedded ? this.snapshot.configRevision : undefined),
      isEmbedded: () => !!this.manager.embedded,
    });
    this.refresher = new CoalescedHubRefresh((force) => this.performRefresh(force));
    this.flows = new HubIntegrationFlowManager(
      api,
      () => this.refresh(true),
      undefined,
      () => this.snapshot.cachedEntries,
    );
    this.homeCache = transport.createHubHomeCache(store, () => this.credentialScope);
    this.syncWiring = createHostHubSyncWiring({
      fetchFn: this.fetchFn,
      manager: this.manager,
      syncKv: store.syncKv,
    });
  }

  get capabilities() {
    return this.syncWiring.capabilities;
  }

  get connected(): boolean {
    return this.manager.status === 'connected';
  }
  get isHub(): boolean {
    return true;
  }
  get serverUrl(): string | undefined {
    return this.manager.bearer()?.url;
  }
  get credentialScope(): string | undefined {
    return this.manager.embeddedScope ?? this.serverUrl;
  }
  getTerminalAccess = () => (this.manager.embeddedScope ? null : this.manager.bearer());
  getBearerToken(): string | undefined {
    return this.manager.embeddedScope ? undefined : this.manager.bearer()?.token;
  }

  probe = (url: string): Promise<boolean> => transport.probeHubAddress(this.fetchFn, url);

  async getSession(): Promise<NativeSession | null> {
    if (!this.manager.bearer()) await this.manager.resume();
    const bearer = this.manager.bearer();
    if (!bearer) return null;
    if (this.manager.status === 'connected') {
      try {
        await this.loadIdentity(bearer.url);
        if (this.manager.embedded) await this.capabilities.refresh(true);
        else {
          this.brandIcons.probeVersion();
          this.syncWiring.sync(true);
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'That address is not a Haus Hub.')
          throw error;
        this.monitor.failures = 3;
        this.emit({ type: 'connection', status: 'reconnecting' });
      }
    } else if (this.manager.status === 'disconnected') {
      this.emit({ type: 'connection', status: 'reconnecting' });
    }
    this.monitor.start();
    return createHubNativeSession(bearer.url, this.hubName, this.manager.securitySnapshot);
  }

  async startPairing(url: string): Promise<{ firstOnboarding?: boolean; challengeCode?: string }> {
    const offer = await this.pairing.begin(url);
    if (offer.name) this.hubName = offer.name;
    return offer;
  }

  async connect(url: string, code?: string): Promise<NativeSession> {
    const address = embeddedAddress(url);
    const moved = !code && address && (await this.manager.relocate(address.origin, address.pin));
    if (moved) this.monitor.stop();
    const name = moved ? 'Haus Nano' : await this.pairing.connect(url, code);
    if (name) this.hubName = name;
    this.brandIcons.clear();
    if (this.manager.embedded) await this.capabilities.refresh(true);
    else {
      this.brandIcons.probeVersion();
      this.syncWiring.sync(false, true);
    }
    this.monitor.start();
    const origin = this.manager.bearer()?.url ?? url.replace(/\/+$/, '');
    return createHubNativeSession(origin, this.hubName, this.manager.securitySnapshot);
  }

  provisionWifi = (...args: Parameters<HubPairingClient['provisionWifi']>) =>
    this.pairing.provisionWifi(...args);

  cancelPairing(): void {
    this.pairing.cancel();
  }

  async disconnect(): Promise<void> {
    this.stop();
    this.homeCache.reset();
    this.brandIcons.clear();
    await this.syncWiring.clear().catch(() => undefined);
    await this.manager.logout();
    this.emit({ type: 'connection', status: 'disconnected' });
  }

  async reconnect(): Promise<NativeSession | null> {
    if (this.manager.bearer()) await this.manager.reconnect();
    return this.getSession();
  }

  dispose(): void {
    this.stop();
    this.manager.closeTransport();
  }
  async request<T = unknown>(message: Record<string, unknown>): Promise<T> {
    return (await this.handle(message)) as T;
  }
  async subscribe(message?: Record<string, unknown>): Promise<string> {
    if (this.manager.embeddedScope && message?.type === 'apps/logs')
      throw new Error('capability_unsupported');
    if (message?.type === 'apps/logs')
      return this.appLogs.subscribe(message, this.manager.bearer(), this.emit);
    return randomUUID();
  }
  async unsubscribe(id?: string): Promise<void> {
    this.appLogs.unsubscribe(id);
  }
  currentHome() {
    if (!this.connected || !this.snapshot.devicesAt) return undefined;
    return readCachedHubHome(
      this.snapshot.view,
      this.hubName,
      this.manager.getSession()?.clientRole === 'admin',
      this.snapshot.configRevision,
    );
  }

  readPreferences = (): Promise<unknown> => this.api('/api/preferences');
  writePreferences = (baseRevision: string, patch: Record<string, unknown>): Promise<unknown> =>
    this.api('/api/preferences', { method: 'PATCH', body: { baseRevision, patch } });
  cachedHome = () => this.homeCache.load();
  cameraLastSnapshot = (entityId: unknown) => this.snapshotClient.last(entityId);
  cameraSnapshot = (entityId: unknown, cachedOnly = false) =>
    this.snapshotClient.capture(entityId, cachedOnly);
  getSceneConfig = (entityId?: unknown, sceneId?: unknown) =>
    this.rules.getSceneConfig(entityId, sceneId);
  management(input: unknown) {
    return routeManagement(input, {
      embedded: !!this.manager.embedded,
      api: (p, i) => this.api(p, i),
      appClient: this.appClient,
      homekitClient: this.homekitClient,
      commissioningClient: this.commissioningClient,
      flows: this.flows,
      rules: this.rules,
    });
  }
  nativeProviders = (input: unknown): Promise<unknown> => this.providerClient.request(input);
  async addonSurface(): Promise<{ url: string; token?: string; cookie?: string; title: string }> {
    if (this.manager.embeddedScope) throw new Error('capability_unsupported');
    const bearer = this.manager.bearer();
    if (!bearer) throw new Error('Connect to your Haus Hub first.');
    return { url: `${bearer.url.replace(/\/+$/, '')}/`, token: bearer.token, title: this.hubName };
  }
  brandIcon = (kind: unknown, id: unknown, dark = false, hint?: unknown): Promise<string | null> =>
    this.brandIcons.resolve(kind, id, dark, hint);
  brandIconTile = (kind: unknown, id: unknown, style: unknown, hint?: unknown) =>
    this.brandIcons.resolveTile(kind, id, style, hint);

  private async handle(message: Record<string, unknown>): Promise<unknown> {
    const rpc = await handleHubIntegrationRpc(
      {
        api: (path, init) => this.api(path, init),
        devices: this.snapshot.devices,
        bindings: this.snapshot.view.bindings,
        flows: this.flows,
        refreshDevices: () => this.refresh(true),
        setCachedEntries: (entries) => {
          this.snapshot.cachedEntries = [...entries];
        },
      },
      message,
    );
    if (rpc.handled) return rpc.result;

    const registry = await handleHubRegistryRpc(message, {
      api: (path, init) => this.api(path, init),
      refresh: () => this.refresh(true),
      ensureLoaded: () => this.refresher.ensureLoaded(() => this.snapshot.devicesAt > 0),
      getView: () => this.snapshot.view,
      getDevices: () => this.snapshot.devices,
      embedded: !!this.manager.embedded,
      recordCache: (type, value) => this.homeCache.record(type, value),
      emitRegistryUpdated: (eventType) =>
        this.emit({ type: 'ha-event', event: { event_type: eventType, data: {} } }),
    });
    if (registry.handled) return registry.result;

    const ruleRpc = this.rules.rpc(message);
    if (ruleRpc.handled) return ruleRpc.result;

    switch (message.type) {
      case 'get_states':
        await this.refresh(true);
        this.homeCache.record('get_states', this.snapshot.view.states);
        return this.snapshot.view.states;
      case 'get_services':
        if (this.manager.embedded)
          return this.manager.getSession()?.clientRole === 'guest'
            ? {}
            : { switch: SERVICES.switch, light: SERVICES.light, scene: { turn_on: {} } };
        this.homeCache.record('get_services', SERVICES);
        return SERVICES;
      case 'get_config': {
        if (this.manager.embedded)
          await this.refresher.ensureLoaded(() => !!this.snapshot.configRevision);
        const config = {
          location_name: this.hubName,
          version: 'haus-hub',
          ...(this.snapshot.configRevision
            ? { hausConfigRevision: this.snapshot.configRevision }
            : {}),
          unit_system: { temperature: '°C' },
          time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
        this.homeCache.record('get_config', config);
        return config;
      }
      case 'auth/current_user': {
        const isAdmin = this.manager.getSession()?.clientRole === 'admin';
        const user = {
          id: 'haus-desktop',
          name: 'Haus Desktop',
          is_owner: isAdmin,
          is_admin: isAdmin,
        };
        this.homeCache.record('auth/current_user', user);
        return user;
      }
      case 'persistent_notification/get':
        if (this.manager.embedded)
          return this.manager.getSession()?.clientRole === 'admin'
            ? commissioningNotifications(await this.api('/api/commissioning/requests'))
            : [];
        return mapPairingNotifications(
          await this.api('/api/auth/pairing-requests').catch(() => null),
        );
      case 'manifest/list':
        return await this.flows.getManifests();
      case 'config_entries/flow/progress':
        return this.flows.listFlowProgress();
      case 'config_entries/ignore_flow':
        return this.flows.ignoreFlow(String(message.flow_id ?? ''));
      case 'haus/discovery/scan':
        return this.flows.scanDiscovery();
      case 'call_service': {
        const dismissSessionId = pairingDismissSessionId(message);
        if (dismissSessionId) {
          await this.api('/api/auth/pairing-requests/dismiss', {
            method: 'POST',
            body: { sessionId: dismissSessionId },
          }).catch(() => undefined);
          return { context: { id: randomUUID() } };
        }
        return this.callService(message);
      }
      default:
        throw new Error('This command is not available on a Haus Hub yet.');
    }
  }

  private async callService(message: Record<string, unknown>): Promise<unknown> {
    if (this.manager.embedded && message.domain === 'scene' && message.service === 'turn_on') {
      const executions = await activateEmbeddedScenes(
        message,
        (id) => this.rules.getSceneConfig(id)?.id,
        (id) => this.api('/api/scenes/' + id + '/activate', { method: 'POST', body: {} }),
      );
      return { context: { id: randomUUID() }, executions };
    }
    if (await this.rules.callService(message)) return { context: { id: randomUUID() } };
    const commands = translateService(this.snapshot.view.bindings, message, (id) =>
      this.snapshot.view.states.some((state) => state.entity_id === id && state.state === 'on'),
    );
    const receiptStates = await dispatchHubCommandsParallel(commands, (deviceId, body) =>
      this.api(`/api/devices/${encodeURIComponent(deviceId)}/command`, { method: 'POST', body }),
    );
    if (shouldRefreshAfterCommands(this.applyStateDeltaInternal(receiptStates), commands))
      void this.refresh(false).catch(() => undefined);
    return { context: { id: randomUUID() } };
  }

  applyLiveStateChanges(changes: Record<string, Record<string, unknown>>): void {
    const applied = this.applyStateDeltaInternal(changes);
    if (applied === 'refresh') void this.refresh(true).catch(() => undefined);
  }

  private applyStateDeltaInternal(
    changes: Record<string, Record<string, unknown>>,
  ): number | 'refresh' {
    const result = applyHubStateDelta({
      devices: this.snapshot.devices,
      rooms: this.snapshot.rooms,
      cachedEntries: this.snapshot.cachedEntries,
      knownEndpointIds: this.snapshot.knownEndpointIds,
      latestStates: this.snapshot.latestStates,
      changes,
      beforeView: this.snapshot.view,
      rules: this.rules,
      homeCache: this.homeCache,
      emit: this.emit,
    });
    if (result.needsRefresh) return 'refresh';
    this.snapshot.latestStates = result.states;
    this.snapshot.view = result.view;
    return result.emitted;
  }

  private api(path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
    const api = (p: string, i?: { method?: string; body?: unknown }) =>
      transport.requestHubApi(this.fetchFn, this.manager, p, i);
    if (!this.manager.embedded) return api(path, init);
    return embeddedOperation(
      api,
      this.capabilities,
      this.manager.getSession()?.clientRole,
      path,
      init,
    );
  }

  private async loadIdentity(base: string): Promise<void> {
    const result = await transport.loadHubIdentity(this.fetchFn, base);
    const session = this.manager.getSession();
    if (session && (session.hubId !== result.hubId || session.homeId !== result.homeId)) {
      throw new Error('That address is not a Haus Hub.');
    }
    if (result.hubName) this.hubName = result.hubName;
  }

  private stop(): void {
    this.generation++;
    this.pairing.cancel();
    this.monitor.stop();
    this.appLogs.dispose();
    Object.assign(this.snapshot, createInitialHubRefreshState());
    this.refresher.reset();
    this.rules.reset();
  }

  refresh(force: boolean): Promise<void> {
    return this.refresher.run(force);
  }

  private async performRefresh(force: boolean): Promise<void> {
    const generation = this.generation;
    const stale =
      force ||
      !this.snapshot.devicesAt ||
      (!this.manager.embedded &&
        (Date.now() - this.snapshot.devicesAt > DEVICES_MS || !this.snapshot.devices.length));
    const [devicesBody, roomsBody, statesBody, integrationsBody, nextRules, configRevision] =
      await fetchHubRefreshPayloads(
        (p) => this.api(p),
        this.rules,
        stale,
        this.snapshot,
        this.syncWiring.syncOptions,
      );
    if (generation !== this.generation) return;
    this.snapshot.configRevision = configRevision;
    applyHubRefreshPayloads({
      state: this.snapshot,
      devicesBody,
      roomsBody,
      statesBody,
      integrationsBody,
      nextRules,
      rules: this.rules,
      homeCache: this.homeCache,
      emit: this.emit,
    });
  }
}

export { HUB_PAIRING_REQUIRED } from './pairing/client.js';
