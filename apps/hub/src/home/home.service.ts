/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  acceptsReadingForEndpoint,
  buildEndpointStatePatchUpdate,
  devicePersistedMetadataEqual,
  type EndpointReadings,
  type LiveDevicePublisher,
  readEndpointProperty,
} from './readings.js';
import type { HomeRoomsManager } from './rooms.js';
import type { HomeRulesManager } from './home-rules.js';
import type { HomeStatsTracker } from './home-stats.js';
import { STATS_COLLECTOR, STATS_STORE } from '../stats/tokens.js';
import type { StatsCollector } from '../stats/stats.collector.js';
import type { StatsStore } from '../stats/stats.store.js';
import {
  AtomicRoomMoveCoordinator,
  type AutomationExecutor,
  DeviceRegistry,
  EntityActionQueue,
  InMemoryRoomMoveRepository,
  reconcileDeviceUserAssignments,
  type LocalAutomationEngine,
  type HausAutomationRule,
  type HausDevice,
  type HausScene,
  type HausScript,
  type NotificationActionPayload,
  type Room,
  type RoomMoveClientPatch,
  type RoomMoveRequest,
  type TriggerEvent,
} from '@haus/core';
import {
  type HomeCommands,
  type DeviceCommandHandler,
  type DeviceCommandHandlerOptions,
  type DeviceCommandReceipt,
} from './commands.js';
import {
  Apps,
  type AppAction,
  type AppCatalogFilter,
  type AppManifest,
  type AppOperation,
  type AppPermissionType,
} from '@haus/apps';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';
import { CATALOG_TRANSACTIONS } from '../storage/storage.module.js';
import type { Transactions } from '../storage/transactions.js';
import type { StandaloneAppManager, InstalledAppEntry } from './app-driver.js';
import { createStandaloneAppManager } from './app-factory.js';
import {
  StandaloneHomePersistence,
  createAppIdentities,
  type PersistedHomeSnapshot,
} from './home.persistence.js';
import { AppSupervisor, type AppSupervisorOptions } from './supervisor.js';
import { ClusterLeaseService } from '../cluster/coordination/leases.js';
import { ClusterOrchestrator } from '../cluster/coordination/orchestrator.js';
import { ClusterSyncService } from '../cluster/sync/service.js';
import { HomeClusterCoordinator } from './cluster-apps.js';
import {
  createHomeIoPipeline,
  initializeHomeRulesAndCluster,
  type HomeNetworkRuntime,
} from './home-wiring.js';
import type { AdaptiveLightingConfig } from '@haus/core/optimistic';
import type { AdaptiveLightingEngine } from './adaptive/service.js';

export const STANDALONE_HOME_SERVICE = 'STANDALONE_HOME_SERVICE';

@Injectable()
export class StandaloneHomeService implements OnModuleInit, OnModuleDestroy {
  public readonly devices = new DeviceRegistry();
  public readonly actionQueue = new EntityActionQueue({ maxDepthPerEntity: 64 });
  private readonly stateQueue = new EntityActionQueue({ maxDepthPerEntity: 64 });
  public readonly roomMoveRepo = new InMemoryRoomMoveRepository();
  public readonly roomCoordinator = new AtomicRoomMoveCoordinator('haus-home', this.roomMoveRepo);
  public readonly rooms = new Map<string, Room>();
  public readonly roomManager: HomeRoomsManager;
  private readonly persistence: StandaloneHomePersistence;
  private readonly statsTracker: HomeStatsTracker;
  private readonly rulesManager: HomeRulesManager;
  private readonly adaptiveLighting: AdaptiveLightingEngine;
  private readonly commands: HomeCommands;
  private readonly endpointStates = new Map<string, Record<string, unknown>>();
  private readonly endpointReadings: EndpointReadings;
  private readonly deviceListeners = new Set<() => void>();
  private readonly scenes = new Map<string, HausScene>();
  private readonly scripts = new Map<string, HausScript>();
  private readonly automations = new Map<string, HausAutomationRule>();
  private readonly notifications: NotificationActionPayload[] = [];
  private readonly installedApps = new Map<string, InstalledAppEntry>();
  private readonly identities = createAppIdentities();
  public readonly apps: Apps;
  public readonly network: HomeNetworkRuntime;
  public readonly automationExecutor: AutomationExecutor;
  public readonly automationEngine: LocalAutomationEngine;
  public readonly appManager: StandaloneAppManager;
  private readonly appSupervisor = new AppSupervisor();
  private readonly clusterCoordinator: HomeClusterCoordinator;
  private readonly livePublisher: LiveDevicePublisher;
  private readonly loadAndApplySnapshot: () => Promise<PersistedHomeSnapshot>;

