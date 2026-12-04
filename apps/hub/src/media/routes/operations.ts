/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { ScopedLeaseManager } from '@haus/core/cluster';
import type {
  MediaActorContext,
  MediaClusterNodeCandidate,
  PhysicalMediaDevice,
  PlaybackProfileId,
} from '@haus/core/media';
import type { HubAuthService } from '../../auth/service.js';
import type { StandaloneHomeService } from '../../home/home.service.js';
import type { IPreferencesService } from '../../preferences/preferences.controller.js';
import type { LiveService } from '../../live/types.js';
import type { MediaClusterBridge } from '../cluster-bridge.js';
import {
  collectHomeDeviceAliases,
  ensureRouteDestinationsDiscovered,
  type HubMediaLanScanner,
} from '../media-discovery.js';
import { applyRouteStatusUpdate } from '../media-intercom.js';
import { prepareAndStartMediaRoute, type ActiveMediaRouteRecord } from '../media-overview.js';
import type { HubMediaRuntimeBridge } from '../media-runtime-bridge.js';
import type { ActiveExecutedRouteHandle } from './execution.js';
import type { MediaSenderSessionPool } from '../sender-pool.js';
interface RouteOperationsContext {
  readonly activeRoutes: Map<string, ActiveMediaRouteRecord>;
  readonly executedHandles: Map<string, ActiveExecutedRouteHandle>;
  readonly leaseManager: ScopedLeaseManager;
  readonly senderPool: MediaSenderSessionPool;
  readonly runtimeBridge: HubMediaRuntimeBridge;
  readonly maxActiveRoutes: number;
  readonly maxDestinations: number;
  readonly clusterBridge: () => MediaClusterBridge | undefined;
  readonly homeService: () => StandaloneHomeService | undefined;
  readonly lanScanner: () => HubMediaLanScanner | undefined;
  readonly preferencesService: () => IPreferencesService | undefined;
  readonly identity: () => ReturnType<HubAuthService['getIdentitySummary']> | undefined;
  readonly homeId: () => string;
  readonly synchronize: () => void;
  readonly devices: () => readonly PhysicalMediaDevice[];
  readonly publish: LiveService['publish'];
}

