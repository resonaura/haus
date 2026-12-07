/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import type { ResourceLease, ScopedLeaseManager } from '@haus/core/cluster';
import type {
  EndpointCalibrationRecord,
  HaMediaPlayerProjectionInput,
  HubMediaReceiverConfig,
  IntercomEndpointDescriptor,
  MediaActorContext,
  MediaClusterNodeCandidate,
  MediaExecutionPlan,
  MediaMeterTelemetryEvent,
  MediaRouteExecutionStatus,
  PhysicalMediaDevice,
  PlaybackProfileId,
  SavedMediaGroup,
  UnifiedNowPlayingSession,
} from '@haus/core/media';
import {
  authorizeMediaAction,
  classifyGroupSyncQuality,
  partitionDestinationsByScope,
  projectHaMediaPlayerToNowPlaying,
  reconcileNowPlayingSessions,
  sanitizeCameraTalkbackTargets,
  sanitizeMediaCalibrations,
  sanitizeMediaDeviceProfiles,
  sanitizeSavedMediaGroups,
  sanitizeSavedMediaRoutes,
  selectMediaExecutionPlan,
} from '@haus/core/media';
import {
  PLATFORM_AUDIO_COMPATIBILITY_MATRIX,
  type ActiveIntercomCall,
  type ReceiverCoordinatorStatus,
} from '@haus/media';
import type { IPreferencesService } from '../preferences/preferences.controller.js';
import {
  startMediaRouteExecution,
  startProductionMediaRouteExecution,
  type ActiveExecutedRouteHandle,
} from './route-executor.js';
import type { MediaSenderSessionPool } from './sender-pool.js';

export interface ActiveMediaRouteRecord {
  readonly routeId: string;
  readonly lease: ResourceLease;
  readonly ownerUserId: string;
  readonly clientSessionId?: string;
  readonly sourceKind: 'home-device' | 'client-system-audio' | 'client-media' | 'hub-input';
  readonly sourceLabel: string;
  readonly destinationDeviceIds: readonly string[];
  readonly groupId?: string;
  readonly profile: PlaybackProfileId;
  readonly executionPlan: MediaExecutionPlan;
  readonly volumePct: number;
  readonly muted: boolean;
  readonly endpointVolumesPct?: Readonly<Record<string, number>>;
  readonly endpointMuted?: Readonly<Record<string, boolean>>;
  readonly state: 'playing' | 'buffering' | 'paused' | 'idle';
  readonly executionStatus: MediaRouteExecutionStatus;
  readonly processingEngine?: 'native-cpp' | 'ts-fallback';
  readonly sinkStatuses?: Readonly<Record<string, MediaRouteExecutionStatus>>;
  readonly sinkErrors?: Readonly<Record<string, string>>;
  readonly startedAtMs: number;
  readonly authLeaseExpiresAtMs?: number;
  readonly controllerConnected: boolean;
}

