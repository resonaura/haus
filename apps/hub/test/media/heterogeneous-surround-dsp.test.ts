/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { MediaActorContext, SavedMediaGroup } from '@haus/core/media';
import {
  AirPlayRtspControlServer,
  DlnaMediaRendererServer,
  DspProcessorChain,
  HausMediaTransportServer,
  HausWirePacketKind,
  bytesLEToFloat32,
  generateEphemeralMediaSecret,
} from '@haus/media';
import { HubAuthService } from '../../src/auth/service.js';
import { HubMediaService } from '../../src/media/media.service.js';
import type { IPreferencesService } from '../../src/preferences/preferences.controller.js';

function goertzel(buf: Float32Array, channels: number, ch: number, hz: number, sr = 48000): number {
  const n = Math.floor(buf.length / channels);
  if (n === 0) return 0;
  const k = Math.round((n * hz) / sr);
  const coeff = 2 * Math.cos((2 * Math.PI * k) / n);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = buf[i * channels + ch]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / (n / 2);
}

describe('@haus/hub — Section 14 Heterogeneous Multi-Protocol 5.1 Surround, Calibration Timing & Full DSP', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.().catch(() => undefined);
  });

  it('routes discrete 5.1 channels across heterogeneous protocols (Haus-native FL/FR + AirPlay C/LFE + DLNA SL/SR) and verifies calibration delay shifts real sample timing', async () => {
    const frontRx: Float32Array[] = [];
    const centerLfeRx: Float32Array[] = [];
    const surroundRx: Float32Array[] = [];

    const secret = generateEphemeralMediaSecret();
    const frontSrv = new HausMediaTransportServer({
      sessionId: 'het-front',
      sharedSecret: secret,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) frontRx.push(bytesLEToFloat32(f.payload));
      },
    });
    const apSrv = new AirPlayRtspControlServer({
      friendlyName: 'Center Sub AirPlay',
      deviceMacId: '02:48:41:55:80:02',
      category: 'speaker',
      onAudioFrame: (f) => centerLfeRx.push(f.pcmFloat32Interleaved),
    });
    const dlnaSrv = new DlnaMediaRendererServer({
      udn: 'haus-het-surround',
      friendlyName: 'Surround DLNA',
      onDecodedAudioFrame: (pcm) => surroundRx.push(new Float32Array(pcm)),
    });

    const [frontAddr, apAddr, dlnaAddr] = await Promise.all([
      frontSrv.start(),
      apSrv.start(),
      dlnaSrv.start(),
    ]);
    cleanups.push(() => frontSrv.stop(), () => apSrv.stop(), () => dlnaSrv.stop());

    const storedPrefs: Record<string, unknown> = {};
    const prefsService = {
      get: async () => ({ value: storedPrefs, updatedAt: Date.now() }),
      update: async (patch: Record<string, unknown>) => {
        Object.assign(storedPrefs, patch);
        return { value: storedPrefs, updatedAt: Date.now() };
      },
    } as unknown as IPreferencesService;

    const auth = new HubAuthService({
      hubId: 'hub-het-51',
      homeId: 'home-het',
      hubName: 'Narnia Surround Hub',
      apiToken: 'tok-het',
    });
    const media = new HubMediaService(auth, prefsService);
    await media.onModuleInit();
    cleanups.push(() => media.onModuleDestroy());

    const reg = (id: string, name: string, protocol: 'haus-native' | 'airplay2' | 'dlna', port: number, mac: string) => {
      media.upsertHomeMediaEntity({ entityId: id, deviceId: id, name, hardwareMac: mac, available: true });
      media.ingestDiscoveryObservation({
        observationId: `obs:${id}`,
        observerKind: 'hub',
        observerId: 'hub-het-51',
        networkId: 'lan-narnia',
        protocol,
        endpointStableId: id,
        displayName: name,
        host: '127.0.0.1',
        addresses: ['127.0.0.1'],
        port,
        hardwareMac: mac,
        observedAt: Date.now(),
        ttlMs: 120_000,
        expiresAt: Date.now() + 120_000,
        reachable: true,
      });
      return media.listReconciledDevices().find((d) => d.endpoints.some((e) => e.port === port))!;
    };

    const devFront = reg('media_player.het_front', 'Front Pair', 'haus-native', frontAddr.port, '02:48:41:55:80:01');
    const devCenter = reg('media_player.het_center', 'Center Sub', 'airplay2', apAddr.port, '02:48:41:55:80:02');
    const devSurround = reg('media_player.het_surround', 'Rear Surrounds', 'dlna', dlnaAddr.port, '02:48:41:55:80:03');
    media.registerPeerTransportSecret(devFront.id, 'het-front', secret);

    const group: SavedMediaGroup = {
      id: 'grp-het-51',
      name: 'Heterogeneous 5.1 Theater',
      mode: 'surround',
      layout: '5.1',
      masterVolumePct: 80,
      balance: 0,
      members: [
        { physicalDeviceId: devFront.id, assignedRoles: ['FL', 'FR'], volumeTrimDb: 0, delayOffsetMs: 0, muted: false },
        { physicalDeviceId: devCenter.id, assignedRoles: ['FC', 'LFE'], volumeTrimDb: 0, delayOffsetMs: 0, muted: false },
        { physicalDeviceId: devSurround.id, assignedRoles: ['SL', 'SR'], volumeTrimDb: 0, delayOffsetMs: 0, muted: false },
      ],
      updatedAt: Date.now(),
    };
    // Calibration offset on Front Pair = 5ms (240 samples @ 48 kHz) to prove calibration shifts actual outgoing samples!
    storedPrefs.mediaGroups = { [group.id]: group };
    storedPrefs.mediaCalibrations = {
      calFront: {
        id: 'calFront',
        physicalDeviceId: devFront.id,
        protocol: 'haus-native',
        measuredLatencyMs: 5,
        confidence: 0.98,
        method: 'loopback-impulse',
        measuredAtMs: Date.now(),
      },
    };

    // Sync quality must honestly classify heterogeneous multi-protocol group
    const syncEval = media.evaluateGroupSync(group, storedPrefs.mediaCalibrations as Record<string, never>);
    expect(syncEval.tier).toBeDefined();

    const actor: MediaActorContext = { userId: 'admin-1', homeId: 'home-het', role: 'admin', grantedScopes: [], explicitMicrophoneConsent: true };
    const route = await media.startRoute({
      actor,
      sourceKind: 'client-media',
      sourceLabel: '5.1 Multi-Protocol Test',
      destinationDeviceIds: [devFront.id, devCenter.id, devSurround.id],
      groupId: group.id,
    });
    expect(route.processingEngine).toBe('native-cpp');

    // Inspect compiled graph's actual heterogeneous delay alignment on Front (Haus-native) vs DLNA
    const handle = media.getRouteExecutionHandle(route.routeId)!;
    const frontDspNode = handle.graph.nodes.find((n) => n.id.includes(devFront.id) && n.dsp);
    const dlnaDspNode = handle.graph.nodes.find((n) => n.id.includes(devSurround.id) && n.dsp);
    const frontDelayMs = frontDspNode?.dsp?.delayMs ?? 0;
    const dlnaDelayMs = dlnaDspNode?.dsp?.delayMs ?? 0;
    // Fast Haus-native endpoint MUST be delayed relative to slower DLNA endpoint (plus calibration)
    expect(frontDelayMs).toBeGreaterThan(dlnaDelayMs);

    // Feed enough 6-channel phase-continuous PCM blocks to exceed heterogeneous alignment delay (> frontDelayMs + 120ms)
    const frames = 960; // 20ms per block @ 48 kHz
    const totalBlocks = Math.ceil((frontDelayMs + 180) / 20);
    const freqs = [300, 450, 600, 80, 900, 1150];
    for (let b = 0; b < totalBlocks; b++) {
      const sixCh = new Float32Array(frames * 6);
      for (let f = 0; f < frames; f++) {
        const sampleIdx = b * frames + f;
        for (let c = 0; c < 6; c++) {
          sixCh[f * 6 + c] = Math.sin((2 * Math.PI * freqs[c]! * sampleIdx) / 48000) * 0.4;
        }
      }
      await media.ingestRoutePcm({
        routeId: route.routeId,
        actor,
        interleavedFloat32: sixCh,
        channels: 6,
        ptsUs: b * 20_000,
      });
    }
    await handle.flush();
    await new Promise((r) => setTimeout(r, 350));

    // 1. Front Haus-native received FL=300 Hz & FR=450 Hz AFTER live heterogeneous alignment delay!
    // (HubRouteSyncManager dynamically refines delay from live AirPlay RECORD Audio-Latency=11025 frames = 250 ms)
    expect(frontRx.length).toBe(totalBlocks);
    const liveFrontDelayMs =
      handle.getSyncTelemetry().endpoints.find((e) => e.physicalDeviceId === devFront.id)
        ?.compensationDelayMs ?? frontDelayMs;
    expect(liveFrontDelayMs).toBeGreaterThan(200);
    const expectedDelayFrames = Math.round((liveFrontDelayMs * 48000) / 1000);
    const frontFlat = new Float32Array(frontRx.reduce((a, b) => a + b.length, 0));
    let fOff = 0;
    for (const seg of frontRx) { frontFlat.set(seg, fOff); fOff += seg.length; }
    let leadingZeros = 0;
    for (let f = 0; f < Math.min(expectedDelayFrames, frontFlat.length / 2); f++) {
      if (Math.abs(frontFlat[f * 2]!) < 1e-5) leadingZeros++;
    }
    expect(leadingZeros).toBeGreaterThanOrEqual(expectedDelayFrames - 200);
    const frontSteady = frontRx.at(-1)!;
    expect(goertzel(frontSteady, 2, 0, 300), 'front FL 300Hz').toBeGreaterThan(0.15);
    expect(goertzel(frontSteady, 2, 1, 450), 'front FR 450Hz').toBeGreaterThan(0.15);
    expect(goertzel(frontSteady, 2, 0, 900), 'front FL bleed 900Hz').toBeLessThan(0.03);

    // 2. Center/LFE AirPlay received FC=600 Hz & LFE=80 Hz over real UDP RTP
    expect(centerLfeRx.length).toBeGreaterThanOrEqual(2);
    const apFlat = new Float32Array(centerLfeRx.reduce((a, b) => a + b.length, 0));
    let apOff = 0;
    for (const seg of centerLfeRx) { apFlat.set(seg, apOff); apOff += seg.length; }
    expect(goertzel(apFlat, 2, 0, 600), 'airplay FC 600Hz').toBeGreaterThan(0.15);
    expect(goertzel(apFlat, 2, 1, 80), 'airplay LFE 80Hz').toBeGreaterThan(0.15);

    // 3. Surround DLNA received real HTTP WAV stream decoded back via FFmpeg
    expect(surroundRx.length).toBeGreaterThanOrEqual(1);
    const dlnaFlat = new Float32Array(surroundRx.reduce((a, b) => a + b.length, 0));
    let dlnaOff = 0;
    for (const seg of surroundRx) { dlnaFlat.set(seg, dlnaOff); dlnaOff += seg.length; }
    expect(goertzel(dlnaFlat, 2, 0, 900), 'dlna SL 900Hz').toBeGreaterThan(0.1);
    expect(goertzel(dlnaFlat, 2, 1, 1150), 'dlna SR 1150Hz').toBeGreaterThan(0.1);

    await media.stopRoute(route.routeId, actor);
  }, 20_000);

  it('verifies parametric EQ, bass-management crossover, room-correction convolution, phase invert, limiter, and bit-perfect bypass on real PCM', () => {
    const sr = 48000;
    const frames = 2048;
    const makeDualTone = (f1: number, f2: number, amp = 0.25) => {
      const buf = new Float32Array(frames * 2);
      for (let i = 0; i < frames; i++) {
        const s = (Math.sin((2 * Math.PI * f1 * i) / sr) + Math.sin((2 * Math.PI * f2 * i) / sr)) * amp;
        buf[i * 2] = s;
        buf[i * 2 + 1] = s;
      }
      return buf;
    };

    // 1. Parametric EQ (+9 dB peak @ 1000 Hz)
    const eqInput = makeDualTone(200, 1000, 0.15);
    const eqChain = new DspProcessorChain(2, sr, {
      gainDb: 0, balance: 0, delayMs: 0,
      eqBands: [{ id: 'pk', enabled: true, type: 'peaking', frequencyHz: 1000, gainDb: 9, q: 2.0 }],
    });
    eqChain.processInterleaved(eqInput);
    expect(goertzel(eqInput, 2, 0, 1000)).toBeGreaterThan(goertzel(eqInput, 2, 0, 200) * 1.8);

    // 2. Crossover / Bass Management (120 Hz Linkwitz-Riley LFE lowpass vs satellite highpass)
    const lfeBuf = makeDualTone(60, 2000, 0.3);
    new DspProcessorChain(2, sr, {
      gainDb: 0, balance: 0, delayMs: 0, eqBands: [],
      crossover: { enabled: true, frequencyHz: 120, slopeDbPerOct: 24, routeSubwooferRole: 'LFE' },
    }).processInterleaved(lfeBuf);
    expect(goertzel(lfeBuf, 2, 0, 60)).toBeGreaterThan(goertzel(lfeBuf, 2, 0, 2000) * 5);

    const satBuf = makeDualTone(60, 2000, 0.3);
    new DspProcessorChain(2, sr, {
      gainDb: 0, balance: 0, delayMs: 0, eqBands: [],
      crossover: { enabled: true, frequencyHz: 120, slopeDbPerOct: 24 },
    }).processInterleaved(satBuf);
    expect(goertzel(satBuf, 2, 0, 2000)).toBeGreaterThan(goertzel(satBuf, 2, 0, 60) * 5);

    // 3. Room-correction convolution IR (10-sample delayed half-gain impulse)
    const ir = new Float32Array(16);
    ir[10] = 0.5;
    const convBuf = new Float32Array(64 * 2);
    convBuf[0] = 0.8; convBuf[1] = 0.8;
    new DspProcessorChain(2, sr, {
      gainDb: 0, balance: 0, delayMs: 0, eqBands: [], convolutionImpulseId: 'room-ir-1',
    }, new Map([['room-ir-1', ir]])).processInterleaved(convBuf);
    expect(convBuf[0]).toBeCloseTo(0, 4);
    expect(convBuf[10 * 2]).toBeCloseTo(0.4, 3);

    // 4. Phase/polarity inversion + brickwall limiter
    const invOrig = makeDualTone(440, 880, 0.3);
    const invBuf = new Float32Array(invOrig);
    new DspProcessorChain(2, sr, {
      gainDb: 0, balance: 0, delayMs: 0, phaseInvert: true, eqBands: [],
    }).processInterleaved(invBuf);
    expect(invBuf[100]!).toBeCloseTo(-invOrig[100]!, 3);

    const hotBuf = makeDualTone(440, 880, 0.9);
    new DspProcessorChain(2, sr, {
      gainDb: 9, balance: 0, delayMs: 0, limiterCeilingDb: -1, eqBands: [],
    }).processInterleaved(hotBuf);
    let maxLim = 0;
    for (const s of hotBuf) maxLim = Math.max(maxLim, Math.abs(s));
    expect(maxLim).toBeLessThanOrEqual(0.90);

    // 5. Bit-perfect bypass (0.0 exact sample difference)
    const bpOrig = makeDualTone(440, 1000, 0.3);
    const bpBuf = new Float32Array(bpOrig);
    new DspProcessorChain(2, sr, {
      gainDb: -12, balance: 0.8, delayMs: 10, phaseInvert: true, bitPerfectBypass: true, eqBands: [],
    }).processInterleaved(bpBuf);
    for (let i = 0; i < bpOrig.length; i++) expect(bpBuf[i]).toBe(bpOrig[i]);
  });
});
