/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { isDeepStrictEqual } from 'node:util';
import type { Apps, AppOperation, AppOperationResult } from '@haus/apps';
import { EndpointReadings, LiveDevicePublisher, type LiveStateChange } from './readings.js';
import { HomeCommands } from './commands.js';
import { HomeStatsTracker } from './home-stats.js';
import type { StatsStore } from '../stats/stats.store.js';
import type { StatsCollector } from '../stats/stats.collector.js';
import type { LiveService } from '../live/types.js';
import { NativeCoreBridge } from '../platform/native.js';
import {
  AutonomousNetworkRecoveryManager,
  HausNetworkScheduler,
  UnifiedDiscoveryCoordinator,
  type AtomicRoomMoveCoordinator,
  type DeviceRegistry,
  type EntityActionQueue,
  type ExecutionHistoryRecord,
  type HausAutomationRule,
  type HausScene,
  type HausScript,
  type LiveDeltaEnvelope,
  type NotificationActionPayload,
  type Room,
  type StateSyncMetrics,
  type TriggerEvent,
} from '@haus/core';

export interface HomeNetworkRuntime {
  readonly scheduler: HausNetworkScheduler;
  readonly recovery: AutonomousNetworkRecoveryManager;
  readonly discovery: UnifiedDiscoveryCoordinator;
  readonly native: NativeCoreBridge;
  getSyncReplay(sinceRevision: number): LiveDeltaEnvelope;
  getSyncMetrics(): StateSyncMetrics;
  /** Live-state journal position for the Haus Sync Protocol `state` stream (Phase 78 §25). */
  getHomeRevision(): number;
  getStateChanges(sinceHomeRevision: number, limit: number): LiveStateChange[];
  dispose(): void;
}
import type { InstalledAppEntry } from './app-driver.js';
import {
  attachHomeAppCoordinator,
  loadAndApplyHomeSnapshot,
  type HomeClusterCoordinator,
  type HomeSnapshotApplyTargets,
} from './cluster-apps.js';
import { createHomeRulesRuntime } from './home-rules.js';
import { HomeRoomsManager } from './rooms.js';
import { createSceneMemberDispatcher } from './scene-dispatch.js';
import type { StandaloneHomePersistence } from './home.persistence.js';
import type { AppSupervisor } from './supervisor.js';
import { createAdaptiveLightingEngine } from './adaptive/wire.js';

export function createHomeIoPipeline(deps: {
  readonly devices: DeviceRegistry;
  readonly actionQueue: EntityActionQueue;
  readonly endpointStates: Map<string, Record<string, unknown>>;
  readonly deviceListeners: Set<() => void>;
  readonly persistence: StandaloneHomePersistence;
  readonly clusterCoordinator: HomeClusterCoordinator;
  readonly resolveEndpointId: (ref: string) => string;
  readonly dispatchAutomationEvent: (
    event: TriggerEvent,
  ) => Promise<readonly ExecutionHistoryRecord[]>;
  readonly statsCollector?: StatsCollector;
  readonly statsStore?: StatsStore;
  readonly liveService?: LiveService;
}) {
  const statsTracker = new HomeStatsTracker({
    listDevices: () => deps.devices.listDevices(),
    getDeviceByEndpoint: (id) => deps.devices.getDeviceByEndpointId(id),
    persistence: deps.persistence,
    getCollector: () => deps.statsCollector,
    getStatsStore: () => deps.statsStore,
  });
  const nativeBridge = new NativeCoreBridge();
  const onStateUpdated = (
    endpointId: string,
    fullState: Record<string, unknown>,
    patch: Record<string, unknown>,
  ) => {
    nativeBridge.recordStatePatch(endpointId, patch);
    statsTracker.recordUpdate(endpointId, fullState, patch);
    deps.clusterCoordinator.scheduleCacheSync(`endpoint:${endpointId}`);
  };
  const livePublisher = new LiveDevicePublisher(deps.liveService, deps.deviceListeners);
  const endpointReadings = new EndpointReadings(
    deps.endpointStates,
    deps.persistence,
    (endpointId, fullState, patch) => {
      livePublisher.publishState(endpointId, fullState, patch);
      onStateUpdated(endpointId, fullState, patch);
    },
  );
  const commands = new HomeCommands(
    deps.devices,
    deps.actionQueue,
    deps.endpointStates,
    deps.persistence,
    deps.resolveEndpointId,
    (epId, state, patch) => livePublisher.publishState(epId, state, patch),
    deps.dispatchAutomationEvent,
    onStateUpdated,
    (dev, epId, cap, cmd, params) =>
      deps.clusterCoordinator.forwardDeviceCommand(dev, epId, cap, cmd, params),
  );
  const network: HomeNetworkRuntime = {
    scheduler: new HausNetworkScheduler(),
    recovery: new AutonomousNetworkRecoveryManager(),
    discovery: new UnifiedDiscoveryCoordinator(),
    native: nativeBridge,
    getSyncReplay: (sinceRevision) => livePublisher.getReplaySince(sinceRevision),
    getSyncMetrics: () => livePublisher.getSyncMetrics(),
    getHomeRevision: () => livePublisher.getHomeRevision(),
    getStateChanges: (since, limit) => livePublisher.getStateChanges(since, limit),
    dispose: () => nativeBridge.dispose(),
  };
  return {
    statsTracker,
    livePublisher,
    endpointReadings,
    commands,
    network,
  };
}

