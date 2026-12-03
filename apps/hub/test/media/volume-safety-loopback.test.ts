/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEDIA_API_PATHS,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  volumePctToLinearAmplitude,
  type MediaActorContext,
} from '@haus/core/media';
import { HausMediaTransportClient, HausWirePacketKind } from '@haus/media';
import { HubAuthService } from '../../src/auth/service.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { bootIsolatedMediaHub, makeSineStereoInterleaved } from './test-harness.js';

function rmsAndPeak(samples: Float32Array, startFrame: number, endFrame: number, channels = 2) {
  let sumSq = 0;
  let peak = 0;
  const s = Math.max(0, startFrame);
  const e = Math.min(Math.floor(samples.length / channels), endFrame);
  let count = 0;
  for (let f = s; f < e; f++) {
    for (let c = 0; c < channels; c++) {
      const v = samples[f * channels + c] ?? 0;
      const abs = Math.abs(v);
      if (abs > peak) peak = abs;
      sumSq += v * v;
      count++;
    }
  }
  return { rms: count > 0 ? Math.sqrt(sumSq / count) : 0, peak };
}

async function readFloat32File(path: string): Promise<Float32Array> {
  const buf = await readFile(path);
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

describe('@haus/hub — P0 Gain Safety, Mute, Emergency Stop & Digital Loopback Amplitude Proof', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('proves conservative startup, -6 dB half amplitude, -20 dB tenfold reduction, mute silence, bit-perfect mute, and per-destination isolation in digital loopback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'haus-gain-loopback-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const sinkPathA = join(dir, 'sink-a.f32');
    const sinkPathB = join(dir, 'sink-b.f32');

    const { mediaService, baseUrl } = await bootIsolatedMediaHub(cleanups);

    for (const [id, name, mac, sink] of [
      ['media_player.living_physical', 'Living Physical', '00:11:22:70:00:01', sinkPathA],
      ['media_player.kitchen_physical', 'Kitchen Physical', '00:11:22:70:00:02', sinkPathB],
    ] as const) {
      mediaService.upsertHomeMediaEntity({
        entityId: id,
        deviceId: id,
        name,
        hardwareMac: mac,
        available: true,
      });
      mediaService.ingestDiscoveryObservation({
        observationId: `obs:${id}`,
        observerKind: 'hub',
        observerId: 'hub-prod-test',
        networkId: 'lan',
        protocol: 'physical',
        endpointStableId: id,
        haEntityId: id,
        displayName: name,
        host: '127.0.0.1',
        addresses: ['127.0.0.1'],
        port: 0,
        hardwareMac: mac,
        observedAt: Date.now(),
        ttlMs: 120_000,
        expiresAt: Date.now() + 120_000,
        reachable: true,
      });
      const dev = mediaService.listReconciledDevices().find((d) => d.primaryEntityId === id)!;
      mediaService.registerPhysicalLoopbackSink(dev.id, sink);
    }

    const devices = mediaService.listReconciledDevices();
    const devA = devices.find((d) => d.primaryEntityId === 'media_player.living_physical')!;
    const devB = devices.find((d) => d.primaryEntityId === 'media_player.kitchen_physical')!;

    // 1. Route start uses safe conservative startup level (25% ~= -37.5 dB, never 0 dBFS blast)
    const startRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceKind: 'client-system-audio',
        sourceLabel: 'Safe Gain Test',
        destinationDeviceIds: [devA.id, devB.id],
      }),
    });
    expect(startRes.status).toBe(201);
    const route = (await startRes.json()) as { routeId: string; volumePct: number; muted: boolean };
    expect(route.volumePct).toBe(SAFE_DEFAULT_STARTUP_VOLUME_PCT);
    expect(route.muted).toBe(false);

    const blockFrames = 4800; // 100 ms per step @ 48 kHz
    const toneFullScale = makeSineStereoInterleaved(440, blockFrames, 48000);
    const sendStage = async (ptsStartFrames: number, repeats = 3) => {
      for (let i = 0; i < repeats; i++) {
        const res = await fetch(`${baseUrl}${MEDIA_API_PATHS.routePcm(route.routeId)}`, {
          method: 'POST',
          headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
          body: JSON.stringify({
            samplesBase64: Buffer.from(toneFullScale.buffer).toString('base64'),
            channels: 2,
            ptsUs: Math.round(((ptsStartFrames + i * blockFrames) / 48000) * 1_000_000),
          }),
        });
        expect(res.status, await res.clone().text()).toBe(200);
        if (ptsStartFrames === 0 && i === 0) {
          const body = (await res.json()) as { status: string; deliveredSinkFrames: Record<string, number> };
          const h = mediaService.getRouteExecutionHandle(route.routeId);
          expect(
            Object.keys(body.deliveredSinkFrames).length,
            JSON.stringify({
              body,
              eng: h?.processingEngine,
              blocks: h?.processedBlocks,
              sinks: h?.graph.nodes.map((n) => ({ id: n.id, kind: n.kind, dev: n.physicalDeviceId, prot: n.protocol })),
              devAEndpoints: devA.endpoints,
              sinkErrs: h?.sinkErrors,
              sinkSt: h?.sinkStatuses,
            }),
          ).toBeGreaterThan(0);
        }
        await new Promise((r) => setTimeout(r, 95));
      }
      // Allow real-time playback ring to drain settled stage before switching gain
      await new Promise((r) => setTimeout(r, 120));
    };

    // Stage 0 [frames 0..14400]: conservative startup level (25%) — zero full-scale transient
    await sendStage(0, 3);

    // Stage 1 [frames 14400..28800]: 100% reference level (0 dB)
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeVolume(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ volumePct: 100 }),
    });
    await sendStage(14400, 3);

    // Stage 2 [frames 28800..43200]: 88% (-6.0 dB => ~0.50x RMS)
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeVolume(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ volumePct: 88 }),
    });
    await sendStage(28800, 3);

    // Stage 3 [frames 43200..57600]: 60% (-20.0 dB => ~0.10x RMS)
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeVolume(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ volumePct: 60 }),
    });
    await sendStage(43200, 3);

    // Stage 4 [frames 57600..72000]: bitPerfectBypass + Master Mute => exact digital silence (0.0)!
    const handle = mediaService.getRouteExecutionHandle(route.routeId)!;
    handle.updateSinkDsp(devA.id, {
      gainDb: 0, balance: 0, delayMs: 0, bitPerfectBypass: true, eqBands: [],
    }, true);
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeMute(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ muted: true }),
    });
    await sendStage(57600, 3);

    // Stage 5 [frames 72000..86400]: Unmute restores 60% (-20 dB) without jumping to 100%,
    // AND set ONLY devA to 88% (-6 dB) while devB MUST stay at 60% (-20 dB)!
    handle.updateSinkDsp(devA.id, {
      gainDb: 0, balance: 0, delayMs: 0, bitPerfectBypass: false, eqBands: [],
    }, true);
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeMute(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ muted: false }),
    });
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeEndpointVolume(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: devA.id, volumePct: 88 }),
    });
    await sendStage(72000, 3);

    // Flush final blocks cleanly before emergency stop verification
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routePcm(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        samplesBase64: Buffer.from(toneFullScale.buffer).toString('base64'),
        channels: 2,
        ptsUs: Math.round((86400 / 48000) * 1_000_000),
        eof: true,
      }),
    });
    await new Promise((r) => setTimeout(r, 150));

    // Emergency stop shuts down active route cleanly
    const stopAllRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.emergencyStop}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(stopAllRes.status).toBe(200);
    const stopAllBody = (await stopAllRes.json()) as { stoppedRoutes: number };
    expect(stopAllBody.stoppedRoutes).toBe(1);
    expect((await mediaService.getFullMediaOverview()).activeRoutes).toHaveLength(0);

    const pcmA = await readFloat32File(sinkPathA);
    const pcmB = await readFloat32File(sinkPathB);
    expect(
      pcmA.length,
      JSON.stringify({ lenA: pcmA.length, lenB: pcmB.length, sStatus: handle.sinkStatuses, sErr: handle.sinkErrors, frames: handle.deliveredSinkFrames }),
    ).toBeGreaterThan(100_000);

    // Inspect settled windows inside each 300ms (14,400 frame) stage (skip first 4800 frames of ramp)
    const s0A = rmsAndPeak(pcmA, 4800, 14000);
    const s1A = rmsAndPeak(pcmA, 19200, 28400);
    const s2A = rmsAndPeak(pcmA, 33600, 42800);
    const s3A = rmsAndPeak(pcmA, 48000, 57200);
    const s4A = rmsAndPeak(pcmA, 64000, 71600);
    const s5A = rmsAndPeak(pcmA, 76800, 86000);
    const s5B = rmsAndPeak(pcmB, 76800, 86000);

    // Safe startup check: conservative 25% (-37.5 dB -> ~0.0133x), zero full-scale transient even in frame 0..14400
    const startupFullA = rmsAndPeak(pcmA, 0, 14400);
    expect(
      startupFullA.peak,
      JSON.stringify({
        eng: handle.processingEngine,
        b0: rmsAndPeak(pcmA, 0, 4800),
        b1: rmsAndPeak(pcmA, 4800, 9600),
        b2: rmsAndPeak(pcmA, 9600, 14400),
        b3: rmsAndPeak(pcmA, 14400, 19200),
        b4: rmsAndPeak(pcmA, 19200, 24000),
        lenA: pcmA.length,
        s1A,
        s2A,
        s3A,
        s4A,
        s5A,
        s5B,
      }),
    ).toBeLessThan(0.03);
    expect(s0A.rms).toBeGreaterThan(0.002);

    // 100% ref RMS ~= 0.45 / sqrt(2) = 0.318
    expect(s1A.rms).toBeGreaterThan(0.28);

    // -6 dB (88%) reduces amplitude by ~half (0.501x)
    const ratioMinus6Db = s2A.rms / s1A.rms;
    expect(ratioMinus6Db).toBeGreaterThan(0.45);
    expect(ratioMinus6Db).toBeLessThan(0.56);

    // -20 dB (60%) reduces amplitude by ~tenfold (0.100x)
    const ratioMinus20Db = s3A.rms / s1A.rms;
    expect(ratioMinus20Db).toBeGreaterThan(0.085);
    expect(ratioMinus20Db).toBeLessThan(0.115);

    // Mute (even under bitPerfectBypass) -> exact digital silence!
    expect(s4A.peak).toBe(0);

    // Per-destination isolation on Stage 5: A rose to 88% (-6 dB), B stayed at 60% (-20 dB)!
    expect(s5A.rms / s1A.rms).toBeGreaterThan(0.45);
    expect(s5A.rms / s1A.rms).toBeLessThan(0.56);
    expect(s5B.rms / s1A.rms).toBeGreaterThan(0.085);
    expect(s5B.rms / s1A.rms).toBeLessThan(0.115);
  }, 20_000);

  it('proves HubReceiverOutputSink over haus-native applies ControlJson perceptual volume and mute safely', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'haus-rx-gain-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const rxLoopback = join(dir, 'rx.f32');

    const auth = new HubAuthService({
      hubId: 'hub-rx-gain',
      homeId: 'home-rx-gain',
      hubName: 'Receiver Gain Hub',
      apiToken: 'tok',
    });
    const media = new HubMediaService(auth);
    await media.onModuleInit();
    cleanups.push(() => media.onModuleDestroy());

    const sink = media.getReceiverOutputSink()!;
    sink.configureTestSink({ loopbackSinkPath: rxLoopback });
    const status = (await media.getFullMediaOverview()).receiver!;
    const port = status.bindings.hausNativePort!;

    const actor: MediaActorContext = { userId: 'a', homeId: 'home-rx-gain', role: 'admin', grantedScopes: [] };
    // Even if receiver starts at defaultVolumePct, startup volume stays safe & conservative
    expect(sink.telemetry().volumePct).toBeLessThanOrEqual(35);

    // Stream via HausMediaTransportClient with live ControlJson volume changes
    const { devices } = await media.getFullMediaOverview(Date.now(), actor);
    expect(Array.isArray(devices)).toBe(true);
    const rxSecret = (media as unknown as { sharedSecret: string }).sharedSecret;
    const client = new HausMediaTransportClient({
      sessionId: 'hub-rx:hub-rx-gain',
      sharedSecret: rxSecret,
      host: '127.0.0.1',
      port,
    });
    await client.connect();
    cleanups.push(async () => client.close());

    const tone = makeSineStereoInterleaved(520, 4800, 48000);
    // 1. 100% (300 ms paced in real time so loopback captures exact segment)
    client.send({ kind: HausWirePacketKind.ControlJson, flags: 0, ptsUs: 0n, payload: Buffer.from(JSON.stringify({ type: 'volume', volumePct: 100, muted: false }), 'utf8') });
    await new Promise((r) => setTimeout(r, 30));
    for (let i = 0; i < 3; i++) {
      client.sendPcm(tone, BigInt(i * 100_000));
      await new Promise((r) => setTimeout(r, 95));
    }
    await new Promise((r) => setTimeout(r, 120));
    // 2. 60% (-20 dB)
    client.send({ kind: HausWirePacketKind.ControlJson, flags: 0, ptsUs: 0n, payload: Buffer.from(JSON.stringify({ type: 'volume', volumePct: 60, muted: false }), 'utf8') });
    await new Promise((r) => setTimeout(r, 30));
    for (let i = 3; i < 6; i++) {
      client.sendPcm(tone, BigInt(i * 100_000));
      await new Promise((r) => setTimeout(r, 95));
    }
    await new Promise((r) => setTimeout(r, 120));
    // 3. Muted
    client.send({ kind: HausWirePacketKind.ControlJson, flags: 0, ptsUs: 0n, payload: Buffer.from(JSON.stringify({ type: 'volume', volumePct: 60, muted: true }), 'utf8') });
    await new Promise((r) => setTimeout(r, 30));
    for (let i = 6; i < 9; i++) {
      client.sendPcm(tone, BigInt(i * 100_000));
      await new Promise((r) => setTimeout(r, 95));
    }
    await new Promise((r) => setTimeout(r, 200));
    await sink.close();

    const pcm = await readFloat32File(rxLoopback);
    const full = rmsAndPeak(pcm, 3000, 12000);
    const minus20 = rmsAndPeak(pcm, 18000, 26000);
    const mutedSeg = rmsAndPeak(pcm, 34000, 41000);
    expect(full.rms).toBeGreaterThan(0.25);
    expect(minus20.rms / full.rms).toBeGreaterThan(0.06);
    expect(minus20.rms / full.rms).toBeLessThan(0.14);
    expect(mutedSeg.peak).toBe(0);
    expect(volumePctToLinearAmplitude(60, false)).toBeCloseTo(0.1, 3);
  }, 20_000);
});
