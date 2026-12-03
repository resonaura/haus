/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Inject, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ScopedLeaseManager } from '@haus/core/cluster';
import {
  reconcileMediaInventory,
  type EndpointCalibrationRecord,
  type ExistingHomeMediaEntity,
  type HaMediaPlayerProjectionInput,
  type HubMediaReceiverConfig,
  type ManualIdentityRule,
  type MediaActorContext,
  type MediaClusterNodeCandidate,
  type MediaDiscoveryObservation,
  type PhysicalMediaDevice,
  type PlaybackProfileId,
  type SavedMediaGroup,
} from '@haus/core/media';
import { generateEphemeralMediaSecret, HausIntercomCoordinator, type ActiveIntercomCall, type HubReceiverCoordinator, type ReceiverCoordinatorStatus } from '@haus/media';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import type { HubAuthService } from '../auth/service.js';
import { ClusterLeaseService } from '../cluster/coordination/leases.js';
import { CommissioningService } from '../commissioning/service.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';
import { PREFERENCES_SERVICE, type IPreferencesService } from '../preferences/preferences.controller.js';
import { MediaClusterBridge } from './cluster-bridge.js';
import { CiaoMdnsPublisher } from './mdns-publisher.js';
import { collectHomeDeviceAliases, createProductionMediaLanScanner, ensureRouteDestinationsDiscovered, type HubMediaLanScanner } from './media-discovery.js';
import { applyRouteStatusUpdate, fenceMatchingStaleRoutes, reapExpiredAndFencedRoutes, reapExpiredIntercomCalls, revokeClientAndRestoreDucking, type CallOwnerRecord } from './media-intercom.js';
import { MediaIntercomOps } from './media-intercom-ops.js';
import { reconfigureLocalReceiver } from './receiver-config.js';
import { buildFullMediaOverview, evaluateMediaGroupSync, executeSafeTestTone, prepareAndStartMediaRoute, type ActiveMediaRouteRecord } from './media-overview.js';
import { HubMediaRuntimeBridge } from './media-runtime-bridge.js';
import { authorizeNearbyDestinationBounded, bootstrapHubMediaLifecycle, buildCameraIntercomEndpoint, ingestObservationBounded, syncHubMediaSources, upsertManualRuleBounded } from './media-sync.js';
import { probePhysicalAudioDevices, type PhysicalAudioDeviceDescriptor } from './physical-outputs.js';
import type { HubReceiverOutputSink } from './receiver-output.js';
import type { ActiveExecutedRouteHandle } from './route-executor.js';
import { MediaSenderSessionPool } from './sender-pool.js';

export type { ActiveMediaRouteRecord } from './media-overview.js';
export const HUB_MEDIA_SERVICE = 'HUB_MEDIA_SERVICE';

const MAX_OBSERVATIONS = 512;
const MAX_ACTIVE_ROUTES = 32;
const MAX_DESTINATIONS_PER_ROUTE = 32;
const MAX_MANUAL_RULES = 256;

@Injectable()
export class HubMediaService implements OnModuleInit, OnModuleDestroy {
  private readonly observations = new Map<string, MediaDiscoveryObservation>();
  private readonly homeEntities = new Map<string, ExistingHomeMediaEntity>();
  private readonly haPlayerStates = new Map<string, HaMediaPlayerProjectionInput>();
  private readonly manualRules: ManualIdentityRule[] = [];
  private readonly activeRoutes = new Map<string, ActiveMediaRouteRecord>();
  private readonly executedHandles = new Map<string, ActiveExecutedRouteHandle>();
  private readonly callOwners = new Map<string, CallOwnerRecord>();
  private readonly nearbyAuthorizations = new Map<string, Set<string>>();
  private readonly leaseManager = new ScopedLeaseManager();
  private readonly intercom = new HausIntercomCoordinator();
  private readonly sharedSecret = generateEphemeralMediaSecret();
  private readonly mdnsPublisher = new CiaoMdnsPublisher();
  private readonly senderPool = new MediaSenderSessionPool({
    defaultSharedSecret: this.sharedSecret,
  });
  private readonly runtimeBridge = new HubMediaRuntimeBridge({
    senderPool: this.senderPool,
    getDevices: () => this.listReconciledDevices(),
    getActiveRoutes: () => this.activeRoutes,
    getExecutedHandles: () => this.executedHandles,
  });
  private readonly intercomOps = new MediaIntercomOps({
    intercom: this.intercom,
    callOwners: this.callOwners,
    runtimeBridge: this.runtimeBridge,
    maxDestinations: MAX_DESTINATIONS_PER_ROUTE,
    getHomeId: () => this.getAuthoritativeHomeId(),
    publish: () => this.liveService?.publish('media'),
  });
  private localReceiver?: HubReceiverCoordinator;
  private receiverOutputSink?: HubReceiverOutputSink;
  private lanScanner?: HubMediaLanScanner;
  private unsubs: Array<() => void> = [];
  private pttReaperTimer?: ReturnType<typeof setInterval>;

