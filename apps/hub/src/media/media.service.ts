/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { HubMediaRouteOperations } from './routes/operations.js';
import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ScopedLeaseManager } from '@haus/core/cluster';
import {
  reconcileMediaInventory,
  type CalibrationTargetSpeaker,
  type DeviceAudioProfile,
  type EndpointCalibrationRecord,
  type ExistingHomeMediaEntity,
  type HaMediaPlayerProjectionInput,
  type HubMediaReceiverConfig,
  type ManualIdentityRule,
  type MediaActorContext,
  type MediaDiscoveryObservation,
  type PhysicalMediaDevice,
  type SavedMediaGroup,
} from '@haus/core/media';
import {
  generateEphemeralMediaSecret,
  HausIntercomCoordinator,
  type ActiveIntercomCall,
  type HubReceiverCoordinator,
} from '@haus/media';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import type { HubAuthService } from '../auth/service.js';
import { ClusterLeaseService } from '../cluster/coordination/leases.js';
import { CommissioningService } from '../commissioning/service.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';
import {
  PREFERENCES_SERVICE,
  type IPreferencesService,
} from '../preferences/preferences.controller.js';
import { MediaClusterBridge } from './cluster-bridge.js';
import { HubAirPlayPairingManager } from './airplay/pairing.js';
import { CiaoMdnsPublisher } from './mdns-publisher.js';
import { createProductionMediaLanScanner, type HubMediaLanScanner } from './media-discovery.js';
import {
  fenceMatchingStaleRoutes,
  reapExpiredHubMedia,
  revokeClientAndRestoreDucking,
  type CallOwnerRecord,
} from './media-intercom.js';
import { MediaIntercomOps } from './media-intercom-ops.js';
import { reconfigureLocalReceiver } from './receiver-config.js';
import {
  buildFullMediaOverview,
  evaluateMediaGroupSync,
  type ActiveMediaRouteRecord,
} from './media-overview.js';
import {
  buildLocalHubReceiverObservations,
  emitIsolatedCalibrationChirpToSpeaker,
  executeRealSafeTestTone,
  listPersistedDeviceProfiles,
  savePersistedDeviceProfile,
  type SafeTestToneRequestInput,
} from './outputs/device-profiles.js';
import { HubMediaRuntimeBridge } from './media-runtime-bridge.js';
import {
  authorizeNearbyDestinationBounded,
  bootstrapHubMediaLifecycle,
  buildCameraIntercomEndpoint,
  ingestObservationBounded,
  syncHubMediaSources,
  upsertManualRuleBounded,
} from './media-sync.js';
import {
  probePhysicalAudioDevices,
  type PhysicalAudioDeviceDescriptor,
} from './physical-outputs.js';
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
  readonly airplayPairing = new HubAirPlayPairingManager();
  private readonly senderPool = new MediaSenderSessionPool({
    defaultSharedSecret: this.sharedSecret,
    getAirPlayPairing: (id, h, p) => this.airplayPairing.findCredentials(id, h, p),
  });
  private readonly runtimeBridge = new HubMediaRuntimeBridge({
    senderPool: this.senderPool,
    getDevices: () => this.listReconciledDevices(),
    getActiveRoutes: () => this.activeRoutes,
    getExecutedHandles: () => this.executedHandles,
  });
  private readonly routeOps = new HubMediaRouteOperations({
    activeRoutes: this.activeRoutes,
    executedHandles: this.executedHandles,
    leaseManager: this.leaseManager,
    senderPool: this.senderPool,
    runtimeBridge: this.runtimeBridge,
    maxActiveRoutes: MAX_ACTIVE_ROUTES,
    maxDestinations: MAX_DESTINATIONS_PER_ROUTE,
    clusterBridge: () => this.clusterBridge,
    homeService: () => this.homeService,
    lanScanner: () => this.lanScanner,
    preferencesService: () => this.preferencesService,
    identity: () => this.authService?.getIdentitySummary(),
    homeId: () => this.getAuthoritativeHomeId(),
    synchronize: () => this.syncHomeAndDiscoveryInventory(),
    devices: () => this.listReconciledDevices(),
    publish: (...args) => this.liveService?.publish(...args),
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
  getActiveSenderSessionCount = (): number => this.senderPool.getActiveSessionCount();
  getRouteExecutionHandle = (routeId: string) => this.executedHandles.get(routeId);
  getActiveRouteRecord = (routeId: string) => this.activeRoutes.get(routeId);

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
      onReapExpired: () =>
        reapExpiredHubMedia({
          syncInventory: () => this.syncHomeAndDiscoveryInventory(),
          callOwners: this.callOwners,
          intercom: this.intercom,
          runtimeBridge: this.runtimeBridge,
          activeRoutes: this.activeRoutes,
          clusterBridge: this.clusterBridge,
          teardownRoute: (id) => this.teardownRouteInternal(id),
          publishMedia: () => this.liveService?.publish('media'),
        }),
    });
    this.localReceiver = boot.receiver;
    this.receiverOutputSink = boot.outputSink;
    this.senderPool.registerPeerTransportSecret(
      `discovered:haus-native:haus-hub:${this.hubId}`,
      `hub-rx:${this.hubId}`,
      this.sharedSecret,
    );
    this.unsubs = boot.unsubs;
    this.pttReaperTimer = boot.reaperTimer;
    this.lanScanner = createProductionMediaLanScanner(this.hubId, (obs) =>
      this.ingestDiscoveryObservation(obs),
    );
  }

  getReceiverOutputSink = (): HubReceiverOutputSink | undefined => this.receiverOutputSink;

  private get hubId(): string {
    return this.authService?.getIdentitySummary().hubId ?? 'hub-standalone-01';
  }
  async fenceAllActiveRoutes(): Promise<number> {
    const ids = [...this.activeRoutes.keys()];
    for (const id of ids) await this.teardownRouteInternal(id);
    if (ids.length > 0) this.liveService?.publish('media');
    return ids.length;
  }
  async fenceStaleRoutes(
    input: Pick<
      Parameters<typeof fenceMatchingStaleRoutes>[0],
      'routeId' | 'destinationDeviceIds' | 'minGeneration'
    >,
  ): Promise<number> {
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
      hubId: this.hubId,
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
    await this.airplayPairing.destroy();
    await this.receiverOutputSink?.close();
    await this.localReceiver?.stop();
    await this.lanScanner?.stop();
    await this.mdnsPublisher.unpublishAll();
  }

  async revokeClientMediaSessions(
    clientId: string,
    sessionId?: string,
    propagateToPeers = true,
  ): Promise<void> {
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
  upsertHomeMediaEntity(
    entity: ExistingHomeMediaEntity,
    haProjection?: HaMediaPlayerProjectionInput,
  ): void {
    this.homeEntities.set(entity.entityId, entity);
    if (haProjection) this.haPlayerStates.set(entity.entityId, haProjection);
    if (entity.isCamera) this.intercom.registerEndpoint(buildCameraIntercomEndpoint(entity));
  }
  authorizeNearbyDevice(actor: MediaActorContext, deviceId: string): { readonly authorized: true } {
    return authorizeNearbyDestinationBounded(
      this.nearbyAuthorizations,
      this.getAuthoritativeHomeId(),
      actor,
      deviceId,
    );
  }
  addManualIdentityRule(rule: ManualIdentityRule, actor?: MediaActorContext): ManualIdentityRule {
    return upsertManualRuleBounded(
      this.manualRules,
      rule,
      this.getAuthoritativeHomeId(),
      MAX_MANUAL_RULES,
      actor,
    );
  }
  listReconciledDevices(now = Date.now()): readonly PhysicalMediaDevice[] {
    const homeId = this.getAuthoritativeHomeId();
    return reconcileMediaInventory({
      homeId,
      existingEntities: [...this.homeEntities.values()],
      observations: [
        ...this.observations.values(),
        ...buildLocalHubReceiverObservations(this.hubId, homeId, this.localReceiver?.status(), now),
      ],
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
  startRoute(
    input: Parameters<HubMediaRouteOperations['startRoute']>[0],
  ): Promise<ActiveMediaRouteRecord> {
    return this.routeOps.startRoute(input);
  }
  ingestRoutePcm(input: Parameters<HubMediaRouteOperations['ingestRoutePcm']>[0]) {
    return this.routeOps.ingestRoutePcm(input);
  }
  setRouteVolume(routeId: string, actor: MediaActorContext, volumePct: number) {
    return this.routeOps.setRouteVolume(routeId, actor, volumePct);
  }
  setRouteMute(routeId: string, actor: MediaActorContext, muted: boolean) {
    return this.routeOps.setRouteMute(routeId, actor, muted);
  }
  setRouteEndpointVolume(
    routeId: string,
    actor: MediaActorContext,
    deviceId: string,
    opts: { readonly volumePct?: number; readonly muted?: boolean },
  ) {
    return this.routeOps.setRouteEndpointVolume(routeId, actor, deviceId, opts);
  }
  async emergencyStopAll(actor: MediaActorContext) {
    const stoppedRoutes = await this.runtimeBridge.emergencyStopOwnedRoutes({
      authoritativeHomeId: this.getAuthoritativeHomeId(),
      actor,
      teardownRoute: (id) => this.teardownRouteInternal(id),
    });
    const stoppedCalls = this.emergencyStopIntercom(actor);
    if (stoppedRoutes > 0) this.liveService?.publish('media');
    return { stoppedRoutes, stoppedCalls };
  }
  handleControllerDisconnected(routeId: string) {
    return this.routeOps.handleControllerDisconnected(routeId);
  }
  private teardownRouteInternal(routeId: string) {
    return this.routeOps.teardownRouteInternal(routeId);
  }
  stopRoute(routeId: string, actor?: MediaActorContext) {
    return this.routeOps.stopRoute(routeId, actor);
  }
  evaluateGroupSync(
    group: SavedMediaGroup,
    calibrations: Readonly<Record<string, EndpointCalibrationRecord>>,
  ) {
    return evaluateMediaGroupSync(group, calibrations, this.listReconciledDevices());
  }
  async updateLocalReceiverConfig(next: HubMediaReceiverConfig, actor?: MediaActorContext) {
    const res = await reconfigureLocalReceiver({
      receiver: this.localReceiver,
      outputSink: this.receiverOutputSink,
      preferencesService: this.preferencesService,
      clusterBridge: this.clusterBridge,
      homeId: this.getAuthoritativeHomeId(),
      next,
      actor,
    });
    this.liveService?.publish('media');
    return res;
  }
  getDeviceProfiles() {
    return listPersistedDeviceProfiles(this.preferencesService);
  }
  async upsertDeviceProfile(profile: DeviceAudioProfile, actor: MediaActorContext) {
    const saved = await savePersistedDeviceProfile({
      preferencesService: this.preferencesService,
      authoritativeHomeId: this.getAuthoritativeHomeId(),
      actor,
      profile,
    });
    this.liveService?.publish('media');
    return saved;
  }
  emitCalibrationChirp(
    target: CalibrationTargetSpeaker,
    chirpPcm: Float32Array,
    sampleRate: number,
    routeId?: string,
  ) {
    const activeRoute = routeId ? this.activeRoutes.get(routeId) : undefined;
    return emitIsolatedCalibrationChirpToSpeaker({
      routeId,
      target,
      chirpPcm,
      sampleRate,
      devices: this.listReconciledDevices(),
      activeHandle: routeId ? this.executedHandles.get(routeId) : undefined,
      activeRouteDestinations: activeRoute?.destinationDeviceIds,
      senderPool: this.senderPool,
      outputSink: this.receiverOutputSink,
    });
  }
  startIntercom(input: Parameters<MediaIntercomOps['start']>[0]): ActiveIntercomCall {
    return this.intercomOps.start(input);
  }
  processIntercomPcmFrame(
    callId: string,
    micSamples: Float32Array,
    speakerReference?: Float32Array,
  ) {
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
  openExternalTalkbackSession(
    input: Parameters<HubMediaRuntimeBridge['openExternalTalkbackSession']>[0],
  ) {
    return this.runtimeBridge.openExternalTalkbackSession(input);
  }
  async playSafeTestTone(input: SafeTestToneRequestInput) {
    this.syncHomeAndDiscoveryInventory();
    return executeRealSafeTestTone({
      hubId: this.hubId,
      authoritativeHomeId: this.getAuthoritativeHomeId(),
      devices: this.listReconciledDevices(),
      deviceProfiles: await this.getDeviceProfiles(),
      senderPool: this.senderPool,
      outputSink: this.receiverOutputSink,
      homeService: this.homeService,
      ...input,
    });
  }
  resolveCameraTalkback(input: Parameters<HausIntercomCoordinator['resolveCameraTalkRoute']>[0]) {
    return this.intercom.resolveCameraTalkRoute(input);
  }
}
