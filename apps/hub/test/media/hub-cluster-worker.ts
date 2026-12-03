/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import 'reflect-metadata';
import { createInterface } from 'node:readline';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { HubAuthService } from '../../dist/auth/service.js';
import { AuthGuard } from '../../dist/auth/auth.guard.js';
import { HUB_AUTH_SERVICE } from '../../dist/auth/tokens.js';
import { ClusterStateStore } from '../../dist/cluster/coordination/state.js';
import { ClusterPeerGuard } from '../../dist/cluster/peer.guard.js';
import { HubBluetoothService } from '../../dist/media/bluetooth.service.js';
import { MediaClusterBridge } from '../../dist/media/cluster-bridge.js';
import { MediaController } from '../../dist/media/media.controller.js';
import { MediaPeerController } from '../../dist/media/media-peer.controller.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from '../../dist/media/media.service.js';

const hubId = process.env.WORKER_HUB_ID || 'hub-worker-1';
const homeId = process.env.WORKER_HOME_ID || 'home-cluster-test';
const hubName = process.env.WORKER_HUB_NAME || hubId;
const dataDir = process.env.WORKER_DATA_DIR || '';
const fencedOnBoot = process.env.WORKER_FENCED === '1';

const authService = new HubAuthService({
  hubId,
  homeId,
  hubName,
  apiToken: 'cluster-admin-token',
});
authService.registerToken('member-token-1', {
  clientId: 'client-family-1',
  clientRole: 'member',
  clientName: 'Family Member',
});

const stateStore = new ClusterStateStore(undefined, dataDir || undefined);
await stateStore.ensureInitialized({ hubId, homeId });
if (fencedOnBoot) {
  await stateStore.saveState({ role: 'fenced', fenced: true, fencedReason: 'stale_primary_reboot' });
}

const clusterBridge = new MediaClusterBridge(stateStore);
const mediaService = new HubMediaService(
  authService,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  clusterBridge,
);
const bluetoothService = new HubBluetoothService(authService, mediaService, undefined, clusterBridge);

class ClusterWorkerAppModule {}

const app = await NestFactory.create<NestFastifyApplication>(
  {
    module: ClusterWorkerAppModule,
    controllers: [MediaController, MediaPeerController],
    providers: [
      { provide: HUB_AUTH_SERVICE, useValue: authService },
      { provide: ClusterStateStore, useValue: stateStore },
      { provide: MediaClusterBridge, useValue: clusterBridge },
      { provide: HUB_MEDIA_SERVICE, useValue: mediaService },
      { provide: HubMediaService, useValue: mediaService },
      { provide: HubBluetoothService, useValue: bluetoothService },
      AuthGuard,
      ClusterPeerGuard,
    ],
  },
  new FastifyAdapter({ logger: false }),
  { logger: false, rawBody: true },
);
await app.init();
await app.getHttpAdapter().getInstance().ready();
await app.listen(0, '127.0.0.1');

const addr = app.getHttpServer().address();
if (!addr || typeof addr === 'string') throw new Error('worker_listen_failed');
const baseUrl = `http://127.0.0.1:${addr.port}`;
const identity = stateStore.getIdentitySync(hubId);

const emit = (obj: Record<string, unknown>) => {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
};

