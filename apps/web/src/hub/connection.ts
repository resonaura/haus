/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { CapabilityNegotiator } from '@haus/core/capabilities';
import { HomeCache } from '@haus/core/hub';
import { handleHubMediaManagement } from '@haus/core/media';
import { KvSyncReplicaStore, type KeyValuePersistence } from '@haus/core/sync';
import type { Snapshot } from '@haus/ha/types';
import { HubApps } from '@haus/host/hub/apps';
import {
  SERVICES,
  mapPairingNotifications,
  pairingDismissSessionId,
  translateService,
} from '@haus/host/hub/commands';
import { HubCommissioningClient } from '@haus/host/hub/commissioning';
import { HubIntegrationFlowManager } from '@haus/host/hub/flows';
import { HubHomeKitPublishing } from '@haus/host/hub/homekit-publishing';
import { HubRulesBridge } from '@haus/host/hub/management/hub-automations';
import { HubBrandIconsClient } from '@haus/host/hub/management/hub-brand-icons';
import { handleHubHueDiagnostics } from '@haus/host/hub/management/hub-hue-diagnostics';
import {
  CoalescedHubRefresh,
  applyHubRefreshPayloads,
  applyHubStateDelta,
  createInitialHubRefreshState,
  dispatchHubCommandsParallel,
  fetchHubRefreshPayloads,
  readCachedHubHome,
  shouldRefreshAfterCommands,
  type HubRefreshSnapshotState,
} from '@haus/host/hub/management/hub-live-state';
import { createKvCapabilityCache } from '@haus/host/hub/management/hub-sync-wiring';
import type { HubStateSyncOptions } from '@haus/host/hub/management/hub-sync';
import { handleHubRegistryRpc } from '@haus/host/hub/management/hub-registry';
import {
  handleHubIntegrationRpc,
  handleHubMqttExports,
} from '@haus/host/hub/management/hub-requests';
import { HubProviders } from '@haus/host/hub/providers';
import { isRecord } from '@haus/host/hub/types';
import type { NativeEvent } from '@haus/host/types';
import type { WebHubTransport } from '../api/client.js';

const DEVICES_STALE_MS = 30_000;

function createContextId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `ctx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function openBrowserSyncKv(): KeyValuePersistence | undefined {
  try {
    const storage = globalThis.window?.localStorage;
    if (!storage) return undefined;
    return {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: (key) => storage.removeItem(key),
    };
  } catch {
    return undefined;
  }
}

/**
 * Browser-safe Haus Hub state, RPC, and management engine backed directly by same-origin
 * HttpOnly cookie + CSRF transport and shared `@haus/host/hub/*` projections.
 */
export class WebHubConnection {
  private readonly flows: HubIntegrationFlowManager;
  private readonly providers: HubProviders;
  private readonly apps: HubApps;
  private readonly commissioning: HubCommissioningClient;
  private readonly homekit: HubHomeKitPublishing;
  readonly brandIcons: HubBrandIconsClient;
  readonly capabilities: CapabilityNegotiator;
  private readonly rules: HubRulesBridge;
  private readonly refresher: CoalescedHubRefresh;
  private readonly homeCache: HomeCache;
  private readonly syncOptions: HubStateSyncOptions;
  private readonly syncStore?: KvSyncReplicaStore;
  private readonly syncKv?: KeyValuePersistence;
  private readonly snapshotState: HubRefreshSnapshotState = createInitialHubRefreshState();
  private hubName = 'Haus Hub';
  private isAdmin = false;

