/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { MediaActorContext } from '@haus/core/media';
import {
  HausMediaTransportServer,
  HausWirePacketKind,
  bytesLEToFloat32,
  generateEphemeralMediaSecret,
} from '@haus/media';
import { HubAuthService } from '../../src/auth/service.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { makeSineStereoInterleaved } from './test-harness.js';

function goertzelChannel(interleaved: Float32Array, chCount: number, chIdx: number, hz: number, sr: number): number {
  const frames = Math.floor(interleaved.length / chCount);
  if (frames === 0) return 0;
  const k = Math.round((frames * hz) / sr);
  const w = (2 * Math.PI * k) / frames;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < frames; i++) {
    const s0 = interleaved[i * chCount + chIdx]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / (frames / 2);
}

describe('@haus/hub — Section 6 Production Native C++ DSP Network Route Integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('routes production Hub audio through native C++ NativeDspGraph (--dsp-pipe) to multi-destination AES-256-GCM network sinks under live DSP updates, drift compensation, and a 200ms JS event-loop stall', async () => {
    const auth = new HubAuthService({
      hubId: 'hub-native-dsp-01',
      homeId: 'home-dsp',
      hubName: 'Narnia Native DSP Hub',
      apiToken: 'admin-token',
    });
    const media = new HubMediaService(auth);
    await media.onModuleInit();
    cleanups.push(() => media.onModuleDestroy());

    const secretA = generateEphemeralMediaSecret();
    const secretB = generateEphemeralMediaSecret();
    const rxA: Float32Array[] = [];
    const rxB: Float32Array[] = [];

    const sinkA = new HausMediaTransportServer({
      sessionId: 'dsp-sink-a',
      sharedSecret: secretA,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) rxA.push(bytesLEToFloat32(f.payload));
      },
    });
    const sinkB = new HausMediaTransportServer({
      sessionId: 'dsp-sink-b',
      sharedSecret: secretB,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) rxB.push(bytesLEToFloat32(f.payload));
      },
    });
    const [addrA, addrB] = await Promise.all([sinkA.start(), sinkB.start()]);
    cleanups.push(() => sinkA.stop(), () => sinkB.stop());

    for (const item of [
      { id: 'media_player.narnia_left', name: 'Narnia Left', port: addrA.port, secret: secretA, sid: 'dsp-sink-a', mac: '02:48:41:55:60:01' },
      { id: 'media_player.narnia_right', name: 'Narnia Right', port: addrB.port, secret: secretB, sid: 'dsp-sink-b', mac: '02:48:41:55:60:02' },
    ]) {
      media.upsertHomeMediaEntity({
        entityId: item.id,
        deviceId: item.id,
        name: item.name,
        roomId: 'narnia',
        roomName: 'Narnia',
        hardwareMac: item.mac,
        available: true,
      });
      media.ingestDiscoveryObservation({
        observationId: `obs:${item.id}`,
        observerKind: 'hub',
        observerId: 'hub-native-dsp-01',
        networkId: 'lan-narnia',
        protocol: 'haus-native',
        endpointStableId: item.id,
        displayName: item.name,
        host: '127.0.0.1',
        addresses: ['127.0.0.1'],
        port: item.port,
        hardwareMac: item.mac,
        observedAt: Date.now(),
        ttlMs: 120_000,
        expiresAt: Date.now() + 120_000,
        reachable: true,
      });
      const dev = media.listReconciledDevices().find((d) => d.endpoints.some((e) => e.port === item.port))!;
      media.registerPeerTransportSecret(dev.id, item.sid, item.secret);
    }

    const devices = media.listReconciledDevices();
    const devA = devices.find((d) => d.endpoints.some((e) => e.port === addrA.port))!;
    const devB = devices.find((d) => d.endpoints.some((e) => e.port === addrB.port))!;

    const actor: MediaActorContext = {
      userId: 'admin-dsp',
      homeId: 'home-dsp',
      role: 'admin',
      grantedScopes: [],
      explicitMicrophoneConsent: true,
    };
    const route = await media.startRoute({
      actor,
      sourceKind: 'client-system-audio',
      sourceLabel: 'Native C++ Production Route',
      destinationDeviceIds: [devA.id, devB.id],
    });

    // 1. Assert production route ACTUALLY engaged the native C++ DSP worker (not silent TS fallback!)
    const handle = media.getRouteExecutionHandle(route.routeId)!;
    expect(route.processingEngine).toBe('native-cpp');
    expect(handle.processingEngine).toBe('native-cpp');

    // 2. Stream initial 440 Hz blocks through native C++ DSP into both encrypted network sinks
    const framesPerBlock = 480;
    const tone440 = makeSineStereoInterleaved(440, framesPerBlock, 48000);
    for (let i = 0; i < 4; i++) {
      await media.ingestRoutePcm({
        routeId: route.routeId,
        actor,
        interleavedFloat32: tone440,
        channels: 2,
        ptsUs: i * 10_000,
      });
    }

    // 3. Apply live DSP mutation directly to C++ NativeDspGraph (phase invert + -6 dB gain on devA,
    //    brickwall limiter -6 dBFS ceiling + low-pass EQ on devB) and ingest clock drift samples
    handle.updateSinkDsp(
      devA.id,
      {
        gainDb: -6,
        balance: 0,
        delayMs: 0,
        phaseInvert: true,
        limiterCeilingDb: -0.3,
        eqBands: [],
      },
      true,
    );
    handle.updateSinkDsp(
      devB.id,
      {
        gainDb: 6,
        balance: 0,
        delayMs: 0,
        phaseInvert: false,
        limiterCeilingDb: -6,
        eqBands: [{ id: 'lp-1', enabled: true, type: 'lowpass', frequencyHz: 800, gainDb: 0, q: 0.707 }],
      },
      true,
    );
    for (let k = 0; k < 6; k++) {
      const t1 = k * 100_000;
      const offset = k * 25; // +250 ppm clock drift
      handle.ingestClockSample(devB.id, {
        t1ClientSendUs: t1,
        t2ServerRecvUs: t1 + 400 + offset,
        t3ServerSendUs: t1 + 420 + offset,
        t4ClientRecvUs: t1 + 820,
      });
    }

    // 4. Simulate a real 200ms synchronous JavaScript event-loop stall mid-stream, then resume continuous blocks
    const stallStart = performance.now();
    while (performance.now() - stallStart < 200) {
      // Intentional synchronous JS stall
    }

    for (let i = 4; i < 12; i++) {
      await media.ingestRoutePcm({
        routeId: route.routeId,
        actor,
        interleavedFloat32: tone440,
        channels: 2,
        ptsUs: i * 10_000,
      });
    }
    await handle.flush();
    await new Promise((r) => setTimeout(r, 80));

    // Verify both network sinks received all 12 processed blocks cleanly with zero crash/corruption
    expect(rxA.length).toBe(12);
    expect(rxB.length).toBe(12);
    expect(handle.processedBlocks).toBe(12);

    // Verify native C++ DSP actually mutated samples on the wire:
    // Compare the settled pre-update block after the deliberate startup fade with -6 dB output.
    const magA0 = goertzelChannel(rxA[3]!, 2, 0, 440, 48000);
    const magA10 = goertzelChannel(rxA[10]!, 2, 0, 440, 48000);
    expect(magA0).toBeGreaterThan(0.25);
    expect(magA10).toBeGreaterThan(0.1);
    expect(magA10).toBeLessThan(magA0 * 0.65);

    // - devB block 10 had +6 dB gain pushed into -6 dBFS (~0.501) brickwall limiter ceiling!
    let maxPeakB10 = 0;
    for (const s of rxB[10]!) maxPeakB10 = Math.max(maxPeakB10, Math.abs(s));
    expect(maxPeakB10).toBeGreaterThan(0.35);
    expect(maxPeakB10).toBeLessThanOrEqual(0.515);

    await media.stopRoute(route.routeId, actor);
  }, 20_000);
});
