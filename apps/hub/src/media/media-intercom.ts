/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import {
  authorizeMediaAction,
  type IntercomMode,
  type MediaActorContext,
  type MediaRouteExecutionStatus,
} from '@haus/core/media';
import type { ActiveIntercomCall, HausIntercomCoordinator } from '@haus/media';
import type { MediaClusterBridge } from './cluster-bridge.js';
import type { ActiveMediaRouteRecord } from './media-overview.js';
import type { HubMediaRuntimeBridge } from './media-runtime-bridge.js';
import { broadcastDistributedMediaRevocation } from './media-sync.js';

export function applyRouteStatusUpdate(
  activeRoutes: Map<string, ActiveMediaRouteRecord>,
  routeId: string,
  nextStatus: MediaRouteExecutionStatus,
  sinkStatuses?: Readonly<Record<string, MediaRouteExecutionStatus>>,
  sinkErrors?: Readonly<Record<string, string>>,
): void {
  const cur = activeRoutes.get(routeId);
  if (!cur) return;
  const nextState: ActiveMediaRouteRecord['state'] =
    nextStatus === 'playing'
      ? 'playing'
      : nextStatus === 'failed' || nextStatus === 'stopped'
        ? 'idle'
        : 'buffering';
  activeRoutes.set(routeId, {
    ...cur,
    state: nextState,
    executionStatus: nextStatus,
    ...(sinkStatuses ? { sinkStatuses: { ...sinkStatuses } } : {}),
    ...(sinkErrors ? { sinkErrors: { ...sinkErrors } } : {}),
  });
}

export async function processAuthorizedIntercomUplink(input: {
  readonly callId: string;
  readonly callOwners: ReadonlyMap<string, CallOwnerRecord>;
  readonly intercom: HausIntercomCoordinator;
  readonly runtimeBridge: HubMediaRuntimeBridge;
  readonly authoritativeHomeId: string;
  readonly actor: MediaActorContext;
  readonly micSamples: Float32Array;
  readonly speakerReference?: Float32Array;
}) {
  const owner = input.callOwners.get(input.callId);
  if (!owner) throw new Error('intercom_call_not_found');
  if (input.actor.homeId !== input.authoritativeHomeId) {
    throw new Error('cross_home_access_denied');
  }
  if (input.actor.role !== 'admin' && owner.userId !== input.actor.userId) {
    throw new Error('unauthorized_intercom_audio');
  }
  const call = input.intercom.listActiveCalls(Date.now()).find((c) => c.callId === input.callId);
  if (call) await input.runtimeBridge.prepareIntercomSenders(call);
  const ref =
    input.speakerReference ??
    input.runtimeBridge.collectFarEndEchoReference(input.micSamples.length);
  return input.intercom.processAudioFrame(input.callId, input.micSamples, ref);
}

export interface CallOwnerRecord {
  readonly userId: string;
  readonly clientSessionId?: string;
}

export async function revokeClientAndRestoreDucking(input: {
  readonly homeId?: string;
  readonly sourceHubId?: string;
  readonly propagateToPeers?: boolean;
  readonly clusterBridge?: MediaClusterBridge;
  readonly clientId: string;
  readonly sessionId?: string;
  readonly activeRoutes: ReadonlyMap<string, { ownerUserId: string; clientSessionId?: string }>;
  readonly teardownRoute: (routeId: string) => Promise<boolean>;
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly intercom: HausIntercomCoordinator;
  readonly runtimeBridge: HubMediaRuntimeBridge;
}): Promise<boolean> {
  if (input.propagateToPeers !== false) {
    if (input.clusterBridge?.hasTrustedPeers()) {
      await input.clusterBridge.broadcastRevocation({
        clientId: input.clientId,
        sessionId: input.sessionId,
      });
    } else if (input.homeId && input.sourceHubId) {
      broadcastDistributedMediaRevocation({
        homeId: input.homeId,
        sourceHubId: input.sourceHubId,
        clientId: input.clientId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      });
    }
  }
  const ownedCalls = [...input.callOwners.entries()]
    .filter(
      ([, o]) =>
        o.userId === input.clientId || (input.sessionId && o.clientSessionId === input.sessionId),
    )
    .map(([id]) => id);
  const changed = await revokeClientOwnedSessions(input);
  for (const callId of ownedCalls) await input.runtimeBridge.releaseIntercomSenders(callId);
  if (changed) {
    await input.runtimeBridge.restoreDuckedRoutesAfterIntercom(
      input.intercom.listActiveCalls(Date.now()).length,
    );
  }
  return changed;
}