  constructor(
    @Optional() @Inject(LIVE_SERVICE) private readonly liveService?: LiveService,
    @Optional() @Inject(CATALOG_TRANSACTIONS) transactions?: Transactions,
    @Optional() @Inject(STATS_COLLECTOR) private readonly statsCollector?: StatsCollector,
    @Optional() @Inject(ClusterLeaseService) clusterLeases?: ClusterLeaseService,
    @Optional() @Inject(ClusterSyncService) clusterSync?: ClusterSyncService,
    @Optional() @Inject(ClusterOrchestrator) clusterOrchestrator?: ClusterOrchestrator,
    @Optional() @Inject(STATS_STORE) private readonly statsStore?: StatsStore,
  ) {
    this.clusterCoordinator = new HomeClusterCoordinator(
      clusterLeases,
      clusterSync,
      clusterOrchestrator,
    );
    this.persistence = new StandaloneHomePersistence(transactions);
    const io = createHomeIoPipeline({
      devices: this.devices,
      actionQueue: this.actionQueue,
      endpointStates: this.endpointStates,
      deviceListeners: this.deviceListeners,
      persistence: this.persistence,
      clusterCoordinator: this.clusterCoordinator,
      resolveEndpointId: (id) => this.resolveEndpointId(id),
      dispatchAutomationEvent: (event) => this.dispatchAutomationEvent(event),
      statsCollector: this.statsCollector,
      statsStore: this.statsStore,
      liveService: this.liveService,
    });
    this.statsTracker = io.statsTracker;
    this.livePublisher = io.livePublisher;
    this.endpointReadings = io.endpointReadings;
    this.commands = io.commands;
    this.network = io.network;
    ({ apps: this.apps, appManager: this.appManager } = createStandaloneAppManager(
      this.installedApps,
      this.identities,
      this.persistence,
      this.liveService,
      this.appSupervisor,
    ));
    this.appManager.setClusterCoordinator(this.clusterCoordinator);
    const wired = initializeHomeRulesAndCluster({
      devices: this.devices,
      roomCoordinator: this.roomCoordinator,
      rooms: this.rooms,
      endpointStates: this.endpointStates,
      scenes: this.scenes,
      scripts: this.scripts,
      automations: this.automations,
      installedApps: this.installedApps,
      notifications: this.notifications,
      persistence: this.persistence,
      statsCollector: this.statsCollector,
      liveService: this.liveService,
      apps: this.apps,
      appSupervisor: this.appSupervisor,
      clusterCoordinator: this.clusterCoordinator,
      resolveEndpointId: (id) => this.resolveEndpointId(id),
      getEndpointProperty: (epId, prop) => this.getEndpointProperty(epId, prop),
      executeDeviceCommand: (id, cap, cmd, p, d) => this.executeDeviceCommand(id, cap, cmd, p, d),
      activateScene: (id, sig) => this.activateScene(id, sig),
      executeScript: (id, sig) => this.executeScript(id, sig),
      operateApp: (appId, op, opts) => this.operateApp('cluster', appId, op, opts),
      registerAlias: (alias, canonicalId) => this.registerAlias(alias, canonicalId),
      publishDevices: () => this.publishDevices(),
      publishState: (epId, state, patch) => this.livePublisher.publishState(epId, state, patch),
      isAppRunning: (appId) => this.appManager.isAppRunning(appId),
    });
    this.roomManager = wired.roomManager;
    this.automationExecutor = wired.automationExecutor;
    this.automationEngine = wired.automationEngine;
    this.rulesManager = wired.rulesManager;
    this.adaptiveLighting = wired.adaptiveLighting;
    this.loadAndApplySnapshot = wired.loadAndApply;
  }

