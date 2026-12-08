/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { MediaActorContext, SavedMediaGroup } from '@haus/core/media';
import {
  bytesLEToFloat32,
  HausMediaTransportServer,
  HausWirePacketKind,
} from '@haus/media';
import {
  bootIsolatedMediaHub,
  goertzelMagnitude,
  makeObservation,
  makeSineStereoInterleaved,
} from './test-harness.js';

const ADMIN_ACTOR: MediaActorContext = {
  userId: 'user-admin',
  role: 'admin',
  homeId: 'home-shared',
  grantedScopes: [
    'media:play',
    'media:system-audio',
    'media:remote-stream',
    'media:configure-receivers',
    'intercom:announce',
    'intercom:two-way',
    'intercom:emergency-stop',
  ],
};

function concatFloat32(chunks: readonly Float32Array[]): Float32Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

describe('@haus/hub — Stage E Distributed Failover, Revocation, Remote Media, Identity & Discrete 5.1 Surround', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('fences stale primary Hub during active PCM transfer and hands over cleanly to standby Hub with zero duplicate playback', async () => {
    const primary = await bootIsolatedMediaHub(cleanups, {
      hubId: 'hub-primary',
      homeId: 'home-shared',
      hubName: 'Primary Hub',
    });
    const standby = await bootIsolatedMediaHub(cleanups, {
      hubId: 'hub-standby',
      homeId: 'home-shared',
      hubName: 'Standby Hub',
    });

    const sinkSecret = 'd'.repeat(64);
    const rxPhase1: Float32Array[] = [];
    const rxPhase2: Float32Array[] = [];
    let phase = 1;
    const sinkServer = new HausMediaTransportServer({
      sessionId: 'failover-sink',
      sharedSecret: sinkSecret,
      host: '127.0.0.1',
      port: 0,
      onFrame: (frame) => {
        if (frame.kind === HausWirePacketKind.AudioPcm) {
          (phase === 1 ? rxPhase1 : rxPhase2).push(bytesLEToFloat32(frame.payload));
        }
      },
    });
    const sinkAddr = await sinkServer.start();
    cleanups.push(() => sinkServer.stop());

    for (const hub of [primary.mediaService, standby.mediaService]) {
      hub.ingestDiscoveryObservation(
        makeObservation('spk-failover', 'haus-native', sinkAddr.host, sinkAddr.port, 'Studio Monitor', {
          homeId: 'home-shared',
        }),
      );
      const dev = hub.listReconciledDevices().find((d) => d.name === 'Studio Monitor')!;
      hub.registerPeerTransportSecret(dev.id, 'failover-sink', sinkSecret);
    }

    const devPrimary = primary.mediaService.listReconciledDevices().find((d) => d.name === 'Studio Monitor')!;
    const routeA = await primary.mediaService.startRoute({
      actor: ADMIN_ACTOR,
      sourceKind: 'home-device',
      sourceLabel: 'Primary Stream',
      destinationDeviceIds: [devPrimary.id],
    });
    await primary.mediaService.ingestRoutePcm({
      routeId: routeA.routeId,
      actor: ADMIN_ACTOR,
      interleavedFloat32: makeSineStereoInterleaved(440, 2400, 48000),
      channels: 2,
      ptsUs: 0,
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(concatFloat32(rxPhase1).length).toBeGreaterThan(2000);

    // Simulate cluster lease loss on primary -> primary fences immediately and releases all senders
    const fencedCount = await primary.mediaService.fenceAllActiveRoutes();
    expect(fencedCount).toBe(1);
    expect(primary.mediaService.getActiveSenderSessionCount()).toBe(0);
    await expect(
      primary.mediaService.ingestRoutePcm({
        routeId: routeA.routeId,
        actor: ADMIN_ACTOR,
        interleavedFloat32: makeSineStereoInterleaved(440, 480, 48000),
        channels: 2,
        ptsUs: 50_000,
      }),
    ).rejects.toThrow(/media_route_not_found/);

    // Standby Hub takes over seamlessly with 880 Hz signal and zero interference from fenced primary
    phase = 2;
    const devStandby = standby.mediaService.listReconciledDevices().find((d) => d.name === 'Studio Monitor')!;
    const routeB = await standby.mediaService.startRoute({
      actor: ADMIN_ACTOR,
      sourceKind: 'home-device',
      sourceLabel: 'Standby Failover Stream',
      destinationDeviceIds: [devStandby.id],
    });
    await standby.mediaService.ingestRoutePcm({
      routeId: routeB.routeId,
      actor: ADMIN_ACTOR,
      interleavedFloat32: makeSineStereoInterleaved(880, 2400, 48000),
      channels: 2,
      ptsUs: 0,
    });
    await new Promise((r) => setTimeout(r, 80));
    const phase2Pcm = concatFloat32(rxPhase2);
    expect(goertzelMagnitude(phase2Pcm, 2, 0, 880)).toBeGreaterThan(0.15);
    expect(goertzelMagnitude(phase2Pcm, 2, 0, 440)).toBeLessThan(0.02);
  });

  it('propagates client revocation immediately across peer Hubs during active playback and Intercom (Mutation #15)', async () => {
    const hubA = await bootIsolatedMediaHub(cleanups, {
      hubId: 'hub-rev-a',
      homeId: 'home-shared',
      hubName: 'Hub A',
    });
    const hubB = await bootIsolatedMediaHub(cleanups, {
      hubId: 'hub-rev-b',
      homeId: 'home-shared',
      hubName: 'Hub B',
    });

    const sinkSecret = 'e'.repeat(64);
    const sinkSrv = new HausMediaTransportServer({
      sessionId: 'rev-sink',
      sharedSecret: sinkSecret,
      host: '127.0.0.1',
      port: 0,
      onFrame: () => undefined,
    });
    const sinkAddr = await sinkSrv.start();
    cleanups.push(() => sinkSrv.stop());

    hubB.mediaService.ingestDiscoveryObservation(
      makeObservation('spk-rev', 'haus-native', sinkAddr.host, sinkAddr.port, 'Lounge Speaker', {
        homeId: 'home-shared',
      }),
    );
    const devB = hubB.mediaService.listReconciledDevices().find((d) => d.name === 'Lounge Speaker')!;
    hubB.mediaService.registerPeerTransportSecret(devB.id, 'rev-sink', sinkSecret);

    const memberActor: MediaActorContext = {
      userId: 'user-guest-revoked',
      role: 'member',
      homeId: 'home-shared',
      grantedScopes: ['media:play', 'media:remote-stream', 'intercom:announce'],
      explicitMicrophoneConsent: true,
    };

    const route = await hubB.mediaService.startRoute({
      actor: memberActor,
      clientSessionId: 'sess-rev-1',
      sourceKind: 'client-system-audio',
      sourceLabel: 'Remote Phone Audio',
      destinationDeviceIds: [devB.id],
      controllerIsRemote: true,
    });
    const call = hubB.mediaService.startIntercom({
      actor: memberActor,
      clientSessionId: 'sess-rev-1',
      sourceEndpointId: 'client:phone',
      destinationIds: ['hub:hub-rev-b'],
      mode: 'announce',
    });
    expect(call.callId).toBeTruthy();

    // Revoking the client on Hub A immediately terminates BOTH route and Intercom on peer Hub B!
    await hubA.mediaService.revokeClientMediaSessions('user-guest-revoked', 'sess-rev-1');
    await new Promise((r) => setTimeout(r, 40));

    const ovB = await hubB.mediaService.getFullMediaOverview();
    expect(ovB.activeRoutes).toHaveLength(0);
    expect(ovB.activeIntercomCalls).toHaveLength(0);
    await expect(
      hubB.mediaService.ingestRoutePcm({
        routeId: route.routeId,
        actor: memberActor,
        interleavedFloat32: makeSineStereoInterleaved(500, 480, 48000),
        channels: 2,
        ptsUs: 0,
      }),
    ).rejects.toThrow(/media_route_not_found/);
  }, 15_000);

  it('verifies remote execution plans and multi-protocol identity reconciliation without polluting home registry (Mutation #20)', async () => {
    const { mediaService } = await bootIsolatedMediaHub(cleanups, {
      hubId: 'hub-id-test',
      homeId: 'home-shared',
    });

    // 1. Multi-protocol home TV: native AirPlay + Cast + HA entity sharing globally-unique OUI MAC -> 1 physical device
    mediaService.upsertHomeMediaEntity({
      entityId: 'media_player.living_room_tv',
      name: 'Living Room TV',
      available: true,
      roomId: 'living_room',
      hardwareMac: 'A8:BB:CC:11:22:33',
      manufacturer: 'LG',
    });
    mediaService.ingestDiscoveryObservation(
      makeObservation('tv-ap', 'airplay2', '192.168.10.50', 7000, 'Living Room TV', {
        homeId: 'home-shared',
        networkId: 'home-lan',
        hardwareMac: 'A8:BB:CC:11:22:33',
      }),
    );
    mediaService.ingestDiscoveryObservation(
      makeObservation('tv-cast', 'cast', '192.168.10.50', 8009, 'Living Room TV', {
        homeId: 'home-shared',
        networkId: 'home-lan',
        hardwareMac: 'A8:BB:CC:11:22:33',
      }),
    );

    // 2. Starling-bridged AirPlay endpoint maps by cast_uuid (NOT bridge MAC) to existing Google Nest entity
    mediaService.upsertHomeMediaEntity({
      entityId: 'media_player.kitchen_nest',
      name: 'Kitchen Nest Hub',
      available: true,
      castUuid: 'cast-nest-kitchen-01',
      manufacturer: 'Google',
    });
    mediaService.ingestDiscoveryObservation(
      makeObservation('starling-kitchen', 'airplay2', '192.168.10.99', 7000, 'Kitchen Nest Hub', {
        homeId: 'home-shared',
        networkId: 'home-lan',
        manufacturer: 'Starling Home Hub',
        hardwareMac: '00:11:22:33:44:55',
        txt: { cast_uuid: 'cast-nest-kitchen-01' },
      }),
    );

    // 3. Overlapping private IP 192.168.10.50 on a DIFFERENT networkId & MAC -> MUST NOT merge or enter home registry!
    mediaService.ingestDiscoveryObservation(
      makeObservation('hotel-dlna', 'dlna', '192.168.10.50', 49152, 'Hotel Speaker', {
        observerKind: 'client',
        observerId: 'laptop-travel',
        homeId: undefined,
        networkId: 'hotel-wifi',
        hardwareMac: 'DD:EE:FF:44:55:66',
      }),
    );

    const devices = mediaService.listReconciledDevices();
    const homeTvs = devices.filter((d) => d.primaryEntityId === 'media_player.living_room_tv');
    expect(homeTvs).toHaveLength(1);
    const tvProtocols = homeTvs[0]!.endpoints.map((e) => e.protocol);
    expect(tvProtocols).toContain('airplay2');
    expect(tvProtocols).toContain('cast');

    const kitchenNest = devices.filter((d) => d.primaryEntityId === 'media_player.kitchen_nest');
    expect(kitchenNest).toHaveLength(1);
    expect(kitchenNest[0]!.endpoints.map((e) => e.protocol)).toContain('airplay2');

    const hotel = devices.find((d) => d.name === 'Hotel Speaker')!;
    expect(hotel.scope).toBe('client-local');
    expect(hotel.homeId).toBeUndefined();
    expect(hotel.id).not.toBe(homeTvs[0]!.id);

    // Remote controller starting home-to-home playback must NOT relay PCM through client
    const remotePlanRoute = await mediaService.startRoute({
      actor: ADMIN_ACTOR,
      sourceKind: 'home-device',
      sourceLabel: 'Living Room Music',
      destinationDeviceIds: [homeTvs[0]!.id],
      controllerIsRemote: true,
    });
    expect(remotePlanRoute.executionPlan.mediaStaysInsideHome).toBe(true);
    expect(remotePlanRoute.executionPlan.usesEncryptedRelay).toBe(false);
    expect(remotePlanRoute.executionPlan.survivesControllerDisconnect).toBe(true);
    await mediaService.stopRoute(remotePlanRoute.routeId, ADMIN_ACTOR);
  }, 15_000);

  it('executes independent discrete 5.1 surround multi-output routing across 3 separate receivers (defeats Mutation #11)', async () => {
    const makeRx = async (id: string, secret: string) => {
      const chunks: Float32Array[] = [];
      const srv = new HausMediaTransportServer({
        sessionId: id,
        sharedSecret: secret,
        host: '127.0.0.1',
        port: 0,
        onFrame: (f) => {
          if (f.kind === HausWirePacketKind.AudioPcm) chunks.push(bytesLEToFloat32(f.payload));
        },
      });
      const addr = await srv.start();
      cleanups.push(() => srv.stop());
      return { addr, chunks };
    };

    const rxFront = await makeRx('rx-front', '1'.repeat(64));
    const rxCenterSub = await makeRx('rx-center-sub', '2'.repeat(64));
    const rxSurround = await makeRx('rx-surround', '3'.repeat(64));

    const frontObs = makeObservation('spk-fl-fr', 'haus-native', rxFront.addr.host, rxFront.addr.port, 'Front Pair', {
      homeId: 'home-shared',
    });
    const centerObs = makeObservation('spk-fc-lfe', 'haus-native', rxCenterSub.addr.host, rxCenterSub.addr.port, 'Center + Sub', {
      homeId: 'home-shared',
    });
    const rearObs = makeObservation('spk-sl-sr', 'haus-native', rxSurround.addr.host, rxSurround.addr.port, 'Rear Surrounds', {
      homeId: 'home-shared',
    });

    // Discover device IDs first by booting with empty group, then update preferences mock with saved 5.1 group
    const groupStore: Record<string, SavedMediaGroup> = {};
    const { mediaService } = await bootIsolatedMediaHub(cleanups, {
      hubId: 'hub-51-surround',
      homeId: 'home-shared',
      prefsValue: { mediaGroups: groupStore },
    });

    mediaService.ingestDiscoveryObservation(frontObs);
    mediaService.ingestDiscoveryObservation(centerObs);
    mediaService.ingestDiscoveryObservation(rearObs);

    const allDevs = mediaService.listReconciledDevices();
    const devFront = allDevs.find((d) => d.name === 'Front Pair')!;
    const devCenter = allDevs.find((d) => d.name === 'Center + Sub')!;
    const devRear = allDevs.find((d) => d.name === 'Rear Surrounds')!;

    mediaService.registerPeerTransportSecret(devFront.id, 'rx-front', '1'.repeat(64));
    mediaService.registerPeerTransportSecret(devCenter.id, 'rx-center-sub', '2'.repeat(64));
    mediaService.registerPeerTransportSecret(devRear.id, 'rx-surround', '3'.repeat(64));

    groupStore['cinema-51'] = {
      id: 'cinema-51',
      name: 'Narnia 5.1 Cinema',
      mode: 'surround',
      layout: '5.1',
      masterVolumePct: 80,
      balance: 0,
      updatedAt: Date.now(),
      members: [
        { physicalDeviceId: devFront.id, assignedRoles: ['FL', 'FR'], volumeTrimDb: 0, delayOffsetMs: 0, muted: false },
        { physicalDeviceId: devCenter.id, assignedRoles: ['FC', 'LFE'], volumeTrimDb: 0, delayOffsetMs: 0, muted: false },
        { physicalDeviceId: devRear.id, assignedRoles: ['SL', 'SR'], volumeTrimDb: 0, delayOffsetMs: 0, muted: false },
      ],
    };

    const route = await mediaService.startRoute({
      actor: ADMIN_ACTOR,
      sourceKind: 'home-device',
      sourceLabel: '5.1 Discrete Test',
      destinationDeviceIds: [devFront.id, devCenter.id, devRear.id],
      groupId: 'cinema-51',
      profile: 'cinema',
    });

    // Build 6-channel discrete PCM with unique orthogonal frequency on EVERY channel:
    // ch0 FL=300Hz, ch1 FR=450Hz, ch2 FC=650Hz, ch3 LFE=80Hz, ch4 SL=1050Hz, ch5 SR=1350Hz
    const frames = 4800;
    const pcm6 = new Float32Array(frames * 6);
    const freqs = [300, 450, 650, 80, 1050, 1350];
    for (let f = 0; f < frames; f++) {
      for (let c = 0; c < 6; c++) {
        pcm6[f * 6 + c] = 0.5 * Math.sin((2 * Math.PI * freqs[c]! * f) / 48000);
      }
    }

    await mediaService.ingestRoutePcm({
      routeId: route.routeId,
      actor: ADMIN_ACTOR,
      interleavedFloat32: pcm6,
      channels: 6,
      ptsUs: 0,
    });
    await new Promise((r) => setTimeout(r, 120));

    const frontPcm = concatFloat32(rxFront.chunks);
    const centerPcm = concatFloat32(rxCenterSub.chunks);
    const rearPcm = concatFloat32(rxSurround.chunks);

    // Front receiver got ONLY FL (300Hz) on ch0 and FR (450Hz) on ch1, NOT rear 1050/1350Hz!
    expect(goertzelMagnitude(frontPcm, 2, 0, 300)).toBeGreaterThan(0.18);
    expect(goertzelMagnitude(frontPcm, 2, 1, 450)).toBeGreaterThan(0.18);
    expect(goertzelMagnitude(frontPcm, 2, 0, 1050)).toBeLessThan(0.01);

    // Center+Sub receiver got ONLY FC (650Hz) on ch0 and LFE (80Hz) on ch1, NOT front 300Hz!
    expect(goertzelMagnitude(centerPcm, 2, 0, 650)).toBeGreaterThan(0.18);
    expect(goertzelMagnitude(centerPcm, 2, 1, 80)).toBeGreaterThan(0.18);
    expect(goertzelMagnitude(centerPcm, 2, 0, 300)).toBeLessThan(0.01);

    // Rear receiver got ONLY SL (1050Hz) on ch0 and SR (1350Hz) on ch1, NOT LFE 80Hz or FL 300Hz!
    expect(goertzelMagnitude(rearPcm, 2, 0, 1050)).toBeGreaterThan(0.18);
    expect(goertzelMagnitude(rearPcm, 2, 1, 1350)).toBeGreaterThan(0.18);
    expect(goertzelMagnitude(rearPcm, 2, 0, 300)).toBeLessThan(0.01);
  });
});