/**
 * Enforces authorization lease expiration and cluster fencing independently of incoming PCM
 * (closing autonomous/URL routes fail-closed when partitioned or when leases expire).
 */
export async function reapExpiredAndFencedRoutes(input: {
  readonly activeRoutes: ReadonlyMap<string, ActiveMediaRouteRecord>;
  readonly clusterBridge?: MediaClusterBridge;
  readonly teardownRoute: (routeId: string) => Promise<boolean>;
  readonly nowMs?: number;
}): Promise<number> {
  const now = input.nowMs ?? Date.now();
  let reaped = 0;
  for (const [routeId, route] of Array.from(input.activeRoutes.entries())) {
    const failClosedReason =
      input.clusterBridge?.shouldFailClosedRoute(route, now) ??
      (route.authLeaseExpiresAtMs !== undefined && now >= route.authLeaseExpiresAtMs
        ? 'authorization_lease_expired'
        : undefined);
    if (failClosedReason) {
      if (await input.teardownRoute(routeId)) reaped++;
    }
  }
  return reaped;
}

export async function fenceMatchingStaleRoutes(input: {
  readonly activeRoutes: ReadonlyMap<string, ActiveMediaRouteRecord>;
  readonly teardownRoute: (routeId: string) => Promise<boolean>;
  readonly routeId?: string;
  readonly destinationDeviceIds?: readonly string[];
  readonly minGeneration: number;
}): Promise<number> {
  const destSet = input.destinationDeviceIds ? new Set(input.destinationDeviceIds) : undefined;
  let fenced = 0;
  for (const [routeId, route] of Array.from(input.activeRoutes.entries())) {
    const idMatch = !input.routeId || routeId === input.routeId;
    const destMatch =
      !destSet || destSet.size === 0 || route.destinationDeviceIds.some((d) => destSet.has(d));
    if (idMatch && destMatch && route.lease.generation < input.minGeneration) {
      if (await input.teardownRoute(routeId)) fenced++;
    }
  }
  return fenced;
}

export function reapExpiredIntercomCalls(input: {
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly intercom: HausIntercomCoordinator;
  readonly runtimeBridge: HubMediaRuntimeBridge;
}): boolean {
  const activeIds = new Set(input.intercom.listActiveCalls(Date.now()).map((c) => c.callId));
  let changed = false;
  for (const id of Array.from(input.callOwners.keys())) {
    if (!activeIds.has(id)) {
      input.callOwners.delete(id);
      void input.runtimeBridge.releaseIntercomSenders(id);
      changed = true;
    }
  }
  if (changed) {
    void input.runtimeBridge.restoreDuckedRoutesAfterIntercom(activeIds.size);
  }
  return changed;
}

export function startOwnedIntercomCall(input: {
  readonly intercom: HausIntercomCoordinator;
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly maxDestinations: number;
  readonly authoritativeHomeId: string;
  readonly actor: MediaActorContext;
  readonly clientSessionId?: string;
  readonly sourceEndpointId: string;
  readonly destinationIds: readonly string[];
  readonly mode: IntercomMode;
}): ActiveIntercomCall {
  if (input.destinationIds.length > input.maxDestinations) {
    throw new Error('too_many_intercom_destinations');
  }
  const authorizedActor: MediaActorContext = {
    ...input.actor,
    homeId: input.authoritativeHomeId,
  };
  const callId = `intercom-${randomUUID()}`;
  const call = input.intercom.startCall({
    callId,
    actor: authorizedActor,
    sourceEndpointId: input.sourceEndpointId,
    destinationIds: input.destinationIds,
    mode: input.mode,
  });
  input.callOwners.set(callId, {
    userId: authorizedActor.userId,
    clientSessionId: input.clientSessionId,
  });
  return call;
}

export function heartbeatOwnedIntercomCall(input: {
  readonly intercom: HausIntercomCoordinator;
  readonly callOwners: ReadonlyMap<string, CallOwnerRecord>;
  readonly authoritativeHomeId: string;
  readonly callId: string;
  readonly actor: MediaActorContext;
  readonly pttPressed: boolean;
}) {
  const owner = input.callOwners.get(input.callId);
  if (!owner) throw new Error('intercom_call_not_found');
  if (input.actor.homeId !== input.authoritativeHomeId) throw new Error('cross_home_access_denied');
  if (input.actor.role !== 'admin' && owner.userId !== input.actor.userId) {
    throw new Error('unauthorized_intercom_heartbeat');
  }
  return input.pttPressed
    ? input.intercom.engagePushToTalk(input.callId)
    : input.intercom.releasePushToTalk(input.callId);
}

