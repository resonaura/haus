/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import type { BluetoothOwnershipLease } from '@haus/core/media';
import { CLUSTER_SERVICE, type IClusterService } from '../cluster/cluster.controller.js';
import { ClusterStateStore } from '../cluster/coordination/state.js';
import { sendSignedPeerRequest } from '../cluster/crypto/transport.js';
import type { ActiveMediaRouteRecord } from './media-overview.js';

export interface PeerRevocationReport {
  readonly attempted: number;
  readonly delivered: number;
  readonly failedPeerIds: readonly string[];
  readonly errors?: Readonly<Record<string, string>>;
}

export interface RemoteRouteOwnershipRecord {
  readonly routeId: string;
  readonly ownerHubId: string;
  readonly generation: number;
  readonly destinationDeviceIds: readonly string[];
  readonly sourceLabel: string;
  readonly updatedAtMs: number;
}

export interface RemotePeerReceiverState {
  readonly hubId: string;
  readonly friendlyName: string;
  readonly running: boolean;
  readonly bindings: Readonly<Record<string, unknown>>;
  readonly updatedAtMs: number;
}

/**
 * Propagates media revocations, ownership claims, route fencing, and receiver availability
 * across participating Hubs over the existing authenticated Haus cluster transport
 * (Ed25519 + HMAC-SHA256 + anti-replay nonces via `sendSignedPeerRequest` and `ClusterPeerGuard`).
 */
@Injectable()
export class MediaClusterBridge {
  private readonly explicitPeerUrls = new Map<string, string>();
  private readonly remoteRouteOwners = new Map<string, RemoteRouteOwnershipRecord>();
  private readonly remoteReceivers = new Map<string, RemotePeerReceiverState>();

  constructor(
    @Optional() @Inject(ClusterStateStore) private readonly stateStore?: ClusterStateStore,
    @Optional() @Inject(CLUSTER_SERVICE) private readonly clusterService?: IClusterService,
  ) {}

  registerPeerUrl(hubId: string, baseUrl: string): void {
    const trimmed = baseUrl.trim().replace(/\/+$/, '');
    if (trimmed) this.explicitPeerUrls.set(hubId, trimmed);
  }

  unregisterPeerUrl(hubId: string): void {
    this.explicitPeerUrls.delete(hubId);
  }

  hasTrustedPeers(): boolean {
    return Boolean(this.stateStore?.hasTrustedPeersSync());
  }

  isLocalHubFenced(): boolean {
    if (!this.stateStore) return false;
    const st = this.stateStore.getStateSync();
    return Boolean(st.fenced || st.role === 'fenced');
  }

  listRemoteRouteOwners(): readonly RemoteRouteOwnershipRecord[] {
    return [...this.remoteRouteOwners.values()];
  }

  listRemoteReceivers(): readonly RemotePeerReceiverState[] {
    return [...this.remoteReceivers.values()];
  }

  recordRemoteOwnership(record: RemoteRouteOwnershipRecord): {
    readonly accepted: boolean;
    readonly reason?: string;
  } {
    const existing = this.remoteRouteOwners.get(record.routeId);
    if (existing && record.generation < existing.generation) {
      return { accepted: false, reason: 'stale_ownership_generation' };
    }
    this.remoteRouteOwners.set(record.routeId, record);
    return { accepted: true };
  }

  recordRemoteReceiverState(state: RemotePeerReceiverState): void {
    this.remoteReceivers.set(state.hubId, state);
  }

  private async resolvePeerTargets(): Promise<
    Array<{
      readonly hubId: string;
      readonly homeId: string;
      readonly url: string;
      readonly channelSecret?: string;
    }>
  > {
    if (!this.stateStore) return [];
    const state = await this.stateStore.ensureInitialized();
    const trusted = this.stateStore.listTrustedPeers().filter((p) => p.homeId === state.homeId);
    if (trusted.length === 0) return [];

    const urlByHub = new Map<string, string>(this.explicitPeerUrls);
    if (state.coordinatorId && state.coordinatorUrl && state.coordinatorId !== state.hubId) {
      urlByHub.set(state.coordinatorId, state.coordinatorUrl.replace(/\/+$/, ''));
    }
    if (this.clusterService) {
      const status = this.clusterService.status();
      const nodes = Array.isArray(status?.nodes) ? status.nodes : [];
      for (const n of nodes) {
        if (n.id && n.url && n.id !== state.hubId && !urlByHub.has(n.id)) {
          urlByHub.set(n.id, n.url.replace(/\/+$/, ''));
        }
      }
    }

    const targets: Array<{
      readonly hubId: string;
      readonly homeId: string;
      readonly url: string;
      readonly channelSecret?: string;
    }> = [];
    for (const peer of trusted) {
      if (peer.hubId === state.hubId || peer.revoked) continue;
      const url = urlByHub.get(peer.hubId);
      if (!url) continue;
      targets.push({
        hubId: peer.hubId,
        homeId: peer.homeId,
        url,
        channelSecret: peer.channelSecret,
      });
    }
    return targets;
  }