  constructor(
    private readonly transport: WebHubTransport,
    private readonly emit: (event: NativeEvent) => void,
    syncKv: KeyValuePersistence | undefined = openBrowserSyncKv(),
  ) {
    const api = (path: string, init?: { method?: string; body?: unknown }) =>
      this.transport.api(path, init);
    this.providers = new HubProviders(api);
    this.apps = new HubApps(api);
    this.commissioning = new HubCommissioningClient(api);
    this.homekit = new HubHomeKitPublishing(api);
    this.brandIcons = new HubBrandIconsClient(api, emit);
    this.syncKv = syncKv;
    this.syncStore = syncKv ? new KvSyncReplicaStore(syncKv, 'haus.web.sync.v1') : undefined;
    const capCache = syncKv
      ? createKvCapabilityCache(syncKv, 'haus.web.capabilities.v1')
      : undefined;
    this.capabilities = new CapabilityNegotiator(async (path, headers) => {
      const response = await fetch(path, {
        method: 'GET',
        headers: { 'X-Haus-Client': '1', Accept: 'application/json', ...headers },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const etag = response.headers.get('etag') ?? undefined;
      if (response.status === 304) return { status: 304, ...(etag ? { etag } : {}) };
      const body = response.ok ? await response.json().catch(() => undefined) : undefined;
      return { status: response.status, ...(etag ? { etag } : {}), ...(body ? { body } : {}) };
    }, capCache);
    this.syncOptions = {
      ...(this.syncStore ? { store: this.syncStore } : {}),
      capabilities: this.capabilities,
    };
    this.rules = new HubRulesBridge({
      api,
      refresh: () => this.refresh(true),
      getView: () => this.snapshotState.view,
    });
    this.refresher = new CoalescedHubRefresh((force) => this.performRefresh(force));
    this.flows = new HubIntegrationFlowManager(
      api,
      () => this.refresh(true),
      () => Promise.resolve([]),
      () => this.snapshotState.cachedEntries,
    );
    this.homeCache = new HomeCache({}, () => window.location.origin);
  }

  configureSession(hubName: string, isAdmin: boolean): void {
    this.hubName = hubName || 'Haus Hub';
    this.isAdmin = isAdmin;
    void this.capabilities
      .restore()
      .then(() => this.capabilities.refresh())
      .catch(() => undefined);
  }

  reset(): void {
    this.refresher.reset();
    this.homeCache.reset();
    this.brandIcons.clear();
    this.capabilities.invalidate();
    void this.syncStore?.clear('config');
    void this.syncStore?.clear('state');
    void this.syncStore?.clear('history');
    void this.syncKv?.removeItem('haus.web.capabilities.v1');
    const initial = createInitialHubRefreshState();
    this.snapshotState.devices = initial.devices;
    this.snapshotState.rooms = initial.rooms;
    this.snapshotState.latestStates = initial.latestStates;
    this.snapshotState.knownEndpointIds = initial.knownEndpointIds;
    this.snapshotState.cachedEntries = initial.cachedEntries;
    this.snapshotState.devicesAt = 0;
    this.snapshotState.view = initial.view;
    this.snapshotState.sync = initial.sync;
  }

  currentSnapshot(): Snapshot | null {
    if (!this.snapshotState.devicesAt) return null;
    return readCachedHubHome(this.snapshotState.view, this.hubName, this.isAdmin) ?? null;
  }

  refresh(force = false): Promise<void> {
    return this.refresher.run(force);
  }

  private async performRefresh(force: boolean): Promise<void> {
    const stale =
      force ||
      this.snapshotState.devicesAt === 0 ||
      Date.now() - this.snapshotState.devicesAt >= DEVICES_STALE_MS;
    const [devicesBody, roomsBody, statesBody, integrationsBody, nextRules] =
      await fetchHubRefreshPayloads(
        (path) => this.transport.api(path),
        this.rules,
        stale,
        this.snapshotState,
        this.syncOptions,
      );
    applyHubRefreshPayloads({
      state: this.snapshotState,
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

  applyLiveStateChanges(changes: Record<string, Record<string, unknown>>): void {
    const applied = this.applyStateDeltaInternal(changes);
    if (applied === 'refresh') void this.refresh(true).catch(() => undefined);
  }

  private applyStateDeltaInternal(
    changes: Record<string, Record<string, unknown>>,
  ): number | 'refresh' {
    const result = applyHubStateDelta({
      devices: this.snapshotState.devices,
      rooms: this.snapshotState.rooms,
      cachedEntries: this.snapshotState.cachedEntries,
      knownEndpointIds: this.snapshotState.knownEndpointIds,
      latestStates: this.snapshotState.latestStates,
      changes,
      beforeView: this.snapshotState.view,
      rules: this.rules,
      homeCache: this.homeCache,
      emit: this.emit,
    });
    if (result.needsRefresh) return 'refresh';
    this.snapshotState.latestStates = result.states;
    this.snapshotState.view = result.view;
    return result.emitted;
  }

  async request<T = unknown>(message: Record<string, unknown>): Promise<T> {
    return (await this.handleRpc(message)) as T;
  }

  private async handleRpc(message: Record<string, unknown>): Promise<unknown> {
    const api = (path: string, init?: { method?: string; body?: unknown }) =>
      this.transport.api(path, init);

    const rpc = await handleHubIntegrationRpc(
      {
        api,
        devices: this.snapshotState.devices,
        bindings: this.snapshotState.view.bindings,
        flows: this.flows,
        refreshDevices: () => this.refresh(true),
        setCachedEntries: (entries) => {
          this.snapshotState.cachedEntries = [...entries];
        },
      },
      message,
    );
    if (rpc.handled) return rpc.result;

    const registry = await handleHubRegistryRpc(message, {
      api,
      refresh: () => this.refresh(true),
      ensureLoaded: () => this.refresher.ensureLoaded(() => this.snapshotState.devicesAt > 0),
      getView: () => this.snapshotState.view,
      getDevices: () => this.snapshotState.devices,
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
        this.homeCache.record('get_states', this.snapshotState.view.states);
        return this.snapshotState.view.states;
      case 'get_services':
        this.homeCache.record('get_services', SERVICES);
        return SERVICES;
      case 'get_config': {
        const config = {
          location_name: this.hubName,
          version: 'haus-hub',
          unit_system: { temperature: '°C' },
          time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
        this.homeCache.record('get_config', config);
        return config;
      }
      case 'auth/current_user': {
        const user = {
          id: 'haus-web',
          name: 'Haus Web',
          is_owner: this.isAdmin,
          is_admin: this.isAdmin,
        };
        this.homeCache.record('auth/current_user', user);
        return user;
      }
      case 'persistent_notification/get':
        return mapPairingNotifications(
          await this.transport.api('/api/auth/pairing-requests').catch(() => null),
        );
      case 'manifest/list':
        return this.flows.getManifests();
      case 'config_entries/flow/progress':
        return this.flows.listFlowProgress();
      case 'config_entries/ignore_flow':
        return this.flows.ignoreFlow(String(message.flow_id ?? ''));
      case 'haus/discovery/scan':
        return this.flows.scanDiscovery();
      case 'call_service': {
        const dismissSessionId = pairingDismissSessionId(message);
        if (dismissSessionId) {
          await this.transport
            .api('/api/auth/pairing-requests/dismiss', {
              method: 'POST',
              body: { sessionId: dismissSessionId },
            })
            .catch(() => undefined);
          return { context: { id: createContextId() } };
        }
        return this.callService(message);
      }
      default:
        throw new Error('This command is not available on a Haus Hub yet.');
    }
  }

  private async callService(message: Record<string, unknown>): Promise<unknown> {
    if (await this.rules.callService(message)) return { context: { id: createContextId() } };
    const commands = translateService(this.snapshotState.view.bindings, message, (id) =>
      this.snapshotState.view.states.some(
        (state) => state.entity_id === id && state.state === 'on',
      ),
    );
    const receiptStates = await dispatchHubCommandsParallel(commands, (deviceId, body) =>
      this.transport.api(`/api/devices/${encodeURIComponent(deviceId)}/command`, {
        method: 'POST',
        body,
      }),
    );
    if (shouldRefreshAfterCommands(this.applyStateDeltaInternal(receiptStates), commands)) {
      void this.refresh(false).catch(() => undefined);
    }
    return { context: { id: createContextId() } };
  }

  async management<T = unknown>(input: unknown): Promise<T> {
    const api = (path: string, init?: { method?: string; body?: unknown }) =>
      this.transport.api(path, init);
    if (isRecord(input) && typeof input.path === 'string') {
      if (input.path === 'auth/pairing-requests') {
        return (await api('/api/auth/pairing-requests')) as T;
      }
      if (input.path === 'auth/pairing-requests/dismiss') {
        return (await api('/api/auth/pairing-requests/dismiss', {
          method: 'POST',
          body: input.data,
        })) as T;
      }
      if (/^apps(?:\/|$)/.test(input.path)) return (await this.apps.request(input)) as T;
      if (/^homekit(?:\/|$)/.test(input.path)) return (await this.homekit.request(input)) as T;
      const hueDiagnostics = await handleHubHueDiagnostics(input.method, input.path, (path) =>
        api(path),
      );
      if (hueDiagnostics.handled) return hueDiagnostics.result as T;
      const mqttExports = await handleHubMqttExports(input.method, input.path, input.data, api);
      if (mqttExports.handled) return mqttExports.result as T;
      if (/^commissioning(?:\/|$)/.test(input.path)) {
        return (await this.commissioning.request(input)) as T;
      }
      if (/^media(?:\/|$)/.test(input.path)) {
        return (await handleHubMediaManagement(input.method, input.path, input.data, api)) as T;
      }
      const ruleMgmt = await this.rules.management(input);
      if (ruleMgmt.handled) return ruleMgmt.result as T;
    }
    return (await this.flows.handleManagement(input)) as T;
  }

  nativeProviders(input: unknown): Promise<unknown> {
    return this.providers.request(input);
  }

  readPreferences(): Promise<unknown> {
    return this.transport.api('/api/preferences');
  }

  writePreferences(baseRevision: string, patch: Record<string, unknown>): Promise<unknown> {
    return this.transport.api('/api/preferences', {
      method: 'PATCH',
      body: { baseRevision, patch },
    });
  }
}
