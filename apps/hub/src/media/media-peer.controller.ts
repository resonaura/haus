/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  Inject,
  Optional,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { BluetoothOwnershipLease } from '@haus/core/media';
import { ClusterPeerGuard, type AuthenticatedPeerRequest } from '../cluster/peer.guard.js';
import { HubBluetoothService } from './bluetooth.service.js';
import { MediaClusterBridge } from './cluster-bridge.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from './media.service.js';
import { ServesCapability } from '../capabilities/guard.js';

/**
 * Authenticated internal Hub-to-Hub media cluster RPC controller.
 * Reuses the existing `ClusterPeerGuard` (Ed25519 + HMAC-SHA256 + anti-replay nonces + home binding)
 * so spoofed or cross-home revocation/fencing messages are rejected with HTTP 403.
 */
@Controller('api/media/peer')
@ServesCapability('media.audio.route')
@UseGuards(ClusterPeerGuard)
export class MediaPeerController {
  constructor(
    @Optional() @Inject(HUB_MEDIA_SERVICE) private readonly mediaService?: HubMediaService,
    @Optional() @Inject(MediaClusterBridge) private readonly clusterBridge?: MediaClusterBridge,
    @Optional()
    @Inject(HubBluetoothService)
    private readonly bluetoothService?: HubBluetoothService,
  ) {}

  private requireAuthorizedPeer(req: AuthenticatedPeerRequest): {
    readonly hubId: string;
    readonly homeId: string;
  } {
    const peer = req.clusterPeer;
    if (!peer || peer.revoked) {
      throw new ForbiddenException({ error: 'unauthenticated_cluster_peer' });
    }
    const localHomeId = this.mediaService?.getAuthoritativeHomeId();
    if (localHomeId && peer.homeId !== localHomeId) {
      throw new ForbiddenException({ error: 'cross_home_peer_rejected' });
    }
    return { hubId: peer.hubId, homeId: peer.homeId };
  }

  @Post('revoke')
  @HttpCode(200)
  async receiveRevocation(
    @Req() req: AuthenticatedPeerRequest,
    @Body()
    body: {
      readonly clientId?: string;
      readonly sessionId?: string;
      readonly reason?: string;
      readonly emittedAtMs?: number;
    },
  ) {
    const peer = this.requireAuthorizedPeer(req);
    if (typeof body?.clientId !== 'string' || !body.clientId.trim()) {
      throw new BadRequestException({ error: 'missing_revocation_client_id' });
    }
    if (!this.mediaService) {
      return { revoked: false, reason: 'media_service_unavailable' };
    }
    await this.mediaService.revokeClientMediaSessions(
      body.clientId.trim(),
      typeof body.sessionId === 'string' ? body.sessionId : undefined,
      false,
    );
    const receivedAtMs = Date.now();
    return {
      revoked: true,
      sourcePeerHubId: peer.hubId,
      clientId: body.clientId.trim(),
      receivedAtMs,
      ...(typeof body.emittedAtMs === 'number'
        ? { propagationLatencyMs: Math.max(0, receivedAtMs - body.emittedAtMs) }
        : {}),
    };
  }

  @Post('fence-route')
  @HttpCode(200)
  async receiveRouteFence(
    @Req() req: AuthenticatedPeerRequest,
    @Body()
    body: {
      readonly routeId?: string;
      readonly destinationDeviceIds?: readonly string[];
      readonly generation?: number;
      readonly newOwnerHubId?: string;
      readonly reason?: string;
    },
  ) {
    const peer = this.requireAuthorizedPeer(req);
    const generation = typeof body?.generation === 'number' ? body.generation : 1;
    const fenced =
      (await this.mediaService?.fenceStaleRoutes({
        routeId: typeof body?.routeId === 'string' ? body.routeId : undefined,
        destinationDeviceIds: Array.isArray(body?.destinationDeviceIds)
          ? body.destinationDeviceIds.filter((x): x is string => typeof x === 'string')
          : undefined,
        minGeneration: generation,
      })) ?? 0;
    return {
      fenced,
      sourcePeerHubId: peer.hubId,
      newOwnerHubId: body?.newOwnerHubId ?? peer.hubId,
      generation,
    };
  }