export class HubMediaRouteOperations {
  constructor(private readonly context: RouteOperationsContext) {}
  async startRoute(input: {
    readonly actor: MediaActorContext;
    readonly clientSessionId?: string;
    readonly sourceKind: ActiveMediaRouteRecord['sourceKind'];
    readonly sourceLabel: string;
    readonly destinationDeviceIds: readonly string[];
    readonly groupId?: string;
    readonly profile?: PlaybackProfileId;
    readonly initialVolumePct?: number;
    readonly initialMuted?: boolean;
    readonly gainAuthority?: 'auto' | 'software-pcm';
    readonly controllerIsRemote?: boolean;
    readonly authLeaseTtlMs?: number;
    readonly clusterNodes?: readonly MediaClusterNodeCandidate[];
  }): Promise<ActiveMediaRouteRecord> {
    if (this.context.clusterBridge()?.isLocalHubFenced()) throw new Error('hub_cluster_fenced');
    if (this.context.activeRoutes.size >= this.context.maxActiveRoutes)
      throw new Error('too_many_active_routes');
    if (input.destinationDeviceIds.length > this.context.maxDestinations)
      throw new Error('too_many_route_destinations');
    this.context.synchronize();
    const homeService = this.context.homeService();
    const resolveHomeId = (rawId: string) => homeService?.getDevice(rawId)?.id;
    const devices = await ensureRouteDestinationsDiscovered(
      this.context.lanScanner(),
      input.destinationDeviceIds,
      () => this.context.devices(),
      resolveHomeId,
    );
    const { record, handle } = await prepareAndStartMediaRoute({
      hubId: this.context.identity()?.hubId ?? 'hub-standalone-01',
      hubName: this.context.identity()?.name ?? 'Haus Hub',
      authoritativeHomeId: this.context.homeId(),
      devices,
      extraAliasesByHaDeviceId: homeService
        ? collectHomeDeviceAliases(homeService.listDevices())
        : undefined,
      resolveHomeDeviceId: resolveHomeId,
      leaseManager: this.context.leaseManager,
      senderPool: this.context.senderPool,
      preferencesService: this.context.preferencesService(),
      ...input,
      onStatusChange: (id, st, sinks, errs) =>
        applyRouteStatusUpdate(this.context.activeRoutes, id, st, sinks, errs),
      onMeter: (ev) =>
        this.context.publish('media-meters', { stateChanges: { [ev.routeId]: { ...ev } } }),
    });
    this.context.executedHandles.set(record.routeId, handle);
    this.context.activeRoutes.set(record.routeId, record);
    const clusterBridge = this.context.clusterBridge();
    if (clusterBridge?.hasTrustedPeers()) {
      void clusterBridge.broadcastOwnershipClaim({
        routeId: record.routeId,
        ownerHubId: record.lease.holderHubId,
        generation: record.lease.generation,
        destinationDeviceIds: record.destinationDeviceIds,
        sourceLabel: record.sourceLabel,
        updatedAtMs: Date.now(),
      });
    }
    this.context.publish('media');
    return record;
  }
  ingestRoutePcm(input: {
    readonly routeId: string;
    readonly actor: MediaActorContext;
    readonly interleavedFloat32: Float32Array;
    readonly channels: number;
    readonly ptsUs: number;
    readonly eof?: boolean;
  }) {
    return this.context.runtimeBridge.ingestRoutePcm({
      ...input,
      authoritativeHomeId: this.context.homeId(),
    });
  }
  async setRouteVolume(routeId: string, actor: MediaActorContext, volumePct: number) {
    return this.publishAfter(
      this.context.runtimeBridge.setRouteVolume({
        routeId,
        authoritativeHomeId: this.context.homeId(),
        actor,
        volumePct,
      }),
    );
  }
  async setRouteMute(routeId: string, actor: MediaActorContext, muted: boolean) {
    return this.publishAfter(
      this.context.runtimeBridge.setRouteMute({
        routeId,
        authoritativeHomeId: this.context.homeId(),
        actor,
        muted,
      }),
    );
  }
  async setRouteEndpointVolume(
    routeId: string,
    actor: MediaActorContext,
    deviceId: string,
    opts: { readonly volumePct?: number; readonly muted?: boolean },
  ) {
    return this.publishAfter(
      this.context.runtimeBridge.setRouteEndpointVolume({
        routeId,
        authoritativeHomeId: this.context.homeId(),
        actor,
        deviceId,
        ...opts,
      }),
    );
  }
  private async publishAfter<T>(work: Promise<T>): Promise<T> {
    const res = await work;
    this.context.publish('media');
    return res;
  }
  handleControllerDisconnected(routeId: string): ActiveMediaRouteRecord | undefined {
    const existing = this.context.activeRoutes.get(routeId);
    if (!existing) return undefined;
    if (existing.executionPlan.survivesControllerDisconnect) {
      const updated: ActiveMediaRouteRecord = {
        ...existing,
        controllerConnected: false,
        executionPlan: {
          ...existing.executionPlan,
          scenario: '9-autonomous-after-controller-disconnect',
        },
      };
      this.context.activeRoutes.set(routeId, updated);
      return updated;
    }
    void this.teardownRouteInternal(routeId);
    this.context.publish('media');
    return undefined;
  }
  async teardownRouteInternal(routeId: string): Promise<boolean> {
    const existing = this.context.activeRoutes.get(routeId);
    if (!existing) return false;
    await this.context.executedHandles
      .get(routeId)
      ?.stop()
      .catch(() => undefined);
    this.context.executedHandles.delete(routeId);
    this.context.leaseManager.releaseLease(
      existing.lease.resourceId,
      existing.lease.holderHubId,
      existing.lease.generation,
    );
    this.context.activeRoutes.delete(routeId);
    return true;
  }
  async stopRoute(routeId: string, actor?: MediaActorContext): Promise<boolean> {
    const existing = this.context.activeRoutes.get(routeId);
    if (!existing) return false;
    if (actor) {
      if (actor.homeId !== this.context.homeId()) throw new Error('cross_home_access_denied');
      if (actor.role !== 'admin' && existing.ownerUserId !== actor.userId)
        throw new Error('unauthorized_route_stop');
    }
    const stopped = await this.teardownRouteInternal(routeId);
    if (stopped) this.context.publish('media');
    return stopped;
  }
}