export async function buildFullMediaOverview(input: {
  readonly preferencesService?: IPreferencesService;
  readonly devices: readonly PhysicalMediaDevice[];
  readonly activeRoutes: readonly ActiveMediaRouteRecord[];
  readonly haPlayerStates: readonly HaMediaPlayerProjectionInput[];
  readonly receiver?: ReceiverCoordinatorStatus;
  readonly intercomEndpoints: readonly IntercomEndpointDescriptor[];
  readonly activeIntercomCalls: readonly ActiveIntercomCall[];
}) {
  const prefs = await input.preferencesService?.get().catch(() => undefined);
  const groups = sanitizeSavedMediaGroups(prefs?.value?.mediaGroups);
  const savedRoutes = sanitizeSavedMediaRoutes(prefs?.value?.mediaRoutes);
  const calibrations = sanitizeMediaCalibrations(prefs?.value?.mediaCalibrations);
  const deviceProfiles = sanitizeMediaDeviceProfiles(prefs?.value?.mediaDeviceProfiles);
  const cameraTalkbackTargets = sanitizeCameraTalkbackTargets(prefs?.value?.cameraTalkbackTargets);

  const partitioned = partitionDestinationsByScope(input.devices);
  const devicesById = new Map(input.devices.map((d) => [d.id, d]));

  const hausNowPlaying: UnifiedNowPlayingSession[] = input.activeRoutes
    .filter((route) => route.executionStatus !== 'failed' && route.executionStatus !== 'stopped')
    .map((route) => ({
      sessionId: route.routeId,
      authoritativeSource: 'haus-session',
      state:
        route.executionStatus === 'playing'
          ? 'playing'
          : route.executionStatus === 'transmitting' ||
              route.executionStatus === 'buffering' ||
              route.executionStatus === 'connecting' ||
              route.executionStatus === 'negotiating'
            ? 'buffering'
            : 'idle',
      mediaType: route.sourceKind === 'client-system-audio' ? 'system-audio' : 'music',
      title: route.sourceLabel,
      volumePct: route.volumePct,
      muted: route.muted,
      destinationDeviceIds: route.destinationDeviceIds,
      destinationNames: route.destinationDeviceIds.map((id) => devicesById.get(id)?.name ?? id),
      ...(route.groupId ? { groupId: route.groupId, groupName: groups[route.groupId]?.name } : {}),
      activeProtocol:
        devicesById.get(route.destinationDeviceIds[0] ?? '')?.preferredProtocol ?? 'haus-native',
      supportedControls: {
        playPause: true,
        stop: true,
        next: false,
        previous: false,
        seek: false,
        volume: true,
        mute: true,
        selectSource: false,
        group: true,
      },
      routeHealth:
        route.executionStatus === 'interrupted' || route.executionStatus === 'degraded'
          ? 'interrupted'
          : route.executionStatus === 'reconnecting'
            ? 'reconnecting'
            : 'healthy',
      positionUpdatedAtMs: route.startedAtMs,
    }));

  const haNowPlaying = input.haPlayerStates
    .map((p) => projectHaMediaPlayerToNowPlaying(p))
    .filter((s): s is UnifiedNowPlayingSession => Boolean(s));

  return {
    devices: input.devices,
    partitioned,
    groups: Object.values(groups),
    savedRoutes: Object.values(savedRoutes),
    calibrations: Object.values(calibrations),
    deviceProfiles,
    cameraTalkbackTargets,
    nowPlaying: reconcileNowPlayingSessions(hausNowPlaying, haNowPlaying),
    activeRoutes: input.activeRoutes,
    receiver: input.receiver,
    intercomEndpoints: input.intercomEndpoints,
    activeIntercomCalls: input.activeIntercomCalls,
    compatibilityMatrix: PLATFORM_AUDIO_COMPATIBILITY_MATRIX,
  };
}

export async function executeSafeTestTone(input: {
  readonly hubId: string;
  readonly authoritativeHomeId: string;
  readonly actor: MediaActorContext;
  readonly devices: readonly PhysicalMediaDevice[];
  readonly targetDeviceId: string;
  readonly role: string;
  readonly levelDbfs: number;
}): Promise<{
  readonly executed: boolean;
  readonly peakDbfs: number;
  readonly sampleCount: number;
}> {
  const target = input.devices.find((d) => d.id === input.targetDeviceId);
  if (!target) throw new Error('test_tone_target_not_found');
  const auth = authorizeMediaAction({
    actor: input.actor,
    targetHomeId: target.homeId ?? input.authoritativeHomeId,
    targetDeviceId: target.id,
    targetScope: target.scope,
    requiredPermission: 'media:play',
  });
  if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_test_tone');

  const safeLevel = Math.min(-18, Math.max(-48, input.levelDbfs));
  const amp = 10 ** (safeLevel / 20);
  const freq =
    input.role === 'LFE' ? 75 : input.role === 'FL' ? 440 : input.role === 'FR' ? 554 : 494;
  const frames = 2400; // 50ms @ 48kHz bounded safe tone block
  const chL = new Float32Array(frames);
  const chR = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const s = Math.sin((2 * Math.PI * freq * i) / 48000) * amp;
    chL[i] = input.role === 'FR' ? 0 : s;
    chR[i] = input.role === 'FL' ? 0 : s;
  }

  const handle = startMediaRouteExecution({
    routeId: `tone-${randomUUID()}`,
    coordinatorHubId: input.hubId,
    sourceLabel: `Channel Check (${input.role})`,
    targets: [target],
  });
  handle.feedBlock([chL, chR], frames, 0);
  const delivered = handle.deliveredSinkFrames[target.id] ?? 0;
  await handle.stop();
  return { executed: delivered > 0, peakDbfs: safeLevel, sampleCount: delivered };
}