export function setOwnedIntercomMuted(input: {
  readonly intercom: HausIntercomCoordinator;
  readonly callOwners: ReadonlyMap<string, CallOwnerRecord>;
  readonly authoritativeHomeId: string;
  readonly callId: string;
  readonly actor: MediaActorContext;
  readonly muted: boolean;
}) {
  const owner = input.callOwners.get(input.callId);
  if (!owner) throw new Error('intercom_call_not_found');
  if (input.actor.homeId !== input.authoritativeHomeId) throw new Error('cross_home_access_denied');
  if (input.actor.role !== 'admin' && owner.userId !== input.actor.userId) {
    throw new Error('unauthorized_intercom_mute');
  }
  return input.intercom.setMuted(input.callId, input.muted);
}

export function endOwnedIntercomCall(input: {
  readonly intercom: HausIntercomCoordinator;
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly authoritativeHomeId: string;
  readonly callId: string;
  readonly actor?: MediaActorContext;
}): boolean {
  const owner = input.callOwners.get(input.callId);
  if (input.actor && owner) {
    if (input.actor.homeId !== input.authoritativeHomeId) {
      throw new Error('cross_home_access_denied');
    }
    if (input.actor.role !== 'admin' && owner.userId !== input.actor.userId) {
      throw new Error('unauthorized_intercom_stop');
    }
  }
  const ended = input.intercom.endCall(input.callId);
  input.callOwners.delete(input.callId);
  return ended;
}

export function emergencyStopOwnedIntercomCalls(input: {
  readonly intercom: HausIntercomCoordinator;
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly authoritativeHomeId: string;
  readonly actor?: MediaActorContext;
}): number {
  if (input.actor) {
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.authoritativeHomeId,
      targetDeviceId: 'intercom:all',
      targetScope: 'home-existing',
      requiredPermission: 'intercom:emergency-stop',
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_emergency_stop');
  }
  const stopped = input.intercom.emergencyStopAll();
  input.callOwners.clear();
  return stopped;
}

export async function revokeClientOwnedSessions(input: {
  readonly clientId: string;
  readonly sessionId?: string;
  readonly activeRoutes: ReadonlyMap<string, { ownerUserId: string; clientSessionId?: string }>;
  readonly teardownRoute: (routeId: string) => Promise<boolean>;
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly intercom: HausIntercomCoordinator;
}): Promise<boolean> {
  let changed = false;
  for (const [routeId, route] of input.activeRoutes) {
    if (
      route.ownerUserId === input.clientId ||
      (input.sessionId && route.clientSessionId === input.sessionId)
    ) {
      await input.teardownRoute(routeId);
      changed = true;
    }
  }
  for (const [callId, owner] of input.callOwners) {
    if (
      owner.userId === input.clientId ||
      (input.sessionId && owner.clientSessionId === input.sessionId)
    ) {
      input.intercom.endCall(callId);
      input.callOwners.delete(callId);
      changed = true;
    }
  }
  return changed;
}

export function reapExpiredHubMedia(input: {
  readonly syncInventory: () => void;
  readonly callOwners: Map<string, CallOwnerRecord>;
  readonly intercom: HausIntercomCoordinator;
  readonly runtimeBridge: HubMediaRuntimeBridge;
  readonly activeRoutes: ReadonlyMap<string, ActiveMediaRouteRecord>;
  readonly clusterBridge?: MediaClusterBridge;
  readonly teardownRoute: (routeId: string) => Promise<boolean>;
  readonly publishMedia: () => void;
}): void {
  input.syncInventory();
  const intercomChanged = reapExpiredIntercomCalls({
    callOwners: input.callOwners,
    intercom: input.intercom,
    runtimeBridge: input.runtimeBridge,
  });
  void reapExpiredAndFencedRoutes({
    activeRoutes: input.activeRoutes,
    clusterBridge: input.clusterBridge,
    teardownRoute: input.teardownRoute,
  }).then((reaped) => {
    if (intercomChanged || reaped > 0) input.publishMedia();
  });
}
