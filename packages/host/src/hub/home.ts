/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HomeCache } from '@haus/core/hub';
import { createRandomId } from '@haus/core/identity';
import type { Snapshot } from '@haus/ha/types';
import type { NativeEvent } from '../types.js';
import { isRecord } from './types.js';
import { HubApps } from './apps.js';
import {
  SERVICES,
  activateEmbeddedScenes,
  commissioningNotifications,
  mapPairingNotifications,
  pairingDismissSessionId,
  translateService,
} from './commands.js';
import { HubCommissioningClient } from './commissioning.js';
import type { DiscoveredHomeKitItem } from './flow-entries.js';
import { HubIntegrationFlowManager } from './flows.js';
import { HubHomeKitPublishing } from './homekit-publishing.js';
import { HubRulesBridge } from './management/hub-automations.js';
import { routeManagement } from './management/hub-forward.js';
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
} from './management/hub-live-state.js';
import { handleHubRegistryRpc } from './management/hub-registry.js';
import { handleHubIntegrationRpc } from './management/hub-requests.js';
import type { HubStateSyncOptions } from './management/hub-sync.js';
import { HubProviders } from './providers.js';

const DEVICES_STALE_MS = 30_000;

export type HubApi = (
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<unknown>;

/** What a platform brings: a signed-in way to the hub, storage and the facts of the session. */
export interface HubHomePort {
  /** One request over the session, already checked against what an embedded hub can do. */
  readonly api: HubApi;
  readonly client: { readonly id: string; readonly name: string };
  readonly sync: HubStateSyncOptions;
  readonly homeCache: HomeCache;
  readonly emit: (event: NativeEvent) => void;
  readonly hubName: () => string;
  readonly role: () => string | undefined;
  /** A hub in firmware, which has a config revision and fewer routes. */
  readonly embedded?: () => boolean;
  /** HomeKit accessories this device itself can see on the network. */
  readonly discoverLocal?: (timeoutMs?: number) => Promise<DiscoveredHomeKitItem[]>;
}

/**
 * A home that lives on a Haus Hub: its state, its registries, commands and management. It knows
 * nothing of sockets, credentials or files, so the desktop, a browser and a phone share it.
 */
export class HubHome {
  readonly rules: HubRulesBridge;
  readonly state: HubRefreshSnapshotState = createInitialHubRefreshState();
  private readonly flows: HubIntegrationFlowManager;
  private readonly providers: HubProviders;
  private readonly apps: HubApps;
  private readonly commissioning: HubCommissioningClient;
  private readonly homekit: HubHomeKitPublishing;
  private readonly refresher: CoalescedHubRefresh;
  private generation = 0;
  private saidRole?: string;

  constructor(private readonly port: HubHomePort) {
    const { api } = port;
    this.providers = new HubProviders(api);
    this.apps = new HubApps(api);
    this.commissioning = new HubCommissioningClient(api);
    this.homekit = new HubHomeKitPublishing(api);
    this.rules = new HubRulesBridge({
      api,
      refresh: () => this.refresh(true),
      getView: () => this.state.view,
      embeddedRevision: () => (this.embedded ? this.state.configRevision : undefined),
      isEmbedded: () => this.embedded,
    });
    this.refresher = new CoalescedHubRefresh((force) => this.performRefresh(force));
    this.flows = new HubIntegrationFlowManager(
      api,
      () => this.refresh(true),
      port.discoverLocal,
      () => this.state.cachedEntries,
    );
  }

  private get embedded(): boolean {
    return this.port.embedded?.() ?? false;
  }

  /** As what this app is signed in. Somebody who runs the home can change it at any time. */
  get role(): string | undefined {
    return this.saidRole ?? this.port.role();
  }

  private get isAdmin(): boolean {
    return this.role === 'admin';
  }

  private async askRole(): Promise<void> {
    const { generation } = this;
    const answer = await this.port.api('/api/auth/session').catch(() => undefined);
    const session = isRecord(answer) && isRecord(answer.session) ? answer.session : undefined;
    if (generation === this.generation && typeof session?.clientRole === 'string')
      this.saidRole = session.clientRole;
  }

  /** Forgets the home; answers still on their way are dropped. */
  reset(): void {
    this.generation += 1;
    this.saidRole = undefined;
    this.refresher.reset();
    this.rules.reset();
    Object.assign(this.state, createInitialHubRefreshState(), { configRevision: undefined });
  }

  current(): Snapshot | undefined {
    if (!this.state.devicesAt) return undefined;
    return readCachedHubHome(
      this.state.view,
      this.port.hubName(),
      this.isAdmin,
      this.state.configRevision,
    );
  }

  refresh(force = false): Promise<void> {
    return this.refresher.run(force);
  }

  private async performRefresh(force: boolean): Promise<void> {
    const { generation, state } = this;
    const stale =
      force ||
      !state.devicesAt ||
      (!this.embedded &&
        (Date.now() - state.devicesAt > DEVICES_STALE_MS || !state.devices.length));
    const [payloads] = await Promise.all([
      fetchHubRefreshPayloads(this.port.api, this.rules, stale, state, this.port.sync),
      stale && !this.embedded ? this.askRole() : undefined,
    ]);
    const [devicesBody, roomsBody, statesBody, integrationsBody, nextRules, configRevision] =
      payloads;
    if (generation !== this.generation) return;
    state.configRevision = configRevision;
    applyHubRefreshPayloads({
      state,
      devicesBody,
      roomsBody,
      statesBody,
      integrationsBody,
      nextRules,
      rules: this.rules,
      homeCache: this.port.homeCache,
      emit: this.port.emit,
    });
  }

  /** State pushed by the hub. A device it does not know yet makes it read the home again. */
  applyLiveStateChanges(changes: Record<string, Record<string, unknown>>): void {
    if (this.applyDelta(changes) === 'refresh') void this.refresh(true).catch(() => undefined);
  }

  private applyDelta(changes: Record<string, Record<string, unknown>>): number | 'refresh' {
    const { state } = this;
    const result = applyHubStateDelta({
      devices: state.devices,
      rooms: state.rooms,
      cachedEntries: state.cachedEntries,
      knownEndpointIds: state.knownEndpointIds,
      latestStates: state.latestStates,
      changes,
      beforeView: state.view,
      rules: this.rules,
      homeCache: this.port.homeCache,
      emit: this.port.emit,
    });
    if (result.needsRefresh) return 'refresh';
    state.latestStates = result.states;
    state.view = result.view;
    return result.emitted;
  }

  async request<T = unknown>(message: Record<string, unknown>): Promise<T> {
    return (await this.handle(message)) as T;
  }

  private async handle(message: Record<string, unknown>): Promise<unknown> {
    const { api, emit, homeCache } = this.port;
    const rpc = await handleHubIntegrationRpc(
      {
        api,
        devices: this.state.devices,
        bindings: this.state.view.bindings,
        flows: this.flows,
        refreshDevices: () => this.refresh(true),
        setCachedEntries: (entries) => {
          this.state.cachedEntries = [...entries];
        },
      },
      message,
    );
    if (rpc.handled) return rpc.result;

    const registry = await handleHubRegistryRpc(message, {
      api,
      refresh: () => this.refresh(true),
      ensureLoaded: () => this.refresher.ensureLoaded(() => this.state.devicesAt > 0),
      getView: () => this.state.view,
      getDevices: () => this.state.devices,
      embedded: this.embedded,
      recordCache: (type, value) => homeCache.record(type, value),
      emitRegistryUpdated: (eventType) =>
        emit({ type: 'ha-event', event: { event_type: eventType, data: {} } }),
    });
    if (registry.handled) return registry.result;

    const ruleRpc = this.rules.rpc(message);
    if (ruleRpc.handled) return ruleRpc.result;

    switch (message.type) {
      case 'get_states':
        await this.refresh(true);
        homeCache.record('get_states', this.state.view.states);
        return this.state.view.states;
      case 'get_services':
        return this.services();
      case 'get_config':
        return this.config();
      case 'auth/current_user': {
        const user = { ...this.port.client, is_owner: this.isAdmin, is_admin: this.isAdmin };
        homeCache.record('auth/current_user', user);
        return user;
      }
      case 'persistent_notification/get':
        return this.notifications();
      case 'manifest/list':
        return this.flows.getManifests();
      case 'config_entries/flow/progress':
        return this.flows.listFlowProgress();
      case 'config_entries/ignore_flow':
        return this.flows.ignoreFlow(String(message.flow_id ?? ''));
      case 'haus/discovery/scan':
        return this.flows.scanDiscovery();
      case 'call_service':
        return this.callService(message);
      default:
        throw new Error('This command is not available on a Haus Hub yet.');
    }
  }

  private services(): Record<string, unknown> {
    const services = !this.embedded
      ? SERVICES
      : this.role === 'guest'
        ? {}
        : { switch: SERVICES.switch, light: SERVICES.light, scene: { turn_on: {} } };
    this.port.homeCache.record('get_services', services);
    return services;
  }

  private async config(): Promise<unknown> {
    if (this.embedded) await this.refresher.ensureLoaded(() => !!this.state.configRevision);
    const { configRevision } = this.state;
    const config = {
      location_name: this.port.hubName(),
      version: 'haus-hub',
      ...(configRevision ? { hausConfigRevision: configRevision } : {}),
      unit_system: { temperature: '°C' },
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    this.port.homeCache.record('get_config', config);
    return config;
  }

  private async notifications(): Promise<unknown> {
    const { api } = this.port;
    if (this.embedded)
      return this.isAdmin
        ? commissioningNotifications(await api('/api/commissioning/requests'))
        : [];
    return mapPairingNotifications(await api('/api/auth/pairing-requests').catch(() => null));
  }

  private async callService(message: Record<string, unknown>): Promise<unknown> {
    const { api } = this.port;
    const done = (extra = {}) => ({ context: { id: createRandomId() }, ...extra });
    const sessionId = pairingDismissSessionId(message);
    if (sessionId) {
      const body = { sessionId };
      await api('/api/auth/pairing-requests/dismiss', { method: 'POST', body }).catch(
        () => undefined,
      );
      return done();
    }
    if (this.embedded && message.domain === 'scene' && message.service === 'turn_on') {
      const executions = await activateEmbeddedScenes(
        message,
        (id) => this.rules.getSceneConfig(id)?.id,
        (id) => api(`/api/scenes/${id}/activate`, { method: 'POST', body: {} }),
      );
      return done({ executions, runs: this.rules.runsOf(executions) });
    }
    const ran = await this.rules.callService(message);
    if (ran) return done(ran);
    const { view } = this.state;
    const commands = translateService(view.bindings, message, (id) =>
      view.states.some((state) => state.entity_id === id && state.state === 'on'),
    );
    const receipts = await dispatchHubCommandsParallel(commands, (deviceId, body) =>
      api(`/api/devices/${encodeURIComponent(deviceId)}/command`, { method: 'POST', body }),
    );
    if (shouldRefreshAfterCommands(this.applyDelta(receipts), commands))
      void this.refresh(false).catch(() => undefined);
    return done();
  }

  management(input: unknown): Promise<unknown> {
    return routeManagement(input, {
      embedded: this.embedded,
      api: this.port.api,
      appClient: this.apps,
      homekitClient: this.homekit,
      commissioningClient: this.commissioning,
      flows: this.flows,
      rules: this.rules,
    });
  }

  nativeProviders(input: unknown): Promise<unknown> {
    return this.providers.request(input);
  }

  readPreferences(): Promise<unknown> {
    return this.port.api('/api/preferences');
  }

  writePreferences(baseRevision: string, patch: Record<string, unknown>): Promise<unknown> {
    return this.port.api('/api/preferences', { method: 'PATCH', body: { baseRevision, patch } });
  }
}