  constructor(
    @Optional() @Inject(HUB_AUTH_SERVICE) private readonly authService?: HubAuthService,
    @Optional()
    @Inject(PREFERENCES_SERVICE)
    private readonly preferencesService?: IPreferencesService,
    @Optional() @Inject(LIVE_SERVICE) private readonly liveService?: LiveService,
    @Optional()
    @Inject(STANDALONE_HOME_SERVICE)
    private readonly homeService?: StandaloneHomeService,
    @Optional() @Inject(CommissioningService) private readonly commissioning?: CommissioningService,
    @Optional() @Inject(ClusterLeaseService) private readonly clusterLeases?: ClusterLeaseService,
    @Optional() @Inject(MediaClusterBridge) private readonly clusterBridge?: MediaClusterBridge,
  ) {}

  getAuthoritativeHomeId(): string {
    return this.authService?.getIdentitySummary().homeId ?? 'home-default';
  }
  getAuthorizedNearbyIdsForUser(userId: string): readonly string[] {
    return [...(this.nearbyAuthorizations.get(userId) ?? [])];
  }
  registerPeerTransportSecret(deviceId: string, sessionId: string, sharedSecret: string): void {
    this.senderPool.registerPeerTransportSecret(deviceId, sessionId, sharedSecret);
  }
  registerPhysicalLoopbackSink(deviceId: string, loopbackFilePath: string): void {
    this.senderPool.registerPhysicalLoopbackSink(deviceId, loopbackFilePath);
  }
  getActiveSenderSessionCount(): number {
    return this.senderPool.getActiveSessionCount();
  }
  getRouteExecutionHandle(routeId: string): ActiveExecutedRouteHandle | undefined {
    return this.executedHandles.get(routeId);
  }
  getActiveRouteRecord(routeId: string): ActiveMediaRouteRecord | undefined {
    return this.activeRoutes.get(routeId);
  }

  async onModuleInit(): Promise<void> {
    const boot = await bootstrapHubMediaLifecycle({
      authService: this.authService,
      preferencesService: this.preferencesService,
      clusterLeases: this.clusterLeases,
      homeService: this.homeService,
      sharedSecret: this.sharedSecret,
      mdnsPublisher: this.mdnsPublisher,
      intercom: this.intercom,
      onDestinationAudio: (destId, call, cleanPcm) => {
        void this.runtimeBridge.dispatchIntercomAudio(destId, call, cleanPcm);
      },
      onSyncInventory: () => this.syncHomeAndDiscoveryInventory(),
      onClientRevoked: (clientId, sessionId, fromPeer) => {
        void this.revokeClientMediaSessions(clientId, sessionId, !fromPeer);
      },
      onLeaseStopped: async () => {
        await this.fenceAllActiveRoutes();
      },
      onPublishState: () => this.liveService?.publish('media'),
      onReapExpired: () => {
        this.syncHomeAndDiscoveryInventory();
        const intercomChanged = reapExpiredIntercomCalls({
          callOwners: this.callOwners,
          intercom: this.intercom,
          runtimeBridge: this.runtimeBridge,
        });
        void reapExpiredAndFencedRoutes({
          activeRoutes: this.activeRoutes,
          clusterBridge: this.clusterBridge,
          teardownRoute: (id) => this.teardownRouteInternal(id),
        }).then((reaped) => {
          if (intercomChanged || reaped > 0) this.liveService?.publish('media');
        });
      },
    });
    this.localReceiver = boot.receiver;
    this.receiverOutputSink = boot.outputSink;
    this.unsubs = boot.unsubs;
    this.pttReaperTimer = boot.reaperTimer;
    this.lanScanner = createProductionMediaLanScanner(this.authService?.getIdentitySummary().hubId ?? 'hub-standalone-01', (obs) => this.ingestDiscoveryObservation(obs));
  }

