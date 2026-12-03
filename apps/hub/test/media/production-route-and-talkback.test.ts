/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MEDIA_API_PATHS } from '@haus/core/media';
import {
  AirPlayRtspControlServer,
  bytesLEToFloat32,
  CastV2DevReceiverServer,
  createOpenScreenDeveloperReceiverIdentity,
  DlnaMediaRendererServer,
  FCastReceiverServer,
  HausMediaTransportServer,
  HausWirePacketKind,
} from '@haus/media';
import {
  bootIsolatedMediaHub,
  estimateDominantZeroCrossHz,
  generateWebmOpusToneFixture,
  makeObservation,
  makeSineStereoInterleaved,
  rms,
} from './test-harness.js';

describe('@haus/hub — Production Media Dispatcher & Streaming WebM Camera Talkback', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  const bootIsolatedHub = (prefsValue: Record<string, unknown> = {}) =>
    bootIsolatedMediaHub(cleanups, { prefsValue });

  it('routes real PCM from Hub HTTP API simultaneously to Haus-native, AirPlay, DLNA, FCast, Cast, and native loopback via production MediaSenderSessionPool', async () => {
    const { mediaService, baseUrl } = await bootIsolatedHub();
    const tmpDir = mkdtempSync(join(tmpdir(), 'haus-hub-loopback-'));
    cleanups.push(async () => rmSync(tmpDir, { recursive: true, force: true }));

    const received = {
      haus: [] as Float32Array[],
      airplay: [] as Float32Array[],
      dlna: [] as Float32Array[],
      fcast: [] as Float32Array[],
      cast: [] as Float32Array[],
    };

    const peerSecret = 'a'.repeat(64);
    const hausServer = new HausMediaTransportServer({
      sessionId: 'peer-haus-session',
      sharedSecret: peerSecret,
      host: '127.0.0.1',
      port: 0,
      onFrame: (frame) => {
        if (frame.kind === HausWirePacketKind.AudioPcm) {
          received.haus.push(bytesLEToFloat32(frame.payload));
        }
      },
    });
    const hausAddr = await hausServer.start();
    cleanups.push(() => hausServer.stop());

    const airplayServer = new AirPlayRtspControlServer({
      friendlyName: 'Isolated AirPlay Receiver',
      deviceMacId: 'AA:BB:CC:DD:EE:01',
      category: 'speaker',
      host: '127.0.0.1',
      port: 0,
      onAudioFrame: (frame) => received.airplay.push(frame.pcmFloat32Interleaved),
    });
    const airplayAddr = await airplayServer.start();
    cleanups.push(() => airplayServer.stop());

    const dlnaServer = new DlnaMediaRendererServer({
      udn: 'uuid:haus-dlna-test-1',
      friendlyName: 'Isolated DLNA Renderer',
      host: '127.0.0.1',
      port: 0,
      onDecodedAudioFrame: (samples) => received.dlna.push(samples),
    });
    const dlnaAddr = await dlnaServer.start();
    cleanups.push(() => dlnaServer.stop());

    const fcastServer = new FCastReceiverServer({
      host: '127.0.0.1',
      port: 0,
      onDecodedAudioFrame: (samples) => received.fcast.push(samples),
    });
    const fcastAddr = await fcastServer.start();
    cleanups.push(() => fcastServer.stop());

    const castServer = new CastV2DevReceiverServer({
      friendlyName: 'Isolated Cast Receiver',
      identity: createOpenScreenDeveloperReceiverIdentity('cast-test-1'),
      onDecodedAudioFrame: (samples) => received.cast.push(samples),
    });
    const castAddr = await castServer.start();
    cleanups.push(() => castServer.stop());

    mediaService.ingestDiscoveryObservation(
      makeObservation('haus-1', 'haus-native', hausAddr.host, hausAddr.port, 'Peer Haus Receiver'),
    );
    mediaService.ingestDiscoveryObservation(
      makeObservation('ap-1', 'airplay2', airplayAddr.host, airplayAddr.port, 'AirPlay Receiver'),
    );
    mediaService.ingestDiscoveryObservation(
      makeObservation('dlna-1', 'dlna', dlnaAddr.host, dlnaAddr.port, 'DLNA Receiver'),
    );
    mediaService.ingestDiscoveryObservation(
      makeObservation('fcast-1', 'fcast', fcastAddr.host, fcastAddr.port, 'FCast Receiver'),
    );
    mediaService.ingestDiscoveryObservation(
      makeObservation('cast-1', 'cast', castAddr.host, castAddr.port, 'Cast Receiver'),
    );
    mediaService.ingestDiscoveryObservation(
      makeObservation('lb-1', 'physical', '127.0.0.1', 0, 'Narnia Loopback Output'),
    );

    const devices = mediaService.listReconciledDevices();
    const byName = (name: string) => {
      const found = devices.find((d) => d.name === name);
      if (!found) throw new Error(`missing_device:${name}`);
      return found;
    };

    const devHaus = byName('Peer Haus Receiver');
    const devAp = byName('AirPlay Receiver');
    const devDlna = byName('DLNA Receiver');
    const devFcast = byName('FCast Receiver');
    const devCast = byName('Cast Receiver');
    const devLoopback = byName('Narnia Loopback Output');

    mediaService.registerPeerTransportSecret(devHaus.id, 'peer-haus-session', peerSecret);
    const loopbackPath = join(tmpDir, 'out.f32le');
    mediaService.registerPhysicalLoopbackSink(devLoopback.id, loopbackPath);

    // 1. Start simultaneous 5-protocol heterogeneous route + separate native loopback route via REAL Hub HTTP API
    const startRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceKind: 'client-system-audio',
        sourceLabel: 'Deterministic 440Hz Multi-Protocol Check',
        destinationDeviceIds: [devHaus.id, devAp.id, devDlna.id, devFcast.id, devCast.id],
      }),
    });
    expect(startRes.status).toBe(201);
    const route = (await startRes.json()) as { routeId: string };
    expect(mediaService.getActiveSenderSessionCount()).toBe(5);

    const loopbackRouteRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceKind: 'client-system-audio',
        sourceLabel: 'Native Loopback Check',
        destinationDeviceIds: [devLoopback.id],
        initialVolumePct: 100,
      }),
    });
    expect(loopbackRouteRes.status).toBe(201);
    const loopbackRoute = (await loopbackRouteRes.json()) as { routeId: string };
    // Startup caps also apply to explicit initialVolumePct. Raise the isolated digital
    // reference interactively only after the route has established its conservative gain.
    const referenceVolume = await fetch(`${baseUrl}${MEDIA_API_PATHS.routeVolume(loopbackRoute.routeId)}`, {
      method: 'POST', headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ volumePct: 100 }),
    });
    expect(referenceVolume.status).toBe(200);
    expect(mediaService.getActiveSenderSessionCount()).toBe(6);

    // 2. Push 2.5s deterministic 440Hz PCM into the heterogeneous route (fills max 2000ms heterogeneous alignment delay + 500ms steady-state audio)
    const totalFrames = 120_000;
    const tone = makeSineStereoInterleaved(440, totalFrames, 48000);
    const chunkFrames = 12_000;
    for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
      const slice = tone.subarray(offset * 2, (offset + chunkFrames) * 2);
      const buf = Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength);
      const ingestRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routePcm(route.routeId)}`, {
        method: 'POST',
        headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
        body: JSON.stringify({
          samplesBase64: buf.toString('base64'),
          channels: 2,
          ptsUs: Math.round((offset * 1_000_000) / 48000),
          eof: offset + chunkFrames >= totalFrames,
        }),
      });
      expect(ingestRes.status).toBe(200);
    }

    // 3. Push 0.2s deterministic 440Hz PCM into native loopback route & stop ONLY loopback route (verifies session isolation)
    const loopbackTone = makeSineStereoInterleaved(440, 9600, 48000);
    const lbBuf = Buffer.from(loopbackTone.buffer, loopbackTone.byteOffset, loopbackTone.byteLength);
    const lbIngest = await fetch(`${baseUrl}${MEDIA_API_PATHS.routePcm(loopbackRoute.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ samplesBase64: lbBuf.toString('base64'), channels: 2, ptsUs: 0, eof: true }),
    });
    expect(lbIngest.status).toBe(200);

    const stopLoopback = await fetch(`${baseUrl}${MEDIA_API_PATHS.routeStop(loopbackRoute.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(stopLoopback.status).toBe(200);
    // Stopping loopback route MUST NOT tear down the 5 active network protocol sessions
    expect(mediaService.getActiveSenderSessionCount()).toBe(5);

    await new Promise((r) => setTimeout(r, 250));

    const concat = (arr: Float32Array[]) => {
      const total = arr.reduce((a, b) => a + b.length, 0);
      const out = new Float32Array(total);
      let pos = 0;
      for (const part of arr) {
        out.set(part, pos);
        pos += part.length;
      }
      return out;
    };

    const tail = (arr: Float32Array, count: number) => arr.subarray(Math.max(0, arr.length - count));

    const hausSamples = concat(received.haus);
    const apSamples = concat(received.airplay);
    const dlnaSamples = concat(received.dlna);
    const fcastSamples = concat(received.fcast);
    const castSamples = concat(received.cast);

    expect(hausSamples.length, 'haus len').toBeGreaterThanOrEqual(200_000);
    expect(rms(tail(hausSamples, 24000)), 'haus tail rms').toBeGreaterThan(0.15);
    expect(estimateDominantZeroCrossHz(tail(hausSamples, 24000), 2), 'haus hz').toBeGreaterThan(400);
    expect(estimateDominantZeroCrossHz(tail(hausSamples, 24000), 2), 'haus hz').toBeLessThan(480);

    expect(apSamples.length, 'airplay len').toBeGreaterThanOrEqual(48_000);
    expect(rms(tail(apSamples, 24000)), 'airplay tail rms').toBeGreaterThan(0.15);

    expect(dlnaSamples.length, 'dlna len').toBeGreaterThanOrEqual(48_000);
    expect(rms(tail(dlnaSamples, 24000)), 'dlna tail rms').toBeGreaterThan(0.15);

    expect(fcastSamples.length, 'fcast len').toBeGreaterThanOrEqual(48_000);
    expect(rms(tail(fcastSamples, 24000)), 'fcast tail rms').toBeGreaterThan(0.15);

    expect(castSamples.length, 'cast len').toBeGreaterThanOrEqual(48_000);
    expect(rms(tail(castSamples, 24000)), 'cast tail rms').toBeGreaterThan(0.15);

    const stopRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routeStop(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(stopRes.status).toBe(200);
    expect(mediaService.getActiveSenderSessionCount()).toBe(0);

    const loopbackRaw = readFileSync(loopbackPath);
    const loopbackPcm = bytesLEToFloat32(loopbackRaw);
    expect(loopbackPcm.length, 'loopback len').toBeGreaterThanOrEqual(12000);
    expect(rms(loopbackPcm), 'loopback rms').toBeGreaterThan(0.15);
  }, 20_000);

  it('streams real WebM/Opus over Hub camera talkback HTTP endpoint, decodes via FFmpeg, and delivers PCM to external Hub speaker without opening camera mic', async () => {
    const peerSecret = 'b'.repeat(64);
    const receivedFrames: Float32Array[] = [];
    const extHubReceiver = new HausMediaTransportServer({
      sessionId: 'ext-hub-talkback',
      sharedSecret: peerSecret,
      host: '127.0.0.1',
      port: 0,
      onFrame: (frame) => {
        if (frame.kind === HausWirePacketKind.AudioPcm) {
          receivedFrames.push(bytesLEToFloat32(frame.payload));
        }
      },
    });
    const extAddr = await extHubReceiver.start();
    cleanups.push(() => extHubReceiver.stop());

    const { mediaService, baseUrl } = await bootIsolatedHub({
      cameraTalkbackTargets: {
        'camera.narnia_door': {
          cameraEntityId: 'camera.narnia_door',
          mode: 'media-endpoint',
          targetDeviceId: 'media_player.narnia_ext_speaker',
          cameraMicAuthorized: false,
          speakerVolumePct: 90,
        },
      },
    });

    mediaService.ingestDiscoveryObservation({
      ...makeObservation('ext-spk', 'haus-native', extAddr.host, extAddr.port, 'Narnia External Speaker'),
      haEntityId: 'media_player.narnia_ext_speaker',
    });
    const extDev = mediaService.listReconciledDevices().find((d) => d.name === 'Narnia External Speaker')!;
    mediaService.registerPeerTransportSecret(extDev.id, 'ext-hub-talkback', peerSecret);

    const webmBytes = generateWebmOpusToneFixture(660, 0.35);
    expect(webmBytes.byteLength).toBeGreaterThan(500);

    const res = await fetch(`${baseUrl}/api/cameras/camera.narnia_door/talk`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer admin-tok',
        'x-haus-client': '1',
        'content-type': 'audio/webm;codecs=opus',
      },
      body: new Uint8Array(webmBytes),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-haus-talkback-camera-mic-active')).toBe('0');
    expect(res.headers.get('x-haus-talkback-destinations')).toContain('media_player.narnia_ext_speaker');
    await res.arrayBuffer();

    await new Promise((r) => setTimeout(r, 100));
    const totalSamples = receivedFrames.reduce((a, b) => a + b.length, 0);
    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const f of receivedFrames) {
      merged.set(f, offset);
      offset += f.length;
    }

    expect(merged.length).toBeGreaterThan(10000);
    expect(rms(merged)).toBeGreaterThan(0.1);
    const freq = estimateDominantZeroCrossHz(merged, 2, 48000);
    expect(freq).toBeGreaterThan(600);
    expect(freq).toBeLessThan(720);
    expect(mediaService.getActiveSenderSessionCount()).toBe(0);
  }, 15_000);
});