  onModuleInit(): Promise<void> {
    return this.loadAndApplySnapshot().then(async (snapshot) => {
      this.statsTracker.seedFromSnapshot(this.endpointStates.entries(), snapshot.endpointHistory);
      await this.clusterCoordinator.ensureAllAppsTracked(this.installedApps.values());
      await this.appManager.restoreSupervisorApps();
    });
  }
  configureSupervisor(options: AppSupervisorOptions): Promise<void> {
    return this.appManager.configureSupervisor(options);
  }
  handleSupervisorRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    return this.appManager.handleSupervisorRequest(req, res);
  }

  async onModuleDestroy(): Promise<void> {
    this.network.dispose();
    this.adaptiveLighting.dispose();
    this.clusterCoordinator.dispose();
    this.statsTracker.close();
    this.livePublisher.close();
    this.persistence.close();
    await this.appManager.close();
  }

  private resolveEndpointId(ref: string): string {
    if (this.endpointStates.has(ref)) return ref;
    const resolved = this.roomCoordinator.resolveAddressOrId(ref) ?? ref;
    if (this.endpointStates.has(resolved)) return resolved;
    const dev = this.devices.getDevice(resolved);
    return dev?.endpoints?.[0]?.id ?? resolved;
  }

  subscribeDevices(listener: () => void): () => void {
    this.deviceListeners.add(listener);
    return () => this.deviceListeners.delete(listener);
  }

  private publishDevices(): void {
    this.livePublisher.publishRegistry();
  }

  removeDevice(deviceId: string): boolean {
    const existing = this.devices.getDevice(deviceId);
    const removed = this.devices.removeDevice(deviceId);
    void this.persistence.remove('device', deviceId);
    for (const ep of existing?.endpoints ?? []) {
      if (this.devices.getDeviceByEndpointId(ep.id)) continue;
      this.endpointStates.delete(ep.id);
      this.endpointReadings.remove(ep.id);
      this.statsTracker.remove(ep.id);
    }
    if (removed) {
      this.publishDevices();
      this.clusterCoordinator.scheduleConfigSync(`device:${deviceId}`);
    }
    return removed;
  }

  getPersistence(): StandaloneHomePersistence {
    return this.persistence;
  }
  registerDevice(device: HausDevice): HausDevice {
    const previous = this.devices.getDevice(device.id);
    const normalized = this.devices.registerDevice(
      reconcileDeviceUserAssignments(previous, device),
    );
    this.roomManager.ensureRoomForDevice(normalized);
    if (previous && devicePersistedMetadataEqual(previous, normalized)) {
      this.endpointReadings.replace(previous.endpoints, normalized.endpoints);
      return this.roomManager.enrichDevice(normalized);
    }
    this.endpointReadings.replace(previous?.endpoints ?? [], normalized.endpoints);
    void this.roomCoordinator.registerDevice(normalized).catch(() => {});
    void this.persistence.save('device', normalized.id, normalized);
    this.clusterCoordinator.scheduleDeviceSync(previous, normalized);
    this.publishDevices();
    return this.roomManager.enrichDevice(normalized);
  }

  moveDeviceRoom(request: Omit<RoomMoveRequest, 'homeId'>): Promise<RoomMoveClientPatch> {
    return this.roomManager.moveDeviceRoom(request);
  }
  listDevices(areaId?: string): readonly HausDevice[] {
    const raw = areaId ? this.devices.getDevicesByArea(areaId) : this.devices.listDevices();
    return raw.map((dev) => this.roomManager.enrichDevice(dev));
  }
  getDevice(deviceId: string): HausDevice | undefined {
    const resolved = this.roomCoordinator.resolveAddressOrId(deviceId);
    const found =
      this.devices.getDevice(deviceId) ?? (resolved ? this.devices.getDevice(resolved) : undefined);
    return found ? this.roomManager.enrichDevice(found) : undefined;
  }
  async registerAlias(alias: string, canonicalId: string): Promise<void> {
    await this.persistence.save('device_alias', alias, { canonicalId });
    await this.roomCoordinator.registerAlias(alias, canonicalId);
    this.clusterCoordinator?.scheduleConfigSync('device_aliases');
  }
  resolveEndpointReference(reference: string): string {
    return this.resolveEndpointId(reference);
  }
  getEndpointState(endpointId: string): Record<string, unknown> {
    return { ...this.endpointStates.get(this.resolveEndpointId(endpointId)) };
  }
  /** Current state of every endpoint, keyed by canonical endpoint id. */
  listEndpointStates(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(
      [...this.endpointStates].map(([endpointId, state]) => [endpointId, { ...state }]),
    );
  }
  getEndpointProperty(endpointId: string, property: string): unknown {
    return readEndpointProperty(
      this.endpointStates.get(this.resolveEndpointId(endpointId)),
      property,
    );
  }

  registerCommandHandler(
    protocol: string | import('@haus/core').SourceServiceRef,
    handler: DeviceCommandHandler,
    options?: DeviceCommandHandlerOptions,
  ): () => void {
    return this.commands.register(protocol, handler, options);
  }

  removeEndpointState(endpointId: string): void {
    this.endpointReadings.remove(endpointId);
    this.statsTracker.remove(endpointId);
  }

  private resolveIds = (ids: readonly string[]) => ids.map((id) => this.resolveEndpointId(id));
  getEndpointHistory(endpointIds: readonly string[], fromMs: number, toMs: number) {
    return this.statsTracker.query(this.resolveIds(endpointIds), fromMs, toMs);
  }
  getEndpointHistoryAsync(endpointIds: readonly string[], fromMs: number, toMs: number) {
    return this.statsTracker.queryAsync(this.resolveIds(endpointIds), fromMs, toMs);
  }

  listAdaptiveLightingConfigs() {
    return this.adaptiveLighting.listConfigs();
  }
  setAdaptiveLighting(epId: string, enabled: boolean, patch?: Partial<AdaptiveLightingConfig>) {
    return this.adaptiveLighting.setEnabled(epId, enabled, patch);
  }

  async updateEndpointState(
    endpointId: string,
    patch: Record<string, unknown>,
    dispatchTriggers = true,
    source?: import('@haus/core').SourceServiceRef,
    previousState?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const canonicalEpId = this.resolveEndpointId(endpointId);
    const outcome = await this.stateQueue.run(canonicalEpId, async () => {
      const resolved = this.devices.getEndpoint(canonicalEpId);
      if (!resolved || !acceptsReadingForEndpoint(resolved.endpoint, source)) return undefined;
      const priorSnapshot = this.endpointStates.get(canonicalEpId);
      const update = buildEndpointStatePatchUpdate(
        canonicalEpId,
        priorSnapshot,
        previousState,
        patch,
        dispatchTriggers,
      );
      if (!update) return undefined;
      this.endpointStates.set(canonicalEpId, update.current);
      this.livePublisher.publishState(canonicalEpId, update.current, patch);
      return { ...update, device: resolved.device, priorSnapshot };
    });
    if (!outcome) return;
    const dispatchTask =
      outcome.pending.length === 1 && outcome.pending[0]
        ? this.dispatchAutomationEvent(outcome.pending[0])
        : outcome.pending.length > 1
          ? this.rulesManager.dispatchAutomationEvents(outcome.pending)
          : undefined;
    void this.persistence.save('endpoint_state', canonicalEpId, outcome.current);
    void this.adaptiveLighting.handleStateTransition(
      canonicalEpId,
      outcome.priorSnapshot,
      outcome.current,
    );
    this.statsTracker.recordUpdate(canonicalEpId, outcome.current, patch, outcome.device);
    this.clusterCoordinator.scheduleCacheSync(`endpoint:${canonicalEpId}`);
    if (dispatchTask) await dispatchTask;
  }

  executeDeviceCommand(
    endpointId: string,
    capability: string,
    command: string,
    parameters?: Record<string, unknown>,
    dispatchTriggers = true,
  ): Promise<DeviceCommandReceipt> {
    void this.adaptiveLighting.handleExternalCommand(endpointId, capability, command, parameters);
    return this.commands.execute(endpointId, capability, command, parameters, dispatchTriggers);
  }
  executeObservedDeviceCommand(
    endpointId: string,
    capability: string,
    command: string,
    parameters?: Record<string, unknown>,
  ): Promise<DeviceCommandReceipt> {
    return this.commands.executeObserved(endpointId, capability, command, parameters);
  }

  registerScene(scene: HausScene) {
    return this.rulesManager.registerScene(scene);
  }
  listScenes() {
    return this.rulesManager.listScenes();
  }
  removeScene(sceneId: string) {
    return this.rulesManager.removeScene(sceneId);
  }
  activateScene(sceneId: string, signal?: AbortSignal) {
    return this.rulesManager.activateScene(sceneId, signal);
  }
  registerScript(script: HausScript) {
    return this.rulesManager.registerScript(script);
  }
  listScripts() {
    return this.rulesManager.listScripts();
  }
  removeScript(scriptId: string) {
    return this.rulesManager.removeScript(scriptId);
  }
  executeScript(scriptId: string, signal?: AbortSignal) {
    return this.rulesManager.executeScript(scriptId, signal);
  }
  registerAutomation(rule: HausAutomationRule) {
    return this.rulesManager.registerAutomation(rule);
  }
  listAutomations() {
    return this.rulesManager.listAutomations();
  }
  removeAutomation(ruleId: string) {
    return this.rulesManager.removeAutomation(ruleId);
  }
  triggerAutomation(ruleId: string, signal?: AbortSignal) {
    return this.rulesManager.triggerAutomation(ruleId, signal);
  }
  dispatchAutomationEvent(event: TriggerEvent) {
    return this.rulesManager.dispatchAutomationEvent(event);
  }
  listExecutionHistory(sourceId?: string) {
    return this.rulesManager.listExecutionHistory(sourceId);
  }
  listNotifications(): readonly NotificationActionPayload[] {
    return [...this.notifications];
  }

  installApp(
    actorId: string,
    manifest: AppManifest,
    perms: readonly AppPermissionType[] = [],
    config?: Record<string, unknown>,
  ) {
    return this.appManager.installApp(actorId, manifest, perms, config);
  }

  getAppInstallProgress(id: string) {
    return this.appManager.getInstallProgress(id);
  }
  listApps(actorId: string, signal?: AbortSignal) {
    return this.appManager.listApps(actorId, signal);
  }
  appAccessoryManifest(actorId: string, id: string) {
    return this.appManager.accessoryManifest(actorId, id);
  }
  executeApp(actorId: string, id: string, action: AppAction, sig?: AbortSignal) {
    return this.appManager.executeApp(actorId, id, action, sig);
  }
  inspectApp(actorId: string, id: string, sig?: AbortSignal) {
    return this.appManager.inspectApp(actorId, id, sig);
  }
  operateApp(
    actorId: string,
    id: string,
    op: AppOperation,
    opt?: Record<string, unknown>,
    sig?: AbortSignal,
  ) {
    return this.appManager.operateApp(actorId, id, op, opt, sig);
  }
  listAppCatalog(filter?: AppCatalogFilter) {
    return this.appManager.listCatalog(filter);
  }
  getAppCatalogEntry(id: string) {
    return this.appManager.getCatalogEntry(id);
  }
  listMarketplace(filter?: AppCatalogFilter) {
    return this.appManager.listMarketplace(filter);
  }
  checkAppUpdate(id: string) {
    return this.appManager.checkAppUpdate(id);
  }
  updateApp(actorId: string, id: string, perms?: readonly AppPermissionType[], sig?: AbortSignal) {
    return this.appManager.updateApp(actorId, id, perms, sig);
  }
}
