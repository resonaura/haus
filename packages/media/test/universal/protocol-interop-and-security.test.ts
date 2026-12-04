/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { HubMediaReceiverConfig } from '@haus/core/media';
import {
  AirPlayRtspControlServer,
  AirPlayRtspSenderClient,
  buildAppleHomeAirPlayAccessoryDescriptor,
  CastV2DevReceiverServer,
  CastV2SenderClient,
  createOpenScreenDeveloperReceiverIdentity,
  DlnaControllerClient,
  DlnaLiveStreamServer,
  DlnaMediaRendererServer,
  encodeAirPlayRtpL16Packet,
  FCastReceiverServer,
  FCastSenderClient,
  HubReceiverCoordinator,
  openEncryptedAirPlayRtpPacket,
} from '../../src/protocols/index.js';

const execFileAsync = promisify(execFile);

function makeStereoSine(frames: number, freqHz: number, sampleRate = 48000): Float32Array {
  const out = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const s = 0.6 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    out[i * 2] = s;
    out[i * 2 + 1] = s;
  }
  return out;
}

function measureRms(samples: readonly number[]): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / samples.length);
}

describe('Stage C protocol interoperability, encryption, and receiver policies', () => {
  it('completes AirPlay HAP Pair-Verify M1-M4, streams ChaCha20-Poly1305 RTP, rejects unpaired/tampered packets, and separates FairPlay DRM', async () => {
    const received: number[] = [];
    let verifiedPeer: string | undefined;

    const server = new AirPlayRtspControlServer({
      friendlyName: 'Haus Lab Speaker',
      deviceMacId: 'AA:BB:CC:DD:EE:01',
      category: 'speaker',
      requirePairVerify: true,
      onPairVerifyEstablished: (peerId) => {
        verifiedPeer = peerId;
      },
      onAudioFrame: (frame) => {
        for (let i = 0; i < frame.pcmFloat32Interleaved.length; i++) {
          received.push(frame.pcmFloat32Interleaved[i]!);
        }
      },
    });
    const bound = await server.start();

    try {
      // Unpaired client must be rejected with 401 on SETUP
      const unpaired = new AirPlayRtspSenderClient(bound.host, bound.port);
      await expect(unpaired.connectAndStartRecord({ encryptedSession: false })).rejects.toThrow(
        /airplay_setup_rejected_401/,
      );
      await unpaired.close();

      // Paired client completes M1-M4 verifying server Ed25519 key and streams encrypted RTP
      const paired = new AirPlayRtspSenderClient(bound.host, bound.port);
      const started = await paired.connectAndStartRecord({
        encryptedSession: true,
        clientId: 'haus-controller-test',
        expectedServerPublicKeyHex: server.publicKeyHex,
      });
      expect(started.encrypted).toBe(true);
      expect(verifiedPeer).toBe('haus-controller-test');

      // Verify FairPlay DRM endpoint returns honest 501 Not Implemented (distinct from ordinary encrypted session)
      const fpRes = await paired.sendControlRequest(
        'POST',
        '/fp-setup',
        {},
        Buffer.from([1, 2, 3]),
      );
      expect(fpRes.status).toBe(501);
      expect(fpRes.headers['x-haus-fairplay-drm']).toBe('unsupported');

      const sine = makeStereoSine(4800, 660, 44100);
      paired.sendAudioFrame(sine);
      await new Promise((r) => setTimeout(r, 150));

      expect(received.length).toBeGreaterThan(2000);
      expect(measureRms(received)).toBeGreaterThan(0.25);

      // Tampering with encrypted RTP packet must fail AEAD verification
      const key = Buffer.alloc(32, 0x42);
      const sealed = encodeAirPlayRtpL16Packet({
        sequence: 1,
        rtpTimestamp: 352,
        ssrc: 0x12345678,
        pcmFloat32Stereo: makeStereoSine(352, 440, 44100),
        audioSessionKey: key,
      });
      const tampered = Buffer.from(sealed);
      tampered[20] ^= 0xff;
      expect(() => openEncryptedAirPlayRtpPacket(tampered, key)).toThrow();
      expect(() => openEncryptedAirPlayRtpPacket(sealed, Buffer.alloc(32, 0x99))).toThrow();

      await paired.close();
    } finally {
      await server.stop();
    }
  });

  it('produces legitimate Apple Home HAP speaker/receiver descriptors (never fake switch/light)', () => {
    const spk = buildAppleHomeAirPlayAccessoryDescriptor({
      hubId: 'hub-narnia',
      friendlyName: 'Narnia Hi-Fi',
      deviceMacId: 'AA:BB:CC:DD:EE:02',
      category: 'speaker',
      ed25519PublicKeyHex: '00'.repeat(32),
    });
    expect(spk.hapCategoryId).toBe(26);
    expect(spk.advertisedTxt.ci).toBe('26');
    expect(spk.supportedCapabilities.protectedFairPlayDrm).toBe(false);

    const avr = buildAppleHomeAirPlayAccessoryDescriptor({
      hubId: 'hub-narnia-avr',
      friendlyName: 'Narnia AVR',
      deviceMacId: 'AA:BB:CC:DD:EE:03',
      category: 'receiver',
      ed25519PublicKeyHex: '00'.repeat(32),
    });
    expect(avr.hapCategoryId).toBe(34);
  });

  it('rejects Cast LOAD when HTTP media stream returns empty audio and plays when real audio streams', async () => {
    const decoded: number[] = [];
    const identity = createOpenScreenDeveloperReceiverIdentity('cast-test-dev');
    const receiver = new CastV2DevReceiverServer({
      friendlyName: 'Haus Cast Dev',
      identity,
      onDecodedAudioFrame: (pcm) => {
        for (let i = 0; i < pcm.length; i++) decoded.push(pcm[i]!);
      },
    });
    const bound = await receiver.start(0, '127.0.0.1');

    // Empty HTTP endpoint (Adversarial Mutation #8)
    const emptySrv = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end();
    });
    await new Promise<void>((resolve) => emptySrv.listen(0, '127.0.0.1', () => resolve()));
    const emptyAddr = emptySrv.address() as { port: number };

    const liveWav = new DlnaLiveStreamServer(48000, 2);
    await liveWav.start(0, '127.0.0.1');
    const wavUrl = liveWav.streamUrl('cast-clip');

    const sender = new CastV2SenderClient({
      host: '127.0.0.1',
      port: bound.port,
      trustPolicy: { allowPrivateLan: true, allowLoopback: true },
    });

    try {
      await sender.connect();
      const launched = await sender.launchAndWait();
      expect(launched.transportId).toBeTruthy();

      // Empty stream must reject LOAD with LOAD_FAILED / media_url_decoded_empty_audio (not succeed silently)
      await expect(
        sender.loadMedia({
          transportId: launched.transportId,
          contentId: `http://127.0.0.1:${emptyAddr.port}/empty.wav`,
          contentType: 'audio/wav',
        }),
      ).rejects.toThrow(/media_url_decoded_empty_audio|LOAD_FAILED/);

      // Real audio stream must fetch, decode, and report MEDIA_STATUS PLAYING
      liveWav.pushFloat32Interleaved('cast-clip', makeStereoSine(4800, 520, 48000));
      liveWav.endStream('cast-clip');
      const goodLoad = await sender.loadMedia({
        transportId: launched.transportId,
        contentId: wavUrl,
        contentType: 'audio/wav',
      });
      expect(goodLoad.type).toBe('MEDIA_STATUS');
      await new Promise((r) => setTimeout(r, 150));
      expect(decoded.length).toBeGreaterThan(2000);
      expect(measureRms(decoded)).toBeGreaterThan(0.25);

      sender.stopMedia(launched.transportId);
      sender.close();
    } finally {
      await liveWav.stop();
      await new Promise<void>((resolve) => emptySrv.close(() => resolve()));
      await receiver.stop();
    }
  });

  it('verifies DLNA, FCast real playback and independent third-party ffprobe wire conformance', async () => {
    const dlnaDecoded: number[] = [];
    const fcastDecoded: number[] = [];

    const dlnaSrv = new DlnaMediaRendererServer({
      udn: 'haus-dlna-stage-c',
      friendlyName: 'Haus DLNA Stage C',
      onDecodedAudioFrame: (pcm) => {
        for (let i = 0; i < pcm.length; i++) dlnaDecoded.push(pcm[i]!);
      },
    });
    const fcastSrv = new FCastReceiverServer({
      onDecodedAudioFrame: (pcm) => {
        for (let i = 0; i < pcm.length; i++) fcastDecoded.push(pcm[i]!);
      },
    });
    const liveWav = new DlnaLiveStreamServer(48000, 2);

    const [dlnaBound, fcastBound] = await Promise.all([
      dlnaSrv.start(),
      fcastSrv.start(),
      liveWav.start(0, '127.0.0.1'),
    ]);

    try {
      const tone = makeStereoSine(9600, 440, 48000);
      liveWav.pushFloat32Interleaved('dlna', tone);
      liveWav.endStream('dlna');
      liveWav.pushFloat32Interleaved('fcast', tone);
      liveWav.endStream('fcast');
      liveWav.pushFloat32Interleaved('ffprobe', tone);
      liveWav.endStream('ffprobe');

      // Independent non-Haus software (ffprobe) parses Haus live WAV stream format
      const { stdout } = await execFileAsync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_name,sample_rate,channels',
        '-of',
        'json',
        liveWav.streamUrl('ffprobe'),
      ]);
      const parsed = JSON.parse(stdout) as {
        streams?: Array<{ codec_name?: string; sample_rate?: string; channels?: number }>;
      };
      expect(parsed.streams?.[0]?.codec_name).toBe('pcm_s16le');
      expect(parsed.streams?.[0]?.sample_rate).toBe('48000');
      expect(parsed.streams?.[0]?.channels).toBe(2);

      // DLNA real fetch & decode
      const cp = new DlnaControllerClient(
        `http://127.0.0.1:${dlnaBound.port}/upnp/control/AVTransport`,
        `http://127.0.0.1:${dlnaBound.port}/upnp/control/RenderingControl`,
        { allowLoopback: true, allowPrivateLan: true },
      );
      await cp.setAvTransportUri({
        title: 'Stage C Tone',
        mimeType: 'audio/wav',
        streamUrl: liveWav.streamUrl('dlna'),
      });
      await cp.play();

      // FCast real fetch & decode
      const fcastClient = new FCastSenderClient({
        host: '127.0.0.1',
        port: fcastBound.port,
        trustPolicy: { allowLoopback: true, allowPrivateLan: true },
      });
      await fcastClient.connect();
      fcastClient.play({ container: 'audio/wav', url: liveWav.streamUrl('fcast') });

      await new Promise((r) => setTimeout(r, 200));
      expect(dlnaDecoded.length).toBeGreaterThan(4000);
      expect(measureRms(dlnaDecoded)).toBeGreaterThan(0.25);
      expect(fcastDecoded.length).toBeGreaterThan(4000);
      expect(measureRms(fcastDecoded)).toBeGreaterThan(0.25);

      await cp.stop();
      fcastClient.stop();
      fcastClient.close();
    } finally {
      await Promise.all([dlnaSrv.stop(), fcastSrv.stop(), liveWav.stop()]);
    }
  });

  it('blocks unsafe public/metadata/wildcard receiver bind hosts and honors disabled access policy', async () => {
    const baseCfg: HubMediaReceiverConfig = {
      hubId: 'hub-sec',
      enabled: true,
      friendlyName: 'Haus Secure Receiver',
      hausIcon: 'speaker',
      airplayCategory: 'speaker',
      physicalOutputDeviceId: 'null',
      defaultVolumePct: 50,
      maxVolumePct: 90,
      accessPolicy: 'home-members',
      enabledProtocols: ['airplay2', 'dlna', 'fcast'],
      arbitrationPolicy: 'prioritize-intercom',
      intercomInterruptionBehavior: 'duck',
      duckingAttenuationDb: -18,
      appleHomeEnabled: true,
    };

    const publicCoord = new HubReceiverCoordinator(baseCfg, {
      bindHost: '8.8.8.8',
      sharedSecret: 'secret-123',
    });
    await expect(publicCoord.start()).rejects.toThrow(/receiver_unsafe_bind_host:public/);

    const metadataCoord = new HubReceiverCoordinator(baseCfg, {
      bindHost: '169.254.169.254',
      sharedSecret: 'secret-123',
    });
    await expect(metadataCoord.start()).rejects.toThrow(/receiver_unsafe_bind_host:cloud-metadata/);

    const wildcardCoord = new HubReceiverCoordinator(baseCfg, {
      bindHost: '0.0.0.0',
      sharedSecret: 'secret-123',
    });
    await expect(wildcardCoord.start()).rejects.toThrow(/receiver_wildcard_bind_disallowed/);

    const disabledCoord = new HubReceiverCoordinator(
      { ...baseCfg, accessPolicy: 'disabled' },
      { bindHost: '127.0.0.1', sharedSecret: 'secret-123' },
    );
    const disabledStatus = await disabledCoord.start();
    expect(disabledStatus.running).toBe(false);
    expect(disabledStatus.bindings.airplayPort).toBeUndefined();

    const okCoord = new HubReceiverCoordinator(baseCfg, {
      bindHost: '127.0.0.1',
      sharedSecret: 'secret-123',
      ptpDaemonAvailable: true,
    });
    const okStatus = await okCoord.start();
    try {
      expect(okStatus.running).toBe(true);
      expect(okStatus.appleHomeReady).toBe(true);
      expect(okStatus.appleHomeDescriptor?.hapCategoryId).toBe(26);
    } finally {
      await okCoord.stop();
    }
  });
});
