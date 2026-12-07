/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DiscoveredCandidate, HausDevice } from '@haus/core';
import type {
  ExistingHomeMediaEntity,
  HaMediaPlayerProjectionInput,
  IntercomEndpointDescriptor,
  MediaDiscoveryObservation,
  MediaProtocolId,
} from '@haus/core/media';
import type { HubAuthService } from '../auth/service.js';
import type { ClusterLeaseService } from '../cluster/coordination/leases.js';
import {
  loadOrCreateAirPlayIdentityKeypair,
  HubReceiverCoordinator,
  type MdnsServicePublisher,
} from '@haus/media';
import type { IPreferencesService } from '../preferences/preferences.controller.js';
import {
  authorizeMediaAction,
  sanitizeMediaReceivers,
  type HubMediaReceiverConfig,
} from '@haus/core/media';
import type { StandaloneHomeService } from '../home/home.service.js';
import type { CommissioningService } from '../commissioning/service.js';
import { buildDefaultReceiverConfig } from './media-overview.js';
import { extractHomeDeviceMediaRefs } from './media-discovery.js';
import { HubReceiverOutputSink } from './receiver-output.js';

const distributedRevocationListeners = new Set<
  (ev: {
    readonly homeId: string;
    readonly sourceHubId: string;
    readonly clientId: string;
    readonly sessionId?: string;
  }) => void
>();

export function broadcastDistributedMediaRevocation(ev: {
  readonly homeId: string;
  readonly sourceHubId: string;
  readonly clientId: string;
  readonly sessionId?: string;
}): void {
  for (const listener of distributedRevocationListeners) {
    try {
      listener(ev);
    } catch {
      // Isolate listener failures across peer hubs
    }
  }
}

export function subscribeDistributedMediaRevocation(
  listener: (ev: {
    readonly homeId: string;
    readonly sourceHubId: string;
    readonly clientId: string;
    readonly sessionId?: string;
  }) => void,
): () => void {
  distributedRevocationListeners.add(listener);
  return () => {
    distributedRevocationListeners.delete(listener);
  };
}

export function syncHubMediaSources(input: {
  readonly hubId: string;
  readonly now: number;
  readonly homeService?: StandaloneHomeService;
  readonly commissioning?: CommissioningService;
  readonly upsertHomeEntity: (
    entity: ExistingHomeMediaEntity,
    haProjection?: HaMediaPlayerProjectionInput,
  ) => void;
  readonly ingestObservation: (obs: MediaDiscoveryObservation) => void;
}): void {
  if (input.homeService) {
    const states = input.homeService.listEndpointStates();
    for (const dev of input.homeService.listDevices()) {
      const mapped = mapHomeDeviceToMediaEntity(dev, states);
      if (mapped) input.upsertHomeEntity(mapped.entity, mapped.haProjection);
    }
  }
  if (input.commissioning) {
    for (const candidate of input.commissioning.listDiscoveries()) {
      const obs = mapDiscoveryCandidateToObservation(candidate, input.hubId, input.now);
      if (obs) input.ingestObservation(obs);
    }
  }
}

export function buildCameraIntercomEndpoint(
  entity: ExistingHomeMediaEntity,
): IntercomEndpointDescriptor {
  return {
    id: `camera:${entity.entityId}`,
    name: entity.name,
    kind: 'camera',
    roomId: entity.roomId,
    roomName: entity.roomName,
    cameraEntityId: entity.entityId,
    hasSpeaker: Boolean(entity.supportsTalkback),
    hasMicrophone: true,
    hasEchoReference: false,
    supportsTwoWay: Boolean(entity.supportsTalkback),
    available: entity.available,
    incomingPolicy: 'auto-accept-announce',
  };
}

export function ingestObservationBounded(
  observations: Map<string, MediaDiscoveryObservation>,
  obs: MediaDiscoveryObservation,
  maxObservations: number,
): void {
  const key = `${obs.observerKind}:${obs.observerId}:${obs.protocol}:${obs.endpointStableId}`;
  if (!observations.has(key) && observations.size >= maxObservations) {
    const oldestKey = observations.keys().next().value;
    if (oldestKey) observations.delete(oldestKey);
  }
  observations.set(key, obs);
}