  getReceiverOutputSink(): HubReceiverOutputSink | undefined {
    return this.receiverOutputSink;
  }

  private get homeId(): string {
    return this.getAuthoritativeHomeId();
  }
  private async stopOwnedRouteIds(ids: readonly string[]): Promise<number> {
    for (const id of ids) await this.teardownRouteInternal(id);
    if (ids.length > 0) this.liveService?.publish('media');
    return ids.length;
  }
  async fenceAllActiveRoutes(): Promise<number> {
    return this.stopOwnedRouteIds([...this.activeRoutes.keys()]);
  }
  async fenceStaleRoutes(input: { readonly routeId?: string; readonly destinationDeviceIds?: readonly string[]; readonly minGeneration: number }): Promise<number> {
    const count = await fenceMatchingStaleRoutes({
      activeRoutes: this.activeRoutes,
      teardownRoute: (id) => this.teardownRouteInternal(id),
      ...input,
    });
    if (count > 0) this.liveService?.publish('media');
    return count;
  }
  syncHomeAndDiscoveryInventory(now = Date.now()): void {
    syncHubMediaSources({
      hubId: this.authService?.getIdentitySummary().hubId ?? 'hub-standalone-01',
      now,
      homeService: this.homeService,
      commissioning: this.commissioning,
      upsertHomeEntity: (e, p) => this.upsertHomeMediaEntity(e, p),
      ingestObservation: (o) => this.ingestDiscoveryObservation(o),
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pttReaperTimer) clearInterval(this.pttReaperTimer);
    this.pttReaperTimer = undefined;
    for (const fn of this.unsubs) fn();
    this.unsubs = [];
    for (const handle of this.executedHandles.values()) await handle.stop().catch(() => undefined);
    this.executedHandles.clear();
    await this.runtimeBridge.destroy();
    await this.senderPool.destroy();
    await this.receiverOutputSink?.close();
    await this.localReceiver?.stop();
    await this.lanScanner?.stop();
    await this.mdnsPublisher.unpublishAll();
  }

  async revokeClientMediaSessions(clientId: string, sessionId?: string, propagateToPeers = true): Promise<void> {
    const changed = await revokeClientAndRestoreDucking({
      homeId: this.getAuthoritativeHomeId(),
      sourceHubId: this.authService?.getIdentitySummary().hubId ?? 'hub-standalone-01',
      propagateToPeers,
      clusterBridge: this.clusterBridge,
      clientId,
      sessionId,
      activeRoutes: this.activeRoutes,
      teardownRoute: (routeId) => this.teardownRouteInternal(routeId),
      callOwners: this.callOwners,
      intercom: this.intercom,
      runtimeBridge: this.runtimeBridge,
    });
    if (changed) this.liveService?.publish('media');
  }

  ingestDiscoveryObservation(obs: MediaDiscoveryObservation): void {
    ingestObservationBounded(this.observations, obs, MAX_OBSERVATIONS);
  }
  upsertHomeMediaEntity(entity: ExistingHomeMediaEntity, haProjection?: HaMediaPlayerProjectionInput): void {
    this.homeEntities.set(entity.entityId, entity);
    if (haProjection) this.haPlayerStates.set(entity.entityId, haProjection);
    if (entity.isCamera) this.intercom.registerEndpoint(buildCameraIntercomEndpoint(entity));
  }
  authorizeNearbyDevice(actor: MediaActorContext, deviceId: string): { readonly authorized: true } {
    return authorizeNearbyDestinationBounded(this.nearbyAuthorizations, this.getAuthoritativeHomeId(), actor, deviceId);
  }
  addManualIdentityRule(rule: ManualIdentityRule, actor?: MediaActorContext): ManualIdentityRule {
    return upsertManualRuleBounded(this.manualRules, rule, this.getAuthoritativeHomeId(), MAX_MANUAL_RULES, actor);
  }
  listReconciledDevices(now = Date.now()): readonly PhysicalMediaDevice[] {
    return reconcileMediaInventory({
      homeId: this.getAuthoritativeHomeId(),
      existingEntities: [...this.homeEntities.values()],
      observations: [...this.observations.values()],
      manualRules: this.manualRules,
      now,
    });
  }
  async listPhysicalAudioOutputs(): Promise<readonly PhysicalAudioDeviceDescriptor[]> {
    return probePhysicalAudioDevices();
  }

  async getFullMediaOverview(now = Date.now(), _actor?: MediaActorContext) {
    this.syncHomeAndDiscoveryInventory(now);
    return buildFullMediaOverview({
      preferencesService: this.preferencesService,
      devices: this.listReconciledDevices(now),
      activeRoutes: [...this.activeRoutes.values()],
      haPlayerStates: [...this.haPlayerStates.values()],
      receiver: this.localReceiver?.status(),
      intercomEndpoints: this.intercom.listEndpoints(),
      activeIntercomCalls: this.intercom.listActiveCalls(now),
    });
  }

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
    if (this.clusterBridge?.isLocalHubFenced()) throw new Error('hub_cluster_fenced');
    if (this.activeRoutes.size >= MAX_ACTIVE_ROUTES) throw new Error('too_many_active_routes');
    if (input.destinationDeviceIds.length > MAX_DESTINATIONS_PER_ROUTE) throw new Error('too_many_route_destinations');
    this.syncHomeAndDiscoveryInventory();
    const resolveHomeId = (rawId: string) => this.homeService?.getDevice(rawId)?.id;
    const devices = await ensureRouteDestinationsDiscovered(this.lanScanner, input.destinationDeviceIds, () => this.listReconciledDevices(), resolveHomeId);
    const { record, handle } = await prepareAndStartMediaRoute({
      hubId: this.authService?.getIdentitySummary().hubId ?? 'hub-standalone-01',
      hubName: this.authService?.getIdentitySummary().name ?? 'Haus Hub',
      authoritativeHomeId: this.getAuthoritativeHomeId(),
      devices,
      extraAliasesByHaDeviceId: this.homeService ? collectHomeDeviceAliases(this.homeService.listDevices()) : undefined,
      resolveHomeDeviceId: resolveHomeId,
      leaseManager: this.leaseManager,
      senderPool: this.senderPool,
      preferencesService: this.preferencesService,
      ...input,
      onStatusChange: (id, st, sinks, errs) => applyRouteStatusUpdate(this.activeRoutes, id, st, sinks, errs),
      onMeter: (ev) => this.liveService?.publish('media-meters', { stateChanges: { [ev.routeId]: { ...ev } } }),
    });
    this.executedHandles.set(record.routeId, handle);
    this.activeRoutes.set(record.routeId, record);
    if (this.clusterBridge?.hasTrustedPeers()) {
      void this.clusterBridge.broadcastOwnershipClaim({
        routeId: record.routeId,
        ownerHubId: record.lease.holderHubId,
        generation: record.lease.generation,
        destinationDeviceIds: record.destinationDeviceIds,
        sourceLabel: record.sourceLabel,
        updatedAtMs: Date.now(),
      });
    }
    this.liveService?.publish('media');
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
    return this.runtimeBridge.ingestRoutePcm({
      ...input,
      authoritativeHomeId: this.getAuthoritativeHomeId(),
    });
  }

