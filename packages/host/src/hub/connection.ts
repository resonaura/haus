/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HttpFetch } from '@haus/ipc/http';
import { randomUUID } from 'node:crypto';
import type { NativeEvent, NativeSession } from '../types.js';
import { embeddedOperation, embeddedAddress } from '@haus/core/hub';
import { DesktopHubSessionManager } from '../hub-session.js';
import { createHubNativeSession, emitHubSessionEvent } from './security/session.js';
import type { HomeCache } from '@haus/core/hub';
import { rightsOf, type HomeRights } from '../home/rights.js';
import { HubHome } from './home.js';
import { discoverLocalHomeKitAccessories } from './homekit-scan.js';
import { HubPairingClient } from './pairing/client.js';
import { HubSnapshot } from './snapshot.js';
import { HubBrandIconsClient } from './management/hub-brand-icons.js';
import { createHostHubSyncWiring, type HostHubSyncWiring } from './management/hub-sync-wiring.js';
import { HubAppLogStreamManager } from './management/app-logs.js';
import * as transport from './transport.js';
import type { HubConnectionStore } from './security/store.js';
import { HubMonitor } from './management/monitor.js';

/** A Haus Hub session that presents Hub devices through the HA-shaped view the renderer consumes. */
export class HubConnection {
  private readonly manager: DesktopHubSessionManager;
  private readonly home: HubHome;
  private readonly snapshotClient: HubSnapshot;
  private readonly appLogs: HubAppLogStreamManager;
  private readonly brandIcons: HubBrandIconsClient;
  private readonly homeCache: HomeCache;
  private readonly fetchFn: HttpFetch;
  private readonly pairing: HubPairingClient;
  private readonly syncWiring: HostHubSyncWiring;
  private hubName = 'Haus Hub';
  private readonly monitor: HubMonitor;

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
    this.appLogs = new HubAppLogStreamManager(this.fetchFn);
    this.brandIcons = new HubBrandIconsClient(api, emit);
    this.homeCache = transport.createHubHomeCache(store, () => this.credentialScope);
    this.syncWiring = createHostHubSyncWiring({
      fetchFn: this.fetchFn,
      manager: this.manager,
      syncKv: store.syncKv,
    });
    this.home = new HubHome({
      api,
      client: { id: 'haus-desktop', name: 'Haus Desktop' },
      sync: this.syncWiring.syncOptions,
      homeCache: this.homeCache,
      emit,
      hubName: () => this.hubName,
      role: () => this.manager.getSession()?.clientRole,
      embedded: () => !!this.manager.embedded,
      discoverLocal: discoverLocalHomeKitAccessories,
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
  get rights(): HomeRights {
    return rightsOf(this.home.role, !!this.manager.embedded);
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
    return this.home.request<T>(message);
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
    return this.connected ? this.home.current() : undefined;
  }

  readPreferences = (): Promise<unknown> => this.home.readPreferences();
  writePreferences = (baseRevision: string, patch: Record<string, unknown>): Promise<unknown> =>
    this.home.writePreferences(baseRevision, patch);
  cachedHome = () => this.homeCache.load();
  cameraLastSnapshot = (entityId: unknown) => this.snapshotClient.last(entityId);
  cameraSnapshot = (entityId: unknown, cachedOnly = false) =>
    this.snapshotClient.capture(entityId, cachedOnly);
  getSceneConfig = (entityId?: unknown, sceneId?: unknown) =>
    this.home.rules.getSceneConfig(entityId, sceneId);
  management = (input: unknown): Promise<unknown> => this.home.management(input);
  nativeProviders = (input: unknown): Promise<unknown> => this.home.nativeProviders(input);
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

  applyLiveStateChanges(changes: Record<string, Record<string, unknown>>): void {
    this.home.applyLiveStateChanges(changes);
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
    this.pairing.cancel();
    this.monitor.stop();
    this.appLogs.dispose();
    this.home.reset();
  }

  refresh(force: boolean): Promise<void> {
    return this.home.refresh(force);
  }
}

export { HUB_PAIRING_REQUIRED } from './pairing/client.js';