export interface HomeWiringDeps {
  readonly devices: DeviceRegistry;
  readonly roomCoordinator: AtomicRoomMoveCoordinator;
  readonly rooms: Map<string, Room>;
  readonly endpointStates: Map<string, Record<string, unknown>>;
  readonly scenes: Map<string, HausScene>;
  readonly scripts: Map<string, HausScript>;
  readonly automations: Map<string, HausAutomationRule>;
  readonly installedApps: Map<string, InstalledAppEntry>;
  readonly notifications: NotificationActionPayload[];
  readonly persistence: StandaloneHomePersistence;
  readonly statsCollector?: StatsCollector;
  readonly liveService?: LiveService;
  readonly apps: Apps;
  readonly appSupervisor: AppSupervisor;
  readonly clusterCoordinator: HomeClusterCoordinator;
  readonly resolveEndpointId: (id: string) => string;
  readonly getEndpointProperty: (epId: string, prop: string) => unknown;
  readonly executeDeviceCommand: (
    id: string,
    cap: string,
    cmd: string,
    params?: Record<string, unknown>,
    dispatch?: boolean,
  ) => Promise<unknown>;
  readonly activateScene: (id: string, sig?: AbortSignal) => Promise<unknown>;
  readonly executeScript: (id: string, sig?: AbortSignal) => Promise<unknown>;
  readonly operateApp: (
    appId: string,
    op: AppOperation,
    opts?: Record<string, unknown>,
  ) => Promise<AppOperationResult>;
  readonly registerAlias: (alias: string, canonicalId: string) => Promise<void>;
  readonly publishDevices: () => void;
  readonly publishState?: (
    endpointId: string,
    state: Record<string, unknown>,
    patch?: Record<string, unknown>,
  ) => void;
  readonly isAppRunning?: (appId: string) => boolean;
}

import { sanitizeAdaptiveLightingConfig, type AdaptiveLightingConfig } from '@haus/core/optimistic';