  private async fanOutSignedPost(
    path: string,
    body: Record<string, unknown>,
    timeoutMs = 2500,
  ): Promise<PeerRevocationReport> {
    if (!this.stateStore) return { attempted: 0, delivered: 0, failedPeerIds: [] };
    const state = await this.stateStore.ensureInitialized();
    const identity = this.stateStore.getIdentitySync(state.hubId);
    const targets = await this.resolvePeerTargets();
    if (targets.length === 0) return { attempted: 0, delivered: 0, failedPeerIds: [] };

    const failedPeerIds: string[] = [];
    const errors: Record<string, string> = {};
    let delivered = 0;
    await Promise.all(
      targets.map(async (target) => {
        try {
          await sendSignedPeerRequest({
            identity,
            homeId: state.homeId,
            targetHubId: target.hubId,
            targetUrl: target.url,
            channelSecret: target.channelSecret,
            method: 'POST',
            path,
            body,
            timeoutMs,
          });
          delivered++;
        } catch (err) {
          failedPeerIds.push(target.hubId);
          errors[target.hubId] = err instanceof Error ? err.message : String(err);
        }
      }),
    );
    return {
      attempted: targets.length,
      delivered,
      failedPeerIds,
      ...(Object.keys(errors).length > 0 ? { errors } : {}),
    };
  }

  async broadcastRevocation(input: {
    readonly clientId: string;
    readonly sessionId?: string;
    readonly reason?: string;
  }): Promise<PeerRevocationReport> {
    return this.fanOutSignedPost('/api/media/peer/revoke', {
      clientId: input.clientId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      reason: input.reason ?? 'client_revoked',
      emittedAtMs: Date.now(),
    });
  }

  async broadcastRouteFence(input: {
    readonly routeId?: string;
    readonly destinationDeviceIds?: readonly string[];
    readonly generation: number;
    readonly newOwnerHubId: string;
    readonly reason: string;
  }): Promise<PeerRevocationReport> {
    return this.fanOutSignedPost('/api/media/peer/fence-route', {
      ...(input.routeId ? { routeId: input.routeId } : {}),
      ...(input.destinationDeviceIds ? { destinationDeviceIds: input.destinationDeviceIds } : {}),
      generation: input.generation,
      newOwnerHubId: input.newOwnerHubId,
      reason: input.reason,
      emittedAtMs: Date.now(),
    });
  }

  async broadcastOwnershipClaim(
    record: RemoteRouteOwnershipRecord,
  ): Promise<PeerRevocationReport> {
    return this.fanOutSignedPost('/api/media/peer/ownership', { ...record });
  }

  async broadcastReceiverAvailability(
    state: RemotePeerReceiverState,
  ): Promise<PeerRevocationReport> {
    return this.fanOutSignedPost('/api/media/peer/receiver-state', { ...state });
  }

  async broadcastBluetoothLeaseClaim(input: {
    readonly action: 'claim' | 'release';
    readonly lease?: BluetoothOwnershipLease;
    readonly deviceAddress: string;
    readonly ownerHubId: string;
    readonly explicitUserTransfer?: boolean;
  }): Promise<PeerRevocationReport & { readonly conflict: boolean }> {
    const report = await this.fanOutSignedPost('/api/media/peer/bluetooth-lease', {
      action: input.action,
      deviceAddress: input.deviceAddress,
      ownerHubId: input.ownerHubId,
      explicitUserTransfer: Boolean(input.explicitUserTransfer),
      ...(input.lease ? { lease: input.lease } : {}),
    });
    const conflict = Object.values(report.errors ?? {}).some(
      (msg) => msg.includes('409') || msg.includes('owned_by') || msg.includes('stale_bluetooth_lease'),
    );
    return { ...report, conflict };
  }

  /**
   * Evaluates whether an active route must fail closed independently of incoming PCM
   * (e.g., authorization lease expired during partition or local Hub fenced).
   */
  shouldFailClosedRoute(route: ActiveMediaRouteRecord, nowMs = Date.now()): string | undefined {
    if (this.isLocalHubFenced()) return 'hub_cluster_fenced';
    if (route.authLeaseExpiresAtMs !== undefined && nowMs >= route.authLeaseExpiresAtMs) {
      return 'authorization_lease_expired';
    }
    return undefined;
  }
}