export function buildDefaultReceiverConfig(hubId: string, hubName: string): HubMediaReceiverConfig {
  return {
    hubId,
    enabled: true,
    friendlyName: hubName,
    hausIcon: 'speaker',
    airplayCategory: 'speaker',
    physicalOutputDeviceId: 'default',
    defaultVolumePct: 45,
    maxVolumePct: 95,
    accessPolicy: 'home-members',
    enabledProtocols: ['haus-native', 'airplay2', 'fcast', 'dlna'],
    arbitrationPolicy: 'prioritize-intercom',
    intercomInterruptionBehavior: 'duck',
    duckingAttenuationDb: 14,
    appleHomeEnabled: true,
  };
}

export function buildLocalClusterNodeCandidate(
  hubId: string,
  hubName: string,
  targets: readonly PhysicalMediaDevice[],
): MediaClusterNodeCandidate {
  return {
    hubId,
    name: hubName,
    online: true,
    fenced: false,
    cpuCores: 4,
    cpuLoadPct: 12,
    freeMemoryMb: 4096,
    hasHardwareTranscoder: true,
    hasPhysicalAudioOutput: true,
    supportedProtocols: [
      'haus-native',
      'airplay2',
      'airplay1',
      'cast',
      'fcast',
      'dlna',
      'physical',
    ],
    reachableNetworkIds: [
      ...new Set(targets.flatMap((t) => t.endpoints.flatMap((e) => e.networkIds))),
    ],
  };
}