  async setRouteVolume(routeId: string, actor: MediaActorContext, volumePct: number) {
    return this.publishAfter(
      this.runtimeBridge.setRouteVolume({
        routeId,
        authoritativeHomeId: this.getAuthoritativeHomeId(),
        actor,
        volumePct,
      }),
    );
  }
  async setRouteMute(routeId: string, actor: MediaActorContext, muted: boolean) {
    return this.publishAfter(
      this.runtimeBridge.setRouteMute({
        routeId,
        authoritativeHomeId: this.getAuthoritativeHomeId(),
        actor,
        muted,
      }),
    );
  }
  async setRouteEndpointVolume(routeId: string, actor: MediaActorContext, deviceId: string, opts: { readonly volumePct?: number; readonly muted?: boolean }) {
    return this.publishAfter(
      this.runtimeBridge.setRouteEndpointVolume({
        routeId,
        authoritativeHomeId: this.getAuthoritativeHomeId(),
        actor,
        deviceId,
        ...opts,
      }),
    );
  }

  private async publishAfter<T>(work: Promise<T>): Promise<T> {
    const res = await work;
    this.liveService?.publish('media');
    return res;
  }

  async emergencyStopAll(actor: MediaActorContext): Promise<{ readonly stoppedRoutes: number; readonly stoppedCalls: number }> {
    const stoppedRoutes = await this.runtimeBridge.emergencyStopOwnedRoutes({
      authoritativeHomeId: this.getAuthoritativeHomeId(),
      actor,
      teardownRoute: (id) => this.teardownRouteInternal(id),
    });
    const stoppedCalls = this.emergencyStopIntercom(actor);
    if (stoppedRoutes > 0) this.liveService?.publish('media');
    return { stoppedRoutes, stoppedCalls };
  }

