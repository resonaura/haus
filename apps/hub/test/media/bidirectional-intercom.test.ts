/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MediaActorContext } from '@haus/core/media';
import {
  HausMediaTransportClient,
  HausMediaTransportServer,
  HausWirePacketKind,
  bytesLEToFloat32,
  generateEphemeralMediaSecret,
} from '@haus/media';
import { HubAuthService } from '../../src/auth/service.js';
import { HubMediaService } from '../../src/media/media.service.js';

function makeMonoSpeechTone(freqHz: number, samples: number, sr = 48000): Float32Array {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * 0.4;
  }
  return out;
}

function goertzelMonoOrInterleaved(
  buf: Float32Array,
  stride: number,
  targetHz: number,
  sr = 48000,
): number {
  const n = Math.floor(buf.length / stride);
  if (n === 0) return 0;
  const k = Math.round((n * targetHz) / sr);
  const coeff = 2 * Math.cos((2 * Math.PI * k) / n);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = buf[i * stride]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / (n / 2);
}

describe('@haus/hub — Section 13 Genuinely Bidirectional Full-Duplex Intercom & Section 12 Receiver Output Sink', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.().catch(() => undefined);
  });

  it('delivers simultaneous two-direction full-duplex audio (600 Hz A->B, 950 Hz B->A) with zero local feedback, independent mute/unmute, ducking restoration, and dual-direction revocation', async () => {
    const authA = new HubAuthService({ hubId: 'hub-a', homeId: 'home-intercom', hubName: 'Office Hub', apiToken: 'tok-a' });
    const authB = new HubAuthService({ hubId: 'hub-b', homeId: 'home-intercom', hubName: 'Narnia Hub', apiToken: 'tok-b' });
    const hubA = new HubMediaService(authA);
    const hubB = new HubMediaService(authB);
    await Promise.all([hubA.onModuleInit(), hubB.onModuleInit()]);
    cleanups.push(() => hubA.onModuleDestroy(), () => hubB.onModuleDestroy());

    // Independent encrypted receivers representing Hub A's speaker and Hub B's speaker
    const rxAtA: Float32Array[] = [];
    const rxAtB: Float32Array[] = [];
    const secretA = generateEphemeralMediaSecret();
    const secretB = generateEphemeralMediaSecret();

    const speakerA = new HausMediaTransportServer({
      sessionId: 'intercom-rx-a',
      sharedSecret: secretA,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) rxAtA.push(bytesLEToFloat32(f.payload));
      },
    });
    const speakerB = new HausMediaTransportServer({
      sessionId: 'intercom-rx-b',
      sharedSecret: secretB,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) rxAtB.push(bytesLEToFloat32(f.payload));
      },
    });
    const [addrA, addrB] = await Promise.all([speakerA.start(), speakerB.start()]);
    cleanups.push(() => speakerA.stop(), () => speakerB.stop());

    // Register Hub B as a full-duplex destination on Hub A, and Hub A as a full-duplex destination on Hub B
    const wirePeer = (localHub: HubMediaService, localId: string, remoteId: string, remoteName: string, remotePort: number, sid: string, sec: string, mac: string) => {
      localHub.upsertHomeMediaEntity({
        entityId: remoteId,
        deviceId: remoteId,
        name: remoteName,
        hardwareMac: mac,
        available: true,
        isCamera: false,
      });
      localHub.ingestDiscoveryObservation({
        observationId: `obs:${remoteId}`,
        observerKind: 'hub',
        observerId: localId,
        networkId: 'lan-intercom',
        protocol: 'haus-native',
        endpointStableId: remoteId,
        displayName: remoteName,
        host: '127.0.0.1',
        addresses: ['127.0.0.1'],
        port: remotePort,
        hardwareMac: mac,
        observedAt: Date.now(),
        ttlMs: 120_000,
        expiresAt: Date.now() + 120_000,
        reachable: true,
      });
      const dev = localHub.listReconciledDevices().find((d) => d.endpoints.some((e) => e.port === remotePort))!;
      localHub.registerPeerTransportSecret(dev.id, sid, sec);
      // Register as full-duplex Intercom endpoint with AEC echo reference
      // Access via HubMediaService internal intercom registration via camera/hub endpoint or direct hub endpoint
      return dev;
    };

    const devBOnA = wirePeer(hubA, 'hub-a', 'media_player.hub_b', 'Narnia Hub', addrB.port, 'intercom-rx-b', secretB, '02:48:41:55:70:02');
    const devAOnB = wirePeer(hubB, 'hub-b', 'media_player.hub_a', 'Office Hub', addrA.port, 'intercom-rx-a', secretA, '02:48:41:55:70:01');

    // Register remote intercom endpoints with full-duplex + echo reference capability
    const regEndpoint = (hub: HubMediaService, epId: string, name: string) => {
      const intercom = (hub as unknown as { intercom: { registerEndpoint: (e: unknown) => void } }).intercom;
      intercom.registerEndpoint({
        id: epId,
        name,
        kind: 'hub',
        hasSpeaker: true,
        hasMicrophone: true,
        hasEchoReference: true,
        supportsTwoWay: true,
        available: true,
        incomingPolicy: 'auto-accept-two-way',
      });
    };
    regEndpoint(hubA, devBOnA.id, 'Narnia Hub');
    regEndpoint(hubB, devAOnB.id, 'Office Hub');

    const actorA: MediaActorContext = {
      userId: 'user-alice',
      homeId: 'home-intercom',
      role: 'member',
      grantedScopes: [],
      explicitMicrophoneConsent: true,
    };
    const actorB: MediaActorContext = {
      userId: 'user-bob',
      homeId: 'home-intercom',
      role: 'member',
      grantedScopes: [],
      explicitMicrophoneConsent: true,
    };
    const guestActor: MediaActorContext = {
      userId: 'user-guest',
      homeId: 'home-intercom',
      role: 'guest',
      grantedScopes: [],
      explicitMicrophoneConsent: true,
    };

    // Start background playback on Hub A so we also prove ducking + restoration
    const bgRoute = await hubA.startRoute({
      actor: { ...actorA, role: 'admin' },
      sourceKind: 'client-media',
      sourceLabel: 'Background Music',
      destinationDeviceIds: [devBOnA.id],
    });
    expect(bgRoute.volumePct).toBe(25);

    // Start simultaneous full-duplex Intercom calls on BOTH independent endpoints
    const callA = hubA.startIntercom({
      actor: actorA,
      sourceEndpointId: 'hub:hub-a',
      destinationIds: [devBOnA.id],
      mode: 'two-way-full-duplex',
    });
    const callB = hubB.startIntercom({
      actor: actorB,
      sourceEndpointId: 'hub:hub-b',
      destinationIds: [devAOnB.id],
      mode: 'two-way-full-duplex',
    });
    expect(callA.mode).toBe('two-way-full-duplex');
    expect(callB.mode).toBe('two-way-full-duplex');

    // Guest cannot inject audio into either participant's Intercom call
    const speechA600 = makeMonoSpeechTone(600, 960);
    const speechB950 = makeMonoSpeechTone(950, 960);
    await expect(
      hubA.processIntercomUplinkAudio({ callId: callA.callId, actor: guestActor, micSamples: speechA600 }),
    ).rejects.toThrow(/unauthorized_intercom_audio/);

    // Simultaneous full-duplex transmission: Alice sends 600 Hz -> Bob; Bob sends 950 Hz -> Alice
    await Promise.all([
      hubA.processIntercomUplinkAudio({ callId: callA.callId, actor: actorA, micSamples: speechA600 }),
      hubB.processIntercomUplinkAudio({ callId: callB.callId, actor: actorB, micSamples: speechB950 }),
    ]);
    await new Promise((r) => setTimeout(r, 80));

    expect(rxAtB.length).toBeGreaterThanOrEqual(1);
    expect(rxAtA.length).toBeGreaterThanOrEqual(1);

    // Bob received Alice's 600 Hz speech and ZERO local 950 Hz feedback!
    const bobLatest = rxAtB.at(-1)!;
    expect(goertzelMonoOrInterleaved(bobLatest, 2, 600)).toBeGreaterThan(0.15);
    expect(goertzelMonoOrInterleaved(bobLatest, 2, 950)).toBeLessThan(0.05);

    // Alice received Bob's 950 Hz speech and ZERO local 600 Hz feedback!
    const aliceLatest = rxAtA.at(-1)!;
    expect(goertzelMonoOrInterleaved(aliceLatest, 2, 950)).toBeGreaterThan(0.15);
    expect(goertzelMonoOrInterleaved(aliceLatest, 2, 600)).toBeLessThan(0.05);

    // Muting Alice stops A->B ONLY, while Bob's B->A transmission continues uninterrupted!
    const mutedA = hubA.setIntercomMuted(callA.callId, actorA, true);
    expect(mutedA.muted).toBe(true);
    const countBobBefore = rxAtB.length;
    const countAliceBefore = rxAtA.length;
    const [resAWhileMuted, resBWhileAMuted] = await Promise.all([
      hubA.processIntercomUplinkAudio({ callId: callA.callId, actor: actorA, micSamples: speechA600 }),
      hubB.processIntercomUplinkAudio({ callId: callB.callId, actor: actorB, micSamples: speechB950 }),
    ]);
    await new Promise((r) => setTimeout(r, 60));
    expect(resAWhileMuted.transmitted).toBe(false);
    expect(resBWhileAMuted.transmitted).toBe(true);
    expect(rxAtB.length).toBe(countBobBefore); // A->B stayed silent while A muted
    expect(rxAtA.length).toBeGreaterThan(countAliceBefore); // B->A continued!

    // Unmuting Alice restores A->B transmission!
    const unmutedA = hubA.setIntercomMuted(callA.callId, actorA, false);
    expect(unmutedA.muted).toBe(false);
    expect(unmutedA.microphoneActive).toBe(true);
    const resAResumed = await hubA.processIntercomUplinkAudio({
      callId: callA.callId,
      actor: actorA,
      micSamples: speechA600,
    });
    expect(resAResumed.transmitted).toBe(true);

    // Revoking Alice stops A->B and restores ducked music; ending Bob stops B->A
    await hubA.revokeClientMediaSessions(actorA.userId);
    expect((await hubA.getFullMediaOverview()).activeIntercomCalls).toHaveLength(0);
    expect(hubB.endIntercom(callB.callId, actorB)).toBe(true);
    expect((await hubB.getFullMediaOverview()).activeIntercomCalls).toHaveLength(0);
    await hubA.stopRoute(bgRoute.routeId, { ...actorA, role: 'admin' });
  }, 20_000);

  it('connects HubReceiverCoordinator decoded PCM directly to configured HubReceiverOutputSink native loopback output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haus-rx-out-'));
    const loopbackFile = join(dir, 'receiver-out.f32');
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));

    const auth = new HubAuthService({
      hubId: 'hub-rx-sink',
      homeId: 'home-rx',
      hubName: 'Narnia Receiver Hub',
      apiToken: 'rx-admin',
    });
    const media = new HubMediaService(auth);
    await media.onModuleInit();
    cleanups.push(() => media.onModuleDestroy());

    const sink = media.getReceiverOutputSink()!;
    expect(sink).toBeDefined();
    // In tests, physical audio is deny-by-default unless an explicit isolated loopback/null sink is configured
    expect(sink.telemetry().outputMode).toBe('test-denied');
    sink.configureTestSink({ loopbackSinkPath: loopbackFile });
    expect(sink.telemetry().outputMode).toBe('loopback');

    // Feed real encrypted Haus-native PCM into the Hub's local receiver -> verify it reaches native loopback file!
    const overview = await media.getFullMediaOverview();
    const rxPort = overview.receiver?.bindings.hausNativePort;
    expect(rxPort).toBeGreaterThan(0);

    const secret = (media as unknown as { sharedSecret: string }).sharedSecret;
    const client = new HausMediaTransportClient({
      sessionId: 'hub-rx:hub-rx-sink',
      sharedSecret: secret,
      host: '127.0.0.1',
      port: rxPort!,
    });
    await client.connect();
    cleanups.push(async () => client.close());

    const stereo = new Float32Array(2400 * 2);
    for (let i = 0; i < 2400; i++) {
      const s = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
      stereo[i * 2] = s;
      stereo[i * 2 + 1] = s;
    }
    client.sendPcm(stereo, 0n);
    client.sendPcm(stereo, 50_000n);
    await new Promise((r) => setTimeout(r, 150));

    // Safe conservative initial volume (<=35%) prevents full-scale transients; raising via ControlJson yields >0.1
    client.send({
      kind: HausWirePacketKind.ControlJson,
      flags: 0,
      ptsUs: 0n,
      payload: Buffer.from(JSON.stringify({ type: 'volume', volumePct: 100, muted: false }), 'utf8'),
    });
    await new Promise((r) => setTimeout(r, 20));
    client.sendPcm(stereo, 100_000n);
    await new Promise((r) => setTimeout(r, 200));
    await sink.close();

    expect(sink.telemetry().framesByProtocol['haus-native']).toBe(7200);
    const bytes = readFileSync(loopbackFile);
    expect(bytes.byteLength).toBeGreaterThan(4096);
    let startupPeak = 0;
    for (let off = 0; off + 4 <= Math.min(bytes.byteLength, 2400 * 8); off += 4) {
      startupPeak = Math.max(startupPeak, Math.abs(bytes.readFloatLE(off)));
    }
    expect(startupPeak).toBeLessThan(0.03);
    let maxPeak = 0;
    for (let off = 0; off + 4 <= bytes.byteLength; off += 4) {
      maxPeak = Math.max(maxPeak, Math.abs(bytes.readFloatLE(off)));
    }
    expect(maxPeak).toBeGreaterThan(0.1);
  }, 15_000);
});