emit({
  type: 'ready',
  pid: process.pid,
  hubId,
  homeId,
  url: baseUrl,
  publicIdentity: identity.publicIdentity(),
});

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line: string) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let cmd: Record<string, unknown>;
  try {
    cmd = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }
  const reqId = String(cmd.reqId ?? '');
  try {
    if (cmd.op === 'register-peer') {
      await stateStore.upsertPeerTrust({
        hubId: String(cmd.peerHubId),
        homeId: String(cmd.peerHomeId ?? homeId),
        publicIdentity: cmd.publicIdentity as ReturnType<typeof identity.publicIdentity>,
        channelSecret: String(cmd.channelSecret),
      });
      clusterBridge.registerPeerUrl(String(cmd.peerHubId), String(cmd.peerUrl));
      emit({ type: 'reply', reqId, ok: true });
    } else if (cmd.op === 'drop-peer-url') {
      clusterBridge.unregisterPeerUrl(String(cmd.peerHubId));
      emit({ type: 'reply', reqId, ok: true });
    } else if (cmd.op === 'register-sink') {
      const entityId = String(cmd.entityId);
      const port = Number(cmd.port);
      const secret = String(cmd.secret);
      const sessionId = String(cmd.sessionId);
      mediaService.upsertHomeMediaEntity({
        entityId,
        deviceId: entityId,
        name: String(cmd.name ?? 'Isolated Sink'),
        roomId: 'narnia',
        roomName: 'Narnia',
        hardwareMac: '02:48:41:55:53:99',
        available: true,
      });
      mediaService.ingestDiscoveryObservation({
        observationId: `obs:${entityId}`,
        observerKind: 'hub',
        observerId: hubId,
        networkId: 'lan-home-192-168-1',
        protocol: 'haus-native',
        endpointStableId: entityId,
        displayName: String(cmd.name ?? 'Isolated Sink'),
        host: '127.0.0.1',
        addresses: ['127.0.0.1'],
        port,
        hardwareMac: '02:48:41:55:53:99',
        observedAt: Date.now(),
        ttlMs: 120_000,
        expiresAt: Date.now() + 120_000,
        reachable: true,
      });
      const dev = mediaService
        .listReconciledDevices()
        .find((d) => d.endpoints.some((e) => e.protocol === 'haus-native' && e.port === port));
      if (dev) mediaService.registerPeerTransportSecret(dev.id, sessionId, secret);
      emit({ type: 'reply', reqId, ok: true, deviceId: dev?.id ?? entityId });
    } else if (cmd.op === 'ingest-nearby') {
      mediaService.ingestDiscoveryObservation({
        observationId: `nearby:${String(cmd.endpointStableId)}`,
        observerKind: 'client',
        observerId: 'client-remote-laptop',
        networkId: 'remote-hotel-192-168-1',
        protocol: 'airplay2',
        endpointStableId: String(cmd.endpointStableId),
        displayName: String(cmd.name ?? 'Hotel Speaker'),
        host: '192.168.1.50',
        addresses: ['192.168.1.50'],
        port: 7000,
        observedAt: Date.now(),
        ttlMs: 120_000,
        expiresAt: Date.now() + 120_000,
        reachable: true,
      });
      emit({ type: 'reply', reqId, ok: true });
    } else if (cmd.op === 'revoke-client') {
      const t0 = Date.now();
      authService.revokeClient(String(cmd.clientId));
      const report = await clusterBridge.broadcastRevocation({
        clientId: String(cmd.clientId),
        reason: 'client_revoked',
      });
      await mediaService.revokeClientMediaSessions(String(cmd.clientId), undefined, false);
      emit({ type: 'reply', reqId, ok: true, elapsedMs: Date.now() - t0, report });
    } else if (cmd.op === 'fence-peer') {
      const report = await clusterBridge.broadcastRouteFence({
        destinationDeviceIds: Array.isArray(cmd.destinationDeviceIds)
          ? (cmd.destinationDeviceIds as string[])
          : undefined,
        generation: Number(cmd.generation ?? 2),
        newOwnerHubId: hubId,
        reason: String(cmd.reason ?? 'failover_takeover'),
      });
      emit({ type: 'reply', reqId, ok: true, report });
    } else if (cmd.op === 'set-fenced') {
      await stateStore.saveState({
        role: cmd.fenced ? 'fenced' : 'coordinator',
        fenced: Boolean(cmd.fenced),
        fencedReason: cmd.fenced ? 'partition_fence' : undefined,
      });
      emit({ type: 'reply', reqId, ok: true });
    } else if (cmd.op === 'inspect') {
      const overview = await mediaService.getFullMediaOverview();
      emit({
        type: 'reply',
        reqId,
        ok: true,
        activeRoutes: overview.activeRoutes.length,
        activeIntercomCalls: overview.activeIntercomCalls.length,
        remoteRouteOwners: clusterBridge.listRemoteRouteOwners().length,
        homeExistingCount: overview.partitioned.homeDevices.length,
        nearbyLocalCount: overview.partitioned.nearbyDevices.length,
      });
    } else if (cmd.op === 'bt-connect') {
      const res = await bluetoothService.connectDevice({
        adapterId: String(cmd.adapterId ?? 'hci0'),
        address: String(cmd.address),
        explicitTransfer: Boolean(cmd.explicitTransfer),
      });
      emit({ type: 'reply', reqId, ok: true, result: res });
    } else if (cmd.op === 'bt-disconnect') {
      const res = await bluetoothService.disconnectDevice({
        adapterId: String(cmd.adapterId ?? 'hci0'),
        address: String(cmd.address),
      });
      emit({ type: 'reply', reqId, ok: true, result: res });
    } else if (cmd.op === 'bt-leases') {
      emit({ type: 'reply', reqId, ok: true, leases: bluetoothService.ownership.listLeases() });
    } else if (cmd.op === 'shutdown') {
      await bluetoothService.onModuleDestroy();
      await app.close();
      await mediaService.onModuleDestroy();
      emit({ type: 'reply', reqId, ok: true });
      process.exit(0);
    }
  } catch (err) {
    emit({ type: 'reply', reqId, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