export function upsertManualRuleBounded(
  rules: import('@haus/core/media').ManualIdentityRule[],
  rule: import('@haus/core/media').ManualIdentityRule,
  authoritativeHomeId: string,
  maxRules: number,
  actor?: import('@haus/core/media').MediaActorContext,
): import('@haus/core/media').ManualIdentityRule {
  if (actor) {
    const auth = authorizeMediaAction({
      actor,
      targetHomeId: authoritativeHomeId,
      targetDeviceId: rule.id,
      targetScope: 'home-existing',
      requiredPermission: 'media:configure-receivers',
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_identity_rule');
  }
  const idx = rules.findIndex((r) => r.id === rule.id);
  if (idx >= 0) rules[idx] = rule;
  else {
    if (rules.length >= maxRules) rules.shift();
    rules.push(rule);
  }
  return rule;
}

export function authorizeNearbyDestinationBounded(
  nearbyAuthorizations: Map<string, Set<string>>,
  authoritativeHomeId: string,
  actor: import('@haus/core/media').MediaActorContext,
  deviceId: string,
): { readonly authorized: true } {
  const auth = authorizeMediaAction({
    actor,
    targetHomeId: authoritativeHomeId,
    targetDeviceId: deviceId,
    targetScope: 'home-existing',
    requiredPermission: 'media:play',
  });
  if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_nearby_authorize');
  const set = nearbyAuthorizations.get(actor.userId) ?? new Set<string>();
  if (set.size < 128) set.add(deviceId);
  nearbyAuthorizations.set(actor.userId, set);
  return { authorized: true };
}

export function resolvePersistedAirPlayPrivateKey(hubId: string): string | undefined {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') {
    return undefined;
  }
  const safeHub = hubId.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const dir = process.env.HAUS_DATA_DIR || join(homedir() || tmpdir(), '.haus', 'media');
  const keyFile = join(dir, `airplay-ed25519-${safeHub}.pem`);
  try {
    if (existsSync(keyFile)) {
      const raw = readFileSync(keyFile, 'utf8');
      if (raw.includes('BEGIN PRIVATE KEY')) return raw;
    }
    mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
    const generated = loadOrCreateAirPlayIdentityKeypair();
    writeFileSync(keyFile, generated.privateKeyPem, { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    return generated.privateKeyPem;
  } catch {
    return undefined;
  }
}

function mapDiscoveryProtocol(candidate: DiscoveredCandidate): MediaProtocolId | undefined {
  const hay = `${candidate.protocol} ${candidate.domain} ${candidate.name}`.toLowerCase();
  if (hay.includes('haus-audio') || hay.includes('haus_audio')) return 'haus-native';
  if (hay.includes('airplay') || hay.includes('raop')) return 'airplay2';
  if (hay.includes('googlecast') || hay.includes('cast')) return 'cast';
  if (hay.includes('fcast')) return 'fcast';
  if (hay.includes('dlna') || hay.includes('upnp') || hay.includes('mediarenderer')) return 'dlna';
  return undefined;
}

export function mapDiscoveryCandidateToObservation(
  candidate: DiscoveredCandidate,
  observerHubId: string,
  now = Date.now(),
): MediaDiscoveryObservation | undefined {
  const protocol = mapDiscoveryProtocol(candidate);
  if (!protocol) return undefined;
  const host = candidate.addresses[0]?.trim();
  if (!host) return undefined;

  const macIdentity = candidate.durableIdentities.find((i) => i.kind === 'mac')?.value;
  const manufacturer =
    typeof candidate.details.manufacturer === 'string' ? candidate.details.manufacturer : undefined;
  const model = typeof candidate.details.model === 'string' ? candidate.details.model : undefined;

  return {
    observationId: `hub:${observerHubId}:${protocol}:${candidate.id}`,
    observerKind: 'hub',
    observerId: observerHubId,
    networkId: 'lan-default',
    protocol,
    endpointStableId: candidate.id,
    displayName: candidate.name || host,
    host,
    addresses: [...candidate.addresses],
    port: candidate.port ?? 0,
    ...(manufacturer ? { manufacturer } : {}),
    ...(model ? { model } : {}),
    ...(macIdentity ? { hardwareMac: macIdentity } : {}),
    observedAt: now,
    ttlMs: candidate.ttlMs ?? 120_000,
    expiresAt: candidate.expiresAt ?? now + (candidate.ttlMs ?? 120_000),
    reachable: true,
  };
}

export function mapHomeDeviceToMediaEntity(
  device: HausDevice,
  endpointStates: Record<string, Record<string, unknown>>,
):
  | {
      readonly entity: ExistingHomeMediaEntity;
      readonly haProjection?: HaMediaPlayerProjectionInput;
    }
  | undefined {
  const mediaEndpoint =
    device.endpoints.find((ep) => String(ep.id).startsWith('media_player.')) ??
    device.endpoints.find((ep) => ep.capabilities.some((c) => c.id === 'media_playback')) ??
    device.endpoints.find(
      (ep) =>
        String(ep.category) === 'media' ||
        String(ep.category) === 'speaker' ||
        String(ep.category) === 'tv',
    );
  const customMediaKey = device.customEntities
    ? Object.keys(device.customEntities).find((k) => k.startsWith('media_player.'))
    : undefined;
  const cat = String(device.category);
  const isMedia =
    cat === 'media' ||
    cat === 'media_player' ||
    cat === 'speaker' ||
    cat === 'tv' ||
    Boolean(mediaEndpoint) ||
    Boolean(customMediaKey) ||
    device.id.startsWith('media_player.');
  const isCamera = cat === 'camera' || device.id.startsWith('camera.');
  if (!isMedia && !isCamera) return undefined;

  const entityId = customMediaKey ?? (mediaEndpoint?.id ? String(mediaEndpoint.id) : device.id);
  const state = endpointStates[entityId] ?? endpointStates[device.id] ?? {};
  const available = device.availability !== 'offline' && state.available !== false;
  const rawState =
    typeof state.state === 'string' ? state.state : available ? 'idle' : 'unavailable';
  const roomId = device.roomId ?? device.areaId;

  const epAddr = mediaEndpoint?.address;
  const hausId =
    epAddr && (mediaEndpoint.capabilities.length === 1 || epAddr.startsWith('media_player::'))
      ? epAddr
      : undefined;
  const entity: ExistingHomeMediaEntity = {
    entityId,
    ...(hausId ? { hausId } : {}),
    deviceId: device.id,
    name: device.name,
    available,
    ...(roomId ? { roomId } : {}),
    ...(device.manufacturer ? { manufacturer: device.manufacturer } : {}),
    ...(device.model ? { model: device.model } : {}),
    ...extractHomeDeviceMediaRefs(device, mediaEndpoint),
    isCamera,
    supportsTalkback: Boolean(state.supportsTalkback),
  };
  if (!isMedia) return { entity };
  return {
    entity,
    haProjection: {
      entityId,
      physicalDeviceId: device.id,
      deviceName: device.name,
      ...(roomId ? { roomId } : {}),
      state: rawState,
      supportedFeatures:
        typeof state.supported_features === 'number' ? state.supported_features : 0,
      attributes: state,
    },
  };
}

export function registerMediaReceiverClusterWorkload(input: {
  readonly hubId: string;
  readonly hubName: string;
  readonly clusterLeases?: ClusterLeaseService;
  readonly receiver: HubReceiverCoordinator;
  readonly onLeaseStopped?: () => Promise<void>;
  readonly onPublishState: () => void;
}): () => void {
  if (!input.clusterLeases) return () => undefined;
  return input.clusterLeases.registerWorkloadController(`media:receiver:${input.hubId}`, {
    name: `Media Receiver (${input.hubName})`,
    kind: 'media',
    preferredHubId: input.hubId,
    requirements: {},
    getLocalStatus: () => (input.receiver.status().running ? 'running' : 'stopped'),
    startLocal: async () => {
      if (!input.receiver.status().running) {
        await input.receiver.start();
        input.onPublishState();
      }
    },
    stopLocal: async () => {
      await input.onLeaseStopped?.().catch(() => undefined);
      if (input.receiver.status().running) {
        await input.receiver.stop();
        input.onPublishState();
      }
    },
  });
}

export async function createInitializedMediaReceiver(input: {
  readonly authService?: HubAuthService;
  readonly preferencesService?: IPreferencesService;
  readonly clusterLeases?: ClusterLeaseService;
  readonly sharedSecret: string;
  readonly mdnsPublisher: MdnsServicePublisher;
  readonly onLeaseStopped?: () => Promise<void>;
  readonly onPublishState: () => void;
}): Promise<{
  readonly hubId: string;
  readonly hubName: string;
  readonly config: HubMediaReceiverConfig;
  readonly receiver: HubReceiverCoordinator;
  readonly outputSink: HubReceiverOutputSink;
  readonly unsubscribeClusterLease: () => void;
}> {
  const hubIdentity = input.authService?.getIdentitySummary();
  const hubId = hubIdentity?.hubId ?? 'hub-standalone-01';
  const hubName = hubIdentity?.name ?? 'Haus Hub';
  const prefs = await input.preferencesService?.get().catch(() => undefined);
  const receiverMap = sanitizeMediaReceivers(prefs?.value?.mediaReceivers);
  const config: HubMediaReceiverConfig =
    receiverMap[hubId] ?? buildDefaultReceiverConfig(hubId, hubName);
  const bindHost =
    process.env.VITEST || process.env.NODE_ENV === 'test'
      ? '127.0.0.1'
      : (process.env.HAUS_MEDIA_BIND_HOST ?? '127.0.0.1');

  const outputSink = new HubReceiverOutputSink(config);
  const receiver = new HubReceiverCoordinator(config, {
    bindHost,
    sharedSecret: input.sharedSecret,
    persistedAirPlayPrivateKeyPem: resolvePersistedAirPlayPrivateKey(hubId),
    mdnsPublisher: input.mdnsPublisher,
    ptpDaemonAvailable: false,
    onAudioFrame: (frame, reply) => outputSink.handleHausWireFrame(frame, reply),
    onAirPlayAudioFrame: (frame) => outputSink.handleAirPlayRtpFrame(frame),
    onDecodedUrlAudioFrame: (protocol, pcm, _frames, _sr, ch) =>
      void outputSink.writeDecodedPcm(protocol, pcm, ch ?? 2),
    onVolumeChange: (volPct) => outputSink.setVolumePct(volPct),
  });

  if (!input.clusterLeases || input.clusterLeases.shouldRunLocally(`media:receiver:${hubId}`)) {
    await receiver.start();
  }

  const unsubscribeClusterLease = registerMediaReceiverClusterWorkload({
    hubId,
    hubName,
    clusterLeases: input.clusterLeases,
    receiver,
    onLeaseStopped: async () => {
      await outputSink.close();
      await input.onLeaseStopped?.();
    },
    onPublishState: input.onPublishState,
  });

  return { hubId, hubName, config, receiver, outputSink, unsubscribeClusterLease };
}

export async function bootstrapHubMediaLifecycle(input: {
  readonly authService?: HubAuthService;
  readonly preferencesService?: IPreferencesService;
  readonly clusterLeases?: ClusterLeaseService;
  readonly homeService?: StandaloneHomeService;
  readonly sharedSecret: string;
  readonly mdnsPublisher: MdnsServicePublisher;
  readonly intercom: import('@haus/media').HausIntercomCoordinator;
  readonly onDestinationAudio: (
    destId: string,
    call: import('@haus/media').ActiveIntercomCall,
    cleanPcm: Float32Array,
  ) => void;
  readonly onSyncInventory: () => void;
  readonly onClientRevoked: (clientId: string, sessionId?: string, fromPeer?: boolean) => void;
  readonly onLeaseStopped: () => Promise<void>;
  readonly onPublishState: () => void;
  readonly onReapExpired: () => void;
}): Promise<{
  readonly receiver: HubReceiverCoordinator;
  readonly outputSink: HubReceiverOutputSink;
  readonly unsubs: Array<() => void>;
  readonly reaperTimer: ReturnType<typeof setInterval>;
}> {
  const init = await createInitializedMediaReceiver({
    authService: input.authService,
    preferencesService: input.preferencesService,
    clusterLeases: input.clusterLeases,
    sharedSecret: input.sharedSecret,
    mdnsPublisher: input.mdnsPublisher,
    onLeaseStopped: input.onLeaseStopped,
    onPublishState: input.onPublishState,
  });
  const { hubId, hubName, config: cfg, receiver, outputSink, unsubscribeClusterLease } = init;
  const unsubs: Array<() => void> = [];
  if (unsubscribeClusterLease) unsubs.push(unsubscribeClusterLease);

  input.intercom.bindHubReceiver(hubId, receiver);
  input.intercom.registerEndpoint({
    id: `hub:${hubId}`,
    name: hubName,
    kind: 'hub',
    hubId,
    hasSpeaker: true,
    hasMicrophone: Boolean(cfg.physicalInputDeviceId),
    hasEchoReference: true,
    supportsTwoWay: Boolean(cfg.physicalInputDeviceId),
    available: true,
    incomingPolicy: 'auto-accept-announce',
  });
  unsubs.push(input.intercom.onDestinationAudio(input.onDestinationAudio));

  input.onSyncInventory();
  const unsubDev = input.homeService?.subscribeDevices(() => input.onSyncInventory());
  if (unsubDev) unsubs.push(unsubDev);

  const { onClusterHubRenamed } = await import('../cluster/nodes.js');
  unsubs.push(
    onClusterHubRenamed((renamedHubId, nextName) => {
      if (renamedHubId !== hubId) return;
      receiver.renameFriendlyName(nextName);
      const ep = input.intercom.listEndpoints().find((e) => e.id === `hub:${hubId}`);
      if (ep) input.intercom.registerEndpoint({ ...ep, name: nextName });
      input.onPublishState();
    }),
  );

  const unsubRev = input.authService?.onClientRevoked((clientId, sessionId) => {
    input.onClientRevoked(clientId, sessionId, false);
  });
  if (unsubRev) unsubs.push(unsubRev);

  const homeId = input.authService?.getIdentitySummary().homeId ?? 'home-default';
  unsubs.push(
    subscribeDistributedMediaRevocation((ev) => {
      if (ev.homeId !== homeId || ev.sourceHubId === hubId) return;
      input.onClientRevoked(ev.clientId, ev.sessionId, true);
    }),
  );

  const reaperTimer = setInterval(() => input.onReapExpired(), 1000);
  reaperTimer.unref();

  return { receiver, outputSink, unsubs, reaperTimer };
}
