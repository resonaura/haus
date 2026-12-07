/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  inferDefaultDeviceChannelCapability,
  resolveDeviceChannelCapability,
  type HubMediaReceiverConfig,
  type PhysicalMediaDevice,
} from '@haus/core/media';
import {
  defaultMediaRuntime,
  encodeAirPlayRtpL16Packet,
  parseAirPlayRtpL16Packet,
  startSafeMediaUrlPlayback,
} from '@haus/media';
import { HubMediaService } from '../../src/media/media.service.js';
import { HubReceiverOutputSink } from '../../src/media/receiver-output.js';
import { createMediaHttpHarness, goertzelMagnitude } from './test-harness.js';

function makeDevice(partial: Partial<PhysicalMediaDevice> & { id: string; name: string }): PhysicalMediaDevice {
  return {
    scope: 'home-existing',
    category: 'speaker',
    entityIds: [],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: false,
    ...partial,
  };
}

describe('Mono/Stereo Device Profiles, Synchronized Dual-DAC 4.0 Hub Receiver & Safe Test Tones', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('infers mono defaults for single HomePod / Google Nest, stereo for paired/BT, and honors user overrides', () => {
    const homepod = makeDevice({ id: 'ap-homepod-1', name: 'Bedroom HomePod mini', manufacturer: 'Apple', model: 'HomePod mini' });
    const homepodPair = makeDevice({ id: 'ap-homepod-pair', name: 'Living Room HomePod Stereo Pair', manufacturer: 'Apple', model: 'HomePod' });
    const nestMini = makeDevice({ id: 'g-nest-1', name: 'Kitchen Nest Mini', manufacturer: 'Google', model: 'Google Nest Mini' });
    const btSpeaker = makeDevice({ id: 'bt-jbl', name: 'Portable BT Speaker', preferredProtocol: 'bluetooth' });
    const usbDac = makeDevice({
      id: 'hub-dac-4ch',
      name: 'USB 4-Channel DAC',
      preferredProtocol: 'physical',
      endpoints: [
        {
          endpointId: 'ep-dac',
          physicalDeviceId: 'hub-dac-4ch',
          protocol: 'physical',
          displayName: 'USB 4ch',
          scope: 'home-existing',
          addresses: ['127.0.0.1'],
          port: 0,
          discoveringHubIds: ['hub-1'],
          clientObserverIds: [],
          networkIds: ['lan'],
          reachable: true,
          lastSeenAt: 0,
          expiresAt: 1e12,
          maxChannels: 4,
          trustClassification: 'production',
        },
      ],
    });

    expect(inferDefaultDeviceChannelCapability(homepod).inferredDefaultMode).toBe('mono');
    expect(inferDefaultDeviceChannelCapability(homepod).inferredDefaultChannels).toBe(1);
    expect(inferDefaultDeviceChannelCapability(homepodPair).inferredDefaultMode).toBe('stereo');
    expect(inferDefaultDeviceChannelCapability(nestMini).inferredDefaultMode).toBe('mono');
    expect(inferDefaultDeviceChannelCapability(btSpeaker).inferredDefaultMode).toBe('stereo');
    expect(inferDefaultDeviceChannelCapability(usbDac).inferredDefaultMode).toBe('multichannel');
    expect(inferDefaultDeviceChannelCapability(usbDac).inferredDefaultChannels).toBe(4);

    // Explicit user override flips a single Bluetooth speaker to Mono (1ch)
    const btMono = resolveDeviceChannelCapability(btSpeaker, {
      deviceId: btSpeaker.id,
      channelMode: 'mono',
      channelCount: 1,
      updatedAt: Date.now(),
    });
    expect(btMono.effectiveMode).toBe('mono');
    expect(btMono.effectiveChannels).toBe(1);
    expect(btMono.userConfigured).toBe(true);
  });

  it('assembles two USB soundcards into a synchronized 4.0 system with exact per-DAC delay compensation & channel isolation', async () => {
    const sampleRate = 48_000;
    const frontDelayMs = 18; // 864 samples
    const expectedDelayFrames = Math.round((frontDelayMs / 1000) * sampleRate);

    const config: HubMediaReceiverConfig = {
      hubId: 'hub-diy-40',
      enabled: true,
      friendlyName: 'Living Room 4.0 Hub',
      hausIcon: 'speaker',
      airplayCategory: 'receiver',
      physicalOutputDeviceId: 'usb-dac-front',
      outputLayout: '4.0',
      acceptedCodecs: ['pcm-f32le', 'alac', 'flac', 'opus', 'aac', 'ac3', 'eac3'],
      physicalOutputs: [
        {
          id: 'usb-dac-front',
          label: 'USB DAC #1 (Front L+R)',
          enabled: true,
          channelMode: 'stereo',
          assignedRoles: ['FL', 'FR'],
          delayOffsetMs: frontDelayMs,
          gainTrimDb: 0,
        },
        {
          id: 'usb-dac-rear',
          label: 'USB DAC #2 (Surround L+R)',
          enabled: true,
          channelMode: 'stereo',
          assignedRoles: ['SL', 'SR'],
          delayOffsetMs: 0,
          gainTrimDb: 0,
        },
      ],
      defaultVolumePct: 50,
      maxVolumePct: 95,
      accessPolicy: 'home-members',
      enabledProtocols: ['haus-native', 'airplay2', 'fcast', 'dlna'],
      arbitrationPolicy: 'prioritize-intercom',
      intercomInterruptionBehavior: 'duck',
      duckingAttenuationDb: 14,
      appleHomeEnabled: false,
    };

    const capturedBySlot = new Map<string, number[]>();
    const sink = new HubReceiverOutputSink(config, {
      onSlotPcmRendered: (slotId, pcm) => {
        const list = capturedBySlot.get(slotId) ?? [];
        for (let i = 0; i < pcm.length; i++) list.push(pcm[i]!);
        capturedBySlot.set(slotId, list);
      },
    });
    cleanups.push(() => sink.close());

    // Build a discrete 4.0 interleaved block (2400 frames = 50 ms) with unique impulse signatures
    // at frame 10: FL=+0.8, FR=+0.6, SL=-0.7, SR=-0.5
    const frames = 2400;
    const pcm40 = new Float32Array(frames * 4);
    const impulseFrame = 10;
    pcm40[impulseFrame * 4 + 0] = 0.8;  // FL
    pcm40[impulseFrame * 4 + 1] = 0.6;  // FR
    pcm40[impulseFrame * 4 + 2] = -0.7; // SL
    pcm40[impulseFrame * 4 + 3] = -0.5; // SR

    await sink.writeDecodedPcm('haus-native', pcm40, 4);

    const frontOut = capturedBySlot.get('usb-dac-front')!;
    const rearOut = capturedBySlot.get('usb-dac-rear')!;
    expect(frontOut.length).toBe(frames * 2);
    expect(rearOut.length).toBe(frames * 2);

    // Rear DAC (0 ms delay) sees SL=-0.7, SR=-0.5 immediately at frame 10 with ZERO front bleed!
    expect(rearOut[impulseFrame * 2 + 0]).toBeCloseTo(-0.7, 4);
    expect(rearOut[impulseFrame * 2 + 1]).toBeCloseTo(-0.5, 4);

    // Front DAC (18 ms = 864 frames delay) is silent at frame 10 and sees FL=+0.8, FR=+0.6 at frame 10 + 864!
    expect(frontOut[impulseFrame * 2 + 0]).toBeCloseTo(0, 5);
    expect(frontOut[(impulseFrame + expectedDelayFrames) * 2 + 0]).toBeCloseTo(0.8, 4);
    expect(frontOut[(impulseFrame + expectedDelayFrames) * 2 + 1]).toBeCloseTo(0.6, 4);

    // Now stream wireless 2.0 AirPlay 2 RTP audio into the exact same 4.0 dual-DAC receiver!
    const ap2Frames = 352;
    const ap2Stereo = new Float32Array(ap2Frames * 2);
    for (let i = 0; i < ap2Frames; i++) {
      ap2Stereo[i * 2] = 0.45;
      ap2Stereo[i * 2 + 1] = -0.35;
    }
    const rtpBuf = encodeAirPlayRtpL16Packet({
      sequence: 1,
      rtpTimestamp: 0,
      ssrc: 0x12345678,
      pcmFloat32Stereo: ap2Stereo,
    });
    const parsedRtp = parseAirPlayRtpL16Packet(rtpBuf);
    sink.handleAirPlayRtpFrame(parsedRtp);
    await sink.writeDecodedPcm('airplay2-flush', new Float32Array(2), 2);

    const tel = sink.telemetry();
    expect(tel.activeOutputCount).toBe(2);
    expect(tel.activeOutputIds).toEqual(['usb-dac-front', 'usb-dac-rear']);
    expect(tel.framesByProtocol['haus-native']).toBe(frames);
    expect(tel.framesByProtocol.airplay2).toBe(ap2Frames);
    expect(tel.framesByOutputId['usb-dac-front']).toBeGreaterThan(frames);
    expect(tel.framesByOutputId['usb-dac-rear']).toBeGreaterThan(frames);
  });

  it('persists device mono/stereo profiles & multi-output receiver configs on Hub and executes safe per-speaker test tones', async () => {
    const harness = await createMediaHttpHarness();
    cleanups.push(() => harness.close());

    const media = harness.app.get(HubMediaService);
    const now = Date.now();
    media.ingestDiscoveryObservation({
      observationId: 'obs-nest-living',
      observerKind: 'hub',
      observerId: 'hub-local',
      networkId: 'lan',
      protocol: 'cast',
      endpointStableId: 'nest-living:cast',
      displayName: 'Google Nest Audio',
      manufacturer: 'Google',
      model: 'Nest Audio',
      host: '127.0.0.1',
      addresses: ['127.0.0.1'],
      port: 8009,
      observedAt: now,
      ttlMs: 300_000,
      expiresAt: now + 300_000,
      reachable: true,
    });

    const nestDevice = media.listReconciledDevices().find((d) => d.name === 'Google Nest Audio')!;
    expect(nestDevice).toBeDefined();

    // Persist explicit Mono profile via Hub API
    const saved = (await harness.request('POST', '/api/media/device-profiles', {
      deviceId: nestDevice.id,
      channelMode: 'mono',
      channelCount: 1,
      delayOffsetMs: 12,
    })) as { deviceId: string; channelMode: string; channelCount: number };
    expect(saved.deviceId).toBe(nestDevice.id);
    expect(saved.channelMode).toBe('mono');
    expect(saved.channelCount).toBe(1);

    const listed = (await harness.request('GET', '/api/media/device-profiles')) as {
      profiles: Record<string, { channelMode: string }>;
    };
    expect(listed.profiles[nestDevice.id]?.channelMode).toBe('mono');

    // Update Hub receiver with 2 synchronized USB DACs -> verify both runtime outputSink & preferences persist!
    await harness.request('POST', '/api/media/receiver', {
      hubId: 'hub-local',
      enabled: true,
      friendlyName: 'Studio 4.0 Receiver',
      hausIcon: 'speaker',
      airplayCategory: 'receiver',
      physicalOutputDeviceId: 'dac-a',
      outputLayout: '4.0',
      acceptedCodecs: ['pcm-f32le', 'alac', 'flac', 'opus', 'aac', 'ac3', 'eac3'],
      physicalOutputs: [
        { id: 'dac-a', label: 'DAC A', enabled: true, channelMode: 'stereo', assignedRoles: ['FL', 'FR'], delayOffsetMs: 15, gainTrimDb: 0 },
        { id: 'dac-b', label: 'DAC B', enabled: true, channelMode: 'stereo', assignedRoles: ['SL', 'SR'], delayOffsetMs: 0, gainTrimDb: -1.5 },
      ],
      defaultVolumePct: 45,
      maxVolumePct: 90,
      accessPolicy: 'home-members',
      enabledProtocols: ['haus-native', 'airplay2', 'fcast', 'dlna'],
      arbitrationPolicy: 'prioritize-intercom',
      intercomInterruptionBehavior: 'duck',
      duckingAttenuationDb: 14,
      appleHomeEnabled: false,
    });

    const sink = media.getReceiverOutputSink();
    expect(sink?.telemetry().activeOutputIds).toEqual(['dac-a', 'dac-b']);

    // Play bounded safe test tone directly on a Hub physical output & on the mono smart speaker
    const renderedOutputs: string[] = [];
    sink?.configureTestSink({
      onSlotPcmRendered: (slotId) => renderedOutputs.push(slotId),
    });
    const physTone = (await harness.request('POST', '/api/media/test-tone', {
      targetDeviceId: 'physical:dac-a',
      role: 'FL',
      levelDbfs: -10, // Clamped to <= -18 dBFS safety ceiling
    })) as { executed: boolean; peakDbfs: number; deliveredVia: string };
    expect(physTone.executed).toBe(true);
    expect(physTone.peakDbfs).toBeLessThanOrEqual(-18);
    expect(physTone.deliveredVia).toBe('hub-physical-output');
    expect(renderedOutputs).toContain('dac-a');

    // Desktop-projected Hub receiver & hub-output:<hubId>:<idx> must never 400 test_tone_target_not_found
    const hubSelfTone = (await harness.request('POST', '/api/media/test-tone', {
      targetDeviceId: 'discovered:haus-native:haus-hub:hub-primary',
      role: 'MONO',
      levelDbfs: -24,
    })) as { executed: boolean; deliveredVia: string };
    expect(hubSelfTone.executed).toBe(true);
    expect(hubSelfTone.deliveredVia).toBe('hub-physical-output');

    const slotTone = (await harness.request('POST', '/api/media/test-tone', {
      targetDeviceId: 'hub-output:hub-primary:1',
      role: 'SR',
      levelDbfs: -24,
    })) as { executed: boolean; deliveredVia: string };
    expect(slotTone.executed).toBe(true);
    expect(slotTone.deliveredVia).toBe('hub-physical-output');
    expect(renderedOutputs).toContain('dac-b');

    // Register a standalone disconnected speaker (NOT selected, NOT in any route)
    media.ingestDiscoveryObservation({
      observationId: 'obs-standalone-spk',
      observerKind: 'hub',
      observerId: 'hub-local',
      networkId: 'lan',
      protocol: 'physical',
      endpointStableId: 'standalone-spk:phys',
      displayName: 'Standalone Desk Monitor',
      host: '127.0.0.1',
      addresses: ['127.0.0.1'],
      port: 0,
      observedAt: now,
      ttlMs: 300_000,
      expiresAt: now + 300_000,
      reachable: true,
    });
    const standaloneSpeaker = media
      .listReconciledDevices()
      .find((d) => d.name === 'Standalone Desk Monitor')!;
    expect(standaloneSpeaker).toBeDefined();

    // Unselected standalone speaker: opens transient connection, plays soft chime, and cleanly closes it!
    expect(media.getActiveSenderSessionCount()).toBe(0);
    const spkTone = (await harness.request('POST', '/api/media/test-tone', {
      targetDeviceId: standaloneSpeaker.id,
      role: 'FL',
      levelDbfs: -24,
    })) as {
      executed: boolean;
      peakDbfs: number;
      sampleCount: number;
      deliveredVia: string;
      transientConnectionOpened: boolean;
      transientConnectionClosed: boolean;
    };
    expect(spkTone.executed).toBe(true);
    expect(spkTone.deliveredVia).toBe('sender-pool');
    expect(spkTone.peakDbfs).toBe(-24);
    expect(spkTone.sampleCount).toBeGreaterThan(20_000);
    expect(spkTone.transientConnectionOpened).toBe(true);
    expect(spkTone.transientConnectionClosed).toBe(true);
    expect(media.getActiveSenderSessionCount()).toBe(0);

    // Pure HA media_player fallback returns a valid read-only WAV chime URL served by Hub
    const haFallback = (await harness.request('POST', '/api/media/test-tone', {
      targetDeviceId: 'ha-entity:media_player.bedroom_sonos',
      entityId: 'media_player.bedroom_sonos',
      role: 'MONO',
      levelDbfs: -24,
    })) as { deliveredVia: string; haEntityId?: string; chimeUrl?: string };
    expect(haFallback.deliveredVia).toBe('ha-media-player-fallback');
    expect(haFallback.haEntityId).toBe('media_player.bedroom_sonos');
    expect(haFallback.chimeUrl).toContain('/api/media/calibration/test-tone.wav');

    const wavRes = await fetch(
      `${harness.baseUrl}/api/media/calibration/test-tone.wav?role=FL&level=-24`,
    );
    expect(wavRes.status).toBe(200);
    expect(wavRes.headers.get('content-type')).toContain('audio/wav');
    const wavBuf = Buffer.from(await wavRes.arrayBuffer());
    expect(wavBuf.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wavBuf.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wavBuf.byteLength).toBeGreaterThan(40_000);
  });

  it('decodes real 5.1 AC-3 surround audio via @haus/media FFmpeg into 3 synchronized Hub physical DACs with clean channel separation', async () => {
    // Generate a 0.45s 5.1 AC-3 bitstream via @haus/media's MediaRuntime (FL=440Hz, FR=660Hz, FC=880Hz, LFE=60Hz, SL=1100Hz, SR=1320Hz)
    const ac3Bytes = await new Promise<Buffer>((resolve, reject) => {
      const proc = defaultMediaRuntime.spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.45',
          '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=0.45',
          '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.45',
          '-f', 'lavfi', '-i', 'sine=frequency=60:sample_rate=48000:duration=0.45',
          '-f', 'lavfi', '-i', 'sine=frequency=1100:sample_rate=48000:duration=0.45',
          '-f', 'lavfi', '-i', 'sine=frequency=1320:sample_rate=48000:duration=0.45',
          '-filter_complex', '[0:a][1:a][2:a][3:a][4:a][5:a]amerge=inputs=6[a]',
          '-map', '[a]',
          '-c:a', 'ac3',
          '-b:a', '448k',
          '-f', 'ac3',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const chunks: Buffer[] = [];
      proc.stdout?.on('data', (c: Buffer) => chunks.push(c));
      proc.once('error', reject);
      proc.once('exit', (code) =>
        code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg_ac3_exit_${code}`)),
      );
    });
    expect(ac3Bytes.byteLength).toBeGreaterThan(2000);

    const sink = new HubReceiverOutputSink({
      hubId: 'hub-51-ac3',
      enabled: true,
      friendlyName: 'Cinema 5.1 Multi-DAC Hub',
      hausIcon: 'speaker',
      airplayCategory: 'receiver',
      physicalOutputDeviceId: 'dac-front',
      outputLayout: '5.1',
      acceptedCodecs: ['pcm-f32le', 'alac', 'flac', 'opus', 'aac', 'ac3', 'eac3'],
      physicalOutputs: [
        { id: 'dac-front', label: 'Front DAC', enabled: true, channelMode: 'stereo', assignedRoles: ['FL', 'FR'], delayOffsetMs: 0, gainTrimDb: 0 },
        { id: 'dac-center-sub', label: 'Center+Sub DAC', enabled: true, channelMode: 'stereo', assignedRoles: ['FC', 'LFE'], delayOffsetMs: 0, gainTrimDb: 0 },
        { id: 'dac-rear', label: 'Rear DAC', enabled: true, channelMode: 'stereo', assignedRoles: ['SL', 'SR'], delayOffsetMs: 0, gainTrimDb: 0 },
      ],
      defaultVolumePct: 50,
      maxVolumePct: 95,
      accessPolicy: 'home-members',
      enabledProtocols: ['haus-native', 'fcast', 'dlna', 'airplay2'],
      arbitrationPolicy: 'prioritize-intercom',
      intercomInterruptionBehavior: 'duck',
      duckingAttenuationDb: 14,
      appleHomeEnabled: false,
    });
    cleanups.push(() => sink.close());

    const captured = new Map<string, number[]>();
    sink.configureTestSink({
      onSlotPcmRendered: (slotId, pcm) => {
        const list = captured.get(slotId) ?? [];
        for (let i = 0; i < pcm.length; i++) list.push(pcm[i]!);
        captured.set(slotId, list);
      },
    });

    const handle = startSafeMediaUrlPlayback({
      url: 'http://127.0.0.1/cinema-51.ac3',
      sampleRate: 48_000,
      channels: 6,
      policy: { allowLoopback: true, allowPrivateLan: true },
      fetchImpl: async () =>
        new Response(new Uint8Array(ac3Bytes), {
          status: 200,
          headers: { 'content-type': 'audio/ac3' },
        }),
      onPcmFrame: (pcm, _frames, _sr, ch) => {
        void sink.writeDecodedPcm('fcast', pcm, ch);
      },
    });
    const decoded = await handle.done;
    // Wait a tick for writeDecodedPcm microtasks to flush
    await new Promise((r) => setTimeout(r, 30));
    expect(decoded.totalFrames).toBeGreaterThan(15_000);

    const frontPcm = Float32Array.from(captured.get('dac-front') ?? []);
    const centerSubPcm = Float32Array.from(captured.get('dac-center-sub') ?? []);
    const rearPcm = Float32Array.from(captured.get('dac-rear') ?? []);
    expect(frontPcm.length).toBeGreaterThan(20_000);
    expect(centerSubPcm.length).toBeGreaterThan(20_000);
    expect(rearPcm.length).toBeGreaterThan(20_000);

    // FFmpeg lavfi sine defaults to 0.125 amplitude (~0.0625 Goertzel magnitude).
    // Verify discrete 5.1 channel isolation across all 3 physical DACs:
    // Front DAC (FL=440Hz, FR=660Hz), Center+Sub DAC (FC=880Hz), Rear DAC (SL=1100Hz, SR=1320Hz).
    const frontL440 = goertzelMagnitude(frontPcm, 2, 0, 440, 48_000);
    const frontL1100 = goertzelMagnitude(frontPcm, 2, 0, 1100, 48_000);
    const frontR660 = goertzelMagnitude(frontPcm, 2, 1, 660, 48_000);
    const centerL880 = goertzelMagnitude(centerSubPcm, 2, 0, 880, 48_000);
    const centerL440 = goertzelMagnitude(centerSubPcm, 2, 0, 440, 48_000);
    const rearL1100 = goertzelMagnitude(rearPcm, 2, 0, 1100, 48_000);
    const rearL440 = goertzelMagnitude(rearPcm, 2, 0, 440, 48_000);
    const rearR1320 = goertzelMagnitude(rearPcm, 2, 1, 1320, 48_000);

    expect(frontL440).toBeGreaterThan(0.04);
    expect(frontR660).toBeGreaterThan(0.04);
    expect(centerL880).toBeGreaterThan(0.04);
    expect(rearL1100).toBeGreaterThan(0.04);
    expect(rearR1320).toBeGreaterThan(0.04);

    expect(frontL440).toBeGreaterThan(frontL1100 * 20);
    expect(centerL880).toBeGreaterThan(centerL440 * 20);
    expect(rearL1100).toBeGreaterThan(rearL440 * 20);
  });
});