  @Post('ownership')
  @HttpCode(200)
  receiveOwnership(
    @Req() req: AuthenticatedPeerRequest,
    @Body()
    body: {
      readonly routeId?: string;
      readonly ownerHubId?: string;
      readonly generation?: number;
      readonly destinationDeviceIds?: readonly string[];
      readonly sourceLabel?: string;
    },
  ) {
    const peer = this.requireAuthorizedPeer(req);
    if (!body?.routeId || typeof body.generation !== 'number') {
      throw new BadRequestException({ error: 'invalid_ownership_claim' });
    }
    const res = this.clusterBridge?.recordRemoteOwnership({
      routeId: body.routeId,
      ownerHubId: body.ownerHubId ?? peer.hubId,
      generation: body.generation,
      destinationDeviceIds: Array.isArray(body.destinationDeviceIds)
        ? body.destinationDeviceIds
        : [],
      sourceLabel: typeof body.sourceLabel === 'string' ? body.sourceLabel : 'Remote Route',
      updatedAtMs: Date.now(),
    });
    if (res && !res.accepted) {
      throw new ConflictException({ error: res.reason ?? 'stale_ownership_generation' });
    }
    return { accepted: true, routeId: body.routeId, generation: body.generation };
  }

  @Post('receiver-state')
  @HttpCode(200)
  receivePeerReceiverState(
    @Req() req: AuthenticatedPeerRequest,
    @Body()
    body: {
      readonly hubId?: string;
      readonly friendlyName?: string;
      readonly running?: boolean;
      readonly bindings?: Record<string, unknown>;
    },
  ) {
    const peer = this.requireAuthorizedPeer(req);
    this.clusterBridge?.recordRemoteReceiverState({
      hubId: body?.hubId ?? peer.hubId,
      friendlyName: typeof body?.friendlyName === 'string' ? body.friendlyName : peer.hubId,
      running: Boolean(body?.running),
      bindings: body?.bindings && typeof body.bindings === 'object' ? body.bindings : {},
      updatedAtMs: Date.now(),
    });
    return { accepted: true, hubId: body?.hubId ?? peer.hubId };
  }

  @Post('bluetooth-lease')
  @HttpCode(200)
  receiveBluetoothLease(
    @Req() req: AuthenticatedPeerRequest,
    @Body()
    body: {
      readonly action?: 'claim' | 'release';
      readonly lease?: BluetoothOwnershipLease;
      readonly deviceAddress?: string;
      readonly ownerHubId?: string;
      readonly explicitUserTransfer?: boolean;
    },
  ) {
    const peer = this.requireAuthorizedPeer(req);
    if (!body?.deviceAddress || !this.bluetoothService) {
      return { accepted: true, sourcePeerHubId: peer.hubId };
    }
    if (body.action === 'release') {
      this.bluetoothService.ownership.releaseOwnership(
        body.deviceAddress,
        body.ownerHubId ?? peer.hubId,
      );
      return { accepted: true, released: true, sourcePeerHubId: peer.hubId };
    }
    if (!body.lease) throw new BadRequestException({ error: 'missing_bluetooth_lease' });
    const res = this.bluetoothService.applyRemotePeerLease({
      lease: { ...body.lease, ownerHubId: body.lease.ownerHubId || peer.hubId },
      explicitUserTransfer: Boolean(body.explicitUserTransfer),
    });
    if (!res.granted) {
      throw new ConflictException({
        error: res.reason,
        conflictOwner: res.conflictOwner,
      });
    }
    return { accepted: true, lease: res.lease, reason: res.reason };
  }
}