export async function prepareAndStartMediaRoute(input: {
  readonly hubId: string;
  readonly hubName: string;
  readonly authoritativeHomeId: string;
  readonly devices: readonly PhysicalMediaDevice[];
  readonly leaseManager: ScopedLeaseManager;
  readonly senderPool: MediaSenderSessionPool;
  readonly preferencesService?: IPreferencesService;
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
  readonly extraAliasesByHaDeviceId?: ReadonlyMap<string, readonly string[]>;
  readonly resolveHomeDeviceId?: (rawId: string) => string | undefined;
  readonly onStatusChange: (
    routeId: string,
    nextStatus: MediaRouteExecutionStatus,
    sinkStatuses?: Readonly<Record<string, MediaRouteExecutionStatus>>,
    sinkErrors?: Readonly<Record<string, string>>,
  ) => void;
  readonly onMeter?: (event: MediaMeterTelemetryEvent) => void;
}): Promise<{
  readonly record: ActiveMediaRouteRecord;
  readonly handle: ActiveExecutedRouteHandle;
}> {
  const byAlias = new Map<string, PhysicalMediaDevice>();
  const slugify = (v: string) =>
    v
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  for (const d of input.devices) {
    byAlias.set(d.id, d);
    if (d.haDeviceId) {
      byAlias.set(d.haDeviceId, d);
      byAlias.set(`device:${d.haDeviceId}`, d);
      const slugged = `media_player.${slugify(d.haDeviceId)}`;
      byAlias.set(slugged, d);
      byAlias.set(`entity:${slugged}`, d);
      for (const extra of input.extraAliasesByHaDeviceId?.get(d.haDeviceId) ?? []) {
        byAlias.set(extra, d);
      }
    }
    if (d.primaryEntityId) {
      byAlias.set(d.primaryEntityId, d);
      byAlias.set(`entity:${d.primaryEntityId}`, d);
    }
    for (const eid of d.entityIds) {
      byAlias.set(eid, d);
      byAlias.set(`entity:${eid}`, d);
    }
    if (d.hubId) {
      byAlias.set(d.hubId, d);
      byAlias.set(`hub:${d.hubId}`, d);
    }
  }
  const seenTargets = new Set<string>();
  const targets: PhysicalMediaDevice[] = [];
  for (const rawId of input.destinationDeviceIds) {
    let found = byAlias.get(rawId);
    if (!found && input.resolveHomeDeviceId) {
      const resolvedId = input.resolveHomeDeviceId(rawId);
      if (resolvedId) found = byAlias.get(resolvedId);
    }
    if (!found && rawId.includes(':haus-hub:')) {
      found = input.devices.find((d) => d.category === 'hub' || d.hubId === input.hubId);
    }
    if (found && !seenTargets.has(found.id)) {
      seenTargets.add(found.id);
      targets.push(found);
    }
  }
  if (targets.length === 0) {
    throw new Error(`no_valid_route_destinations:${input.destinationDeviceIds.join(',')}`);
  }

  const requiredPermission =
    input.controllerIsRemote && input.sourceKind === 'client-system-audio'
      ? 'media:remote-stream'
      : input.sourceKind === 'client-system-audio'
        ? 'media:system-audio'
        : 'media:play';

  for (const target of targets) {
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: target.homeId ?? input.authoritativeHomeId,
      targetDeviceId: target.id,
      targetScope: target.scope,
      requiredPermission,
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_media_route');
  }

  const defaultNode = buildLocalClusterNodeCandidate(input.hubId, input.hubName, targets);
  const plan = selectMediaExecutionPlan(
    {
      controllerIsRemote: Boolean(input.controllerIsRemote),
      sourceKind: input.sourceKind,
      sourceHubId: input.hubId,
      destinations: targets,
    },
    input.clusterNodes && input.clusterNodes.length > 0 ? input.clusterNodes : [defaultNode],
  );
  if (plan.rejectedReason) throw new Error(plan.rejectedReason);

  const prefs = await input.preferencesService?.get().catch(() => undefined);
  const savedGroups = sanitizeSavedMediaGroups(prefs?.value?.mediaGroups);
  const calibrations = sanitizeMediaCalibrations(prefs?.value?.mediaCalibrations);
  const deviceProfiles = sanitizeMediaDeviceProfiles(prefs?.value?.mediaDeviceProfiles);
  const savedGroup = input.groupId ? savedGroups[input.groupId] : undefined;

  const routeId = `route-${randomUUID()}`;
  const leaseHolder = plan.coordinatorHubId ?? input.hubId;
  const lease = input.leaseManager.acquireLease(`media:${routeId}`, leaseHolder);

  const handle = await startProductionMediaRouteExecution({
    routeId,
    coordinatorHubId: leaseHolder,
    sourceLabel: input.sourceLabel,
    targets,
    savedGroup,
    calibrations,
    deviceProfiles,
    ...(input.initialVolumePct !== undefined ? { initialVolumePct: input.initialVolumePct } : {}),
    ...(input.initialMuted !== undefined ? { initialMuted: input.initialMuted } : {}),
    ...(input.gainAuthority !== undefined ? { gainAuthority: input.gainAuthority } : {}),
    senderPool: input.senderPool,
    onStatusChange: (nextStatus, sinkStatuses, sinkErrors) =>
      input.onStatusChange(routeId, nextStatus, sinkStatuses, sinkErrors),
    onMeter: input.onMeter,
  });

  const routeState: ActiveMediaRouteRecord['state'] =
    handle.status === 'playing'
      ? 'playing'
      : handle.status === 'failed' || handle.status === 'stopped'
        ? 'idle'
        : 'buffering';

  const record: ActiveMediaRouteRecord = {
    routeId,
    lease,
    ownerUserId: input.actor.userId,
    ...(input.clientSessionId ? { clientSessionId: input.clientSessionId } : {}),
    sourceKind: input.sourceKind,
    sourceLabel: input.sourceLabel,
    destinationDeviceIds: targets.map((t) => t.id),
    ...(input.groupId ? { groupId: input.groupId } : {}),
    profile: input.profile ?? 'music',
    executionPlan: plan,
    volumePct: handle.volumePct,
    muted: handle.muted,
    endpointVolumesPct: handle.endpointVolumesPct,
    endpointMuted: handle.endpointMuted,
    state: routeState,
    executionStatus: handle.status,
    processingEngine: handle.processingEngine,
    sinkStatuses: { ...handle.sinkStatuses },
    sinkErrors: { ...handle.sinkErrors },
    startedAtMs: Date.now(),
    authLeaseExpiresAtMs:
      Date.now() + Math.max(500, Math.min(300_000, input.authLeaseTtlMs ?? 60_000)),
    controllerConnected: true,
  };

  return { record, handle };
}

export function evaluateMediaGroupSync(
  group: SavedMediaGroup,
  calibrations: Readonly<Record<string, EndpointCalibrationRecord>>,
  devices: readonly PhysicalMediaDevice[],
) {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const endpoints = group.members.flatMap((m) => {
    const dev = byId.get(m.physicalDeviceId);
    const protocol = m.protocolOverride ?? dev?.preferredProtocol ?? 'haus-native';
    const calibrated = Object.values(calibrations).some(
      (c) => c.physicalDeviceId === m.physicalDeviceId && c.protocol === protocol,
    );
    return [{ protocol, calibrated }];
  });
  return classifyGroupSyncQuality(endpoints);
}