  handleControllerDisconnected(routeId: string): ActiveMediaRouteRecord | undefined {
    const existing = this.activeRoutes.get(routeId);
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
      this.activeRoutes.set(routeId, updated);
      return updated;
    }
    void this.teardownRouteInternal(routeId);
    this.liveService?.publish('media');
    return undefined;
  }

  private async teardownRouteInternal(routeId: string): Promise<boolean> {
    const existing = this.activeRoutes.get(routeId);
    if (!existing) return false;
    await this.executedHandles
      .get(routeId)
      ?.stop()
      .catch(() => undefined);
    this.executedHandles.delete(routeId);
    this.leaseManager.releaseLease(existing.lease.resourceId, existing.lease.holderHubId, existing.lease.generation);
    this.activeRoutes.delete(routeId);
    return true;
  }

  async stopRoute(routeId: string, actor?: MediaActorContext): Promise<boolean> {
    const existing = this.activeRoutes.get(routeId);
    if (!existing) return false;
    if (actor) {
      if (actor.homeId !== this.getAuthoritativeHomeId()) throw new Error('cross_home_access_denied');
      if (actor.role !== 'admin' && existing.ownerUserId !== actor.userId) throw new Error('unauthorized_route_stop');
    }
    const stopped = await this.teardownRouteInternal(routeId);
    if (stopped) this.liveService?.publish('media');
    return stopped;
  }

  evaluateGroupSync(group: SavedMediaGroup, calibrations: Readonly<Record<string, EndpointCalibrationRecord>>) {
    return evaluateMediaGroupSync(group, calibrations, this.listReconciledDevices());
  }

  async updateLocalReceiverConfig(next: HubMediaReceiverConfig, actor?: MediaActorContext): Promise<ReceiverCoordinatorStatus | undefined> {
    const res = await reconfigureLocalReceiver({ receiver: this.localReceiver, clusterBridge: this.clusterBridge, homeId: this.getAuthoritativeHomeId(), next, actor });
    this.liveService?.publish('media');
    return res;
  }

  startIntercom(input: Parameters<MediaIntercomOps['start']>[0]): ActiveIntercomCall {
    return this.intercomOps.start(input);
  }

  processIntercomPcmFrame(callId: string, micSamples: Float32Array, speakerReference?: Float32Array) {
    return this.intercomOps.processPcmFrame(callId, micSamples, speakerReference);
  }

  processIntercomUplinkAudio(input: Parameters<MediaIntercomOps['processUplinkAudio']>[0]) {
    return this.intercomOps.processUplinkAudio(input);
  }

  heartbeatIntercom(callId: string, actor: MediaActorContext, pttPressed: boolean) {
    return this.intercomOps.heartbeat(callId, actor, pttPressed);
  }

  setIntercomMuted(callId: string, actor: MediaActorContext, muted: boolean) {
    return this.intercomOps.setMuted(callId, actor, muted);
  }

  endIntercom(callId: string, actor?: MediaActorContext): boolean {
    return this.intercomOps.end(callId, actor);
  }

  emergencyStopIntercom(actor?: MediaActorContext): number {
    return this.intercomOps.emergencyStop(actor);
  }

  openExternalTalkbackSession(input: Parameters<HubMediaRuntimeBridge['openExternalTalkbackSession']>[0]) {
    return this.runtimeBridge.openExternalTalkbackSession(input);
  }

  playSafeTestTone(input: { readonly actor: MediaActorContext; readonly targetDeviceId: string; readonly role: string; readonly levelDbfs: number }) {
    return executeSafeTestTone({
      hubId: this.authService?.getIdentitySummary().hubId ?? 'hub-standalone-01',
      authoritativeHomeId: this.getAuthoritativeHomeId(),
      devices: this.listReconciledDevices(),
      ...input,
    });
  }

  resolveCameraTalkback(input: Parameters<HausIntercomCoordinator['resolveCameraTalkRoute']>[0]) {
    return this.intercom.resolveCameraTalkRoute(input);
  }
}