export function initializeHomeRulesAndCluster(deps: HomeWiringDeps) {
  const applySceneMember = createSceneMemberDispatcher({
    devices: deps.devices,
    resolveEndpointId: deps.resolveEndpointId,
    executeDeviceCommand: deps.executeDeviceCommand,
  });
  const runtime = createHomeRulesRuntime(
    {
      getEndpointState: deps.getEndpointProperty,
      executeDeviceCommand: (id, cap, cmd, p) =>
        deps.executeDeviceCommand(id, cap, cmd, p, false).then(() => undefined),
      applySceneMember,
      sceneMemberTimeoutMs: 2_500,
      activateScene: (id, sig) => deps.activateScene(id, sig).then(() => undefined),
      callScript: (id, _p, sig) => deps.executeScript(id, sig).then(() => undefined),
      sendNotification: async (payload) => {
        deps.notifications.push(payload);
      },
      now: () => new Date(),
    },
    {
      scenes: deps.scenes,
      scripts: deps.scripts,
      automations: deps.automations,
      roomCoordinator: deps.roomCoordinator,
      persistence: deps.persistence,
      resolveEndpointId: deps.resolveEndpointId,
      getStatsCollector: () => deps.statsCollector,
      liveService: deps.liveService,
      onConfigChanged: (resourceId) => deps.clusterCoordinator.scheduleConfigSync(resourceId),
    },
  );
  const roomManager = new HomeRoomsManager({
    rooms: deps.rooms,
    devices: deps.devices,
    roomCoordinator: deps.roomCoordinator,
    persistence: deps.persistence,
    scenes: deps.scenes,
    scripts: deps.scripts,
    automations: deps.automations,
    onAutomationUpdated: (rule) => runtime.automationEngine.updateRule(rule),
    publishDevices: deps.publishDevices,
    registerAlias: deps.registerAlias,
    liveService: deps.liveService,
    onConfigChanged: (resourceId) =>
      deps.clusterCoordinator.scheduleConfigSync(resourceId, { deferIfApplying: true }),
  });
  const snapshotTargets = (): HomeSnapshotApplyTargets => ({
    devices: deps.devices,
    roomCoordinator: deps.roomCoordinator,
    rooms: deps.rooms,
    endpointStates: deps.endpointStates,
    scenes: deps.scenes,
    scripts: deps.scripts,
    automations: deps.automations,
    automationEngine: runtime.automationEngine,
    installedApps: deps.installedApps,
  });
  attachHomeAppCoordinator({
    coordinator: deps.clusterCoordinator,
    installedApps: deps.installedApps,
    apps: deps.apps,
    persistence: deps.persistence,
    supervisor: deps.appSupervisor,
    liveService: deps.liveService,
    operateApp: deps.operateApp,
    isAppRunning: deps.isAppRunning,
    reloadHomeSnapshot: async () => {
      await loadAndApplyHomeSnapshot(deps.persistence, snapshotTargets(), { pruneMissing: true });
      deps.publishDevices();
    },
    reloadEndpointStates: async () => {
      const rows = await deps.persistence.loadEndpointStatesOnly();
      for (const [epId, nextState] of rows) {
        const prev = deps.endpointStates.get(epId);
        if (!isDeepStrictEqual(prev, nextState)) {
          deps.endpointStates.set(epId, nextState);
          if (deps.publishState) deps.publishState(epId, nextState);
          else deps.publishDevices();
        }
      }
    },
  });
  const persistSeededRooms = async () => {
    const existingRows = await deps.persistence.listByKind<Room>('room');
    const persistedIds = new Set(existingRows.map((row) => row.entryId));
    for (const room of deps.rooms.values()) {
      if (!room.id || room.id === 'unassigned' || persistedIds.has(room.id)) continue;
      await deps.persistence.save('room', room.id, room);
    }
  };
  const adaptiveLighting = createAdaptiveLightingEngine({
    devices: deps.devices,
    endpointStates: deps.endpointStates,
    persistence: deps.persistence,
    resolveEndpointId: deps.resolveEndpointId,
    executeDeviceCommand: deps.executeDeviceCommand,
    liveService: deps.liveService,
    onConfigChanged: (resourceId) => deps.clusterCoordinator.scheduleConfigSync(resourceId),
  });
  return {
    ...runtime,
    roomManager,
    adaptiveLighting,
    loadAndApply: async () => {
      const snap = await loadAndApplyHomeSnapshot(deps.persistence, snapshotTargets());
      const rows = await deps.persistence.listByKind<unknown>('adaptive_lighting');
      const entries: Array<[string, AdaptiveLightingConfig]> = [];
      for (const row of rows) {
        const cfg = sanitizeAdaptiveLightingConfig(row.value);
        if (cfg) entries.push([row.entryId, cfg]);
      }
      adaptiveLighting.hydrate(entries);
      await persistSeededRooms();
      return snap;
    },
  };
}
