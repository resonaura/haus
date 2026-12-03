/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  aggregateCalibrationTrials,
  analyzeAmbientNoise,
  bluezTenthMsDelayToMs,
  buildBluetoothLatencyObservations,
  buildMacOsDriverTimingObservations,
  buildMobileDriverTimingObservations,
  buildWindowsDriverTimingObservations,
  computeRelativeAcousticCompensation,
  decodeBluezCodec,
  DistributedBluetoothOwnershipCoordinator,
  generateCalibrationLogChirp,
  generateCalibrationMls,
  HubBluetoothAudioReceiver,
  measureAcousticArrivalGccPhat,
  parseBluezManagedObjects,
  parsePipeWireDumpLatency,
  parsePulseAudioSinkLatency,
  UnifiedLatencyAggregator,
} from '../../src/index.js';

describe('Driver timing, distributed Bluetooth audio, and acoustic calibration GCC-PHAT DSP', () => {
  it('parses BlueZ delay units without inferring PipeWire transport inclusion from a node name', () => {
    expect(bluezTenthMsDelayToMs(1850)).toBe(185);
    expect(bluezTenthMsDelayToMs(null)).toBeNull();
    expect(bluezTenthMsDelayToMs(0)).toBeNull();
    expect(decodeBluezCodec('0000110b-0000-1000-8000-00805f9b34fb', 0x02)).toBe('aac');
    expect(decodeBluezCodec('0000110b-0000-1000-8000-00805f9b34fb', 0xff, 0x012d, 0x00aa)).toBe(
      'ldac',
    );
    expect(decodeBluezCodec('00002bc9-0000-1000-8000-00805f9b34fb', 0x06)).toBe('lc3');

    const bluezSample = JSON.stringify({
      data: [
        {
          '/org/bluez/hci0': {
            'org.bluez.Adapter1': {
              Address: { data: '00:11:22:33:44:55' },
              Alias: { data: 'Hub-BT-0' },
              Powered: { data: true },
              Discovering: { data: false },
              Discoverable: { data: false },
              DiscoverableTimeout: { data: 60 },
              UUIDs: {
                data: [
                  '0000110a-0000-1000-8000-00805f9b34fb',
                  '0000110b-0000-1000-8000-00805f9b34fb',
                ],
              },
            },
          },
          '/org/bluez/hci0/dev_AA_BB_CC_11_22_33': {
            'org.bluez.Device1': {
              Address: { data: 'AA:BB:CC:11:22:33' },
              Name: { data: 'Narnia Portable BT' },
              Adapter: { data: '/org/bluez/hci0' },
              Paired: { data: true },
              Trusted: { data: true },
              Connected: { data: true },
              Blocked: { data: false },
              UUIDs: {
                data: [
                  '0000110b-0000-1000-8000-00805f9b34fb',
                  '0000111e-0000-1000-8000-00805f9b34fb',
                ],
              },
            },
            'org.bluez.Battery1': { Percentage: { data: 82 } },
          },
          '/org/bluez/hci0/dev_AA_BB_CC_11_22_33/sep1/fd0': {
            'org.bluez.MediaTransport1': {
              Device: { data: '/org/bluez/hci0/dev_AA_BB_CC_11_22_33' },
              UUID: { data: '0000110b-0000-1000-8000-00805f9b34fb' },
              Codec: { data: 0x02 },
              State: { data: 'active' },
              Delay: { data: 1850 }, // 185.0 ms in 0.1 ms units
            },
          },
        },
      ],
    });

    const parsed = parseBluezManagedObjects(bluezSample, 'hub-pi', 10_000);
    expect(parsed.adapters).toHaveLength(1);
    expect(parsed.devices).toHaveLength(1);
    expect(parsed.devices[0]!.reportedDelayMs).toBe(185);
    expect(parsed.devices[0]!.negotiatedCodec).toBe('aac');
    expect(parsed.devices[0]!.batteryPct).toBe(82);

    // ProcessLatency reports node processing; a bluez5 name alone proves no overlap.
    const pwDump = JSON.stringify([
      {
        id: 77,
        info: {
          props: {
            'node.name': 'bluez_output.AA_BB_CC_11_22_33.1',
            'device.api': 'bluez5',
            'audio.rate': 48_000,
          },
          params: {
            ProcessLatency: [{ ns: 192_000_000 }],
          },
        },
      },
    ]);
    const pwProbe = parsePipeWireDumpLatency(
      pwDump,
      'bluez_output.AA_BB_CC_11_22_33.1',
      'ep-bt-1',
      10_000,
    );
    expect(pwProbe?.observations[0]?.valueMs).toBeCloseTo(192, 1);
    expect(pwProbe?.observations[0]?.alreadyIncludesBluetoothDelay).toBe(false);

    const agg = new UnifiedLatencyAggregator();
    agg.recordMany(pwProbe!.observations);
    agg.recordMany(buildBluetoothLatencyObservations(parsed.devices[0]!, 'ep-bt-1', 10_000));
    const combined = agg.aggregate('ep-bt-1', 10_000);
    expect(combined.effectiveLatencyMs).toBeCloseTo(192 + 185, 1);
    expect(combined.deduplicated.some((d) => d.component === 'bluetooth-transport')).toBe(false);
  });

  it('normalizes macOS CoreAudio, Windows WASAPI/WinMM, PulseAudio, and Android/iOS timing observations honestly', () => {
    const mac = buildMacOsDriverTimingObservations(
      {
        present: true,
        sampleRate: 48_000,
        transportType: 'virtual',
        deviceLatencyFrames: 64,
        streamLatencyFrames: 0,
        safetyOffsetFrames: 64,
        bufferFrames: 512,
        hasHardwareTiming: true,
      },
      'mac-hal',
      1000,
    );
    // Use mean buffer occupancy; configured capacity is not a measured queue depth.
    expect(mac.observations[0]?.valueMs).toBeCloseTo(8.0, 2);
    expect(mac.observations[0]?.uncertaintyMs).toBeCloseTo((512 / 48_000) * 500, 2);
    expect(mac.observations[0]?.provenance).toBe('inferred');

    const wasapi = buildWindowsDriverTimingObservations(
      {
        backend: 'wasapi',
        valid: true,
        sampleRate: 48_000,
        streamLatencyMs: 5.3,
        bufferQueueMs: 10.7,
        totalReportedLatencyMs: 16.0,
        hasDevicePosition: true,
      },
      'win-wasapi',
      1000,
    );
    expect(wasapi.observations[0]?.provenance).toBe('reported');

    const winmm = buildWindowsDriverTimingObservations(
      {
        backend: 'winmm',
        valid: true,
        sampleRate: 44_100,
        streamLatencyMs: 0,
        bufferQueueMs: 60,
        totalReportedLatencyMs: 60,
      },
      'win-xp',
      1000,
    );
    expect(winmm.observations[0]?.provenance).toBe('inferred');

    const pa = parsePulseAudioSinkLatency(
      'Sink #1\n\tName: alsa_output.pci\n\tSample Specification: s16le 2ch 48000Hz\n\tLatency: 24500 usec, configured 25000 usec\n',
      'alsa_output.pci',
      'pa-1',
      1000,
    );
    expect(pa?.observations[0]?.valueMs).toBeCloseTo(24.5, 1);

    const ios = buildMobileDriverTimingObservations(
      {
        platform: 'ios',
        sampleRate: 48_000,
        outputLatencyMs: 14.5,
        ioBufferDurationMs: 5.3,
        routePortType: 'Speaker',
        hasHardwareTimestamp: true,
      },
      'ios-1',
      1000,
    );
    expect(ios.observations[0]?.valueMs).toBeCloseTo(19.8, 1);
  });

  it('keeps missing and invalid OS latency unknown and does not infer Bluetooth overlap from a large number', () => {
    for (const probe of [
      { present: true, hasHardwareTiming: true, sampleRate: 48000 },
      { present: true, hasHardwareTiming: true, sampleRate: 48000, deviceLatencyFrames: 64 },
      {
        present: true,
        hasHardwareTiming: true,
        sampleRate: Number.NaN,
        totalReportedLatencyMs: 10,
      },
      {
        present: true,
        hasHardwareTiming: true,
        sampleRate: 48000,
        totalReportedLatencyMs: Number.NaN,
      },
    ]) {
      expect(buildMacOsDriverTimingObservations(probe, 'missing').observations[0]).toMatchObject({
        valueMs: null,
        provenance: 'unknown',
      });
    }
    expect(
      buildWindowsDriverTimingObservations(
        {
          backend: 'wasapi',
          valid: true,
          sampleRate: 48000,
          streamLatencyMs: 1,
          bufferQueueMs: 2,
          totalReportedLatencyMs: Number.NaN,
        },
        'invalid',
      ).observations[0],
    ).toMatchObject({ valueMs: null, provenance: 'unknown' });
    const pulse = parsePulseAudioSinkLatency(
      'Sink #1\n Name: bluez_output.fixture\n Latency: 192000 usec\n',
      'bluez_output.fixture',
      'bt',
    );
    expect(pulse?.observations[0]).toMatchObject({
      valueMs: 192,
      alreadyIncludesBluetoothDelay: false,
    });
  });

  it('enforces single-owner Bluetooth cluster leases, multi-adapter spillover, and Hub A2DP receiver feedback guard', async () => {
    const coord = new DistributedBluetoothOwnershipCoordinator(30_000);
    coord.registerAdapter({
      adapterId: 'hci0',
      hubId: 'hub-miku',
      address: '00:00:00:00:00:01',
      alias: 'Miku BT',
      powered: true,
      discovering: false,
      discoverable: false,
      discoverableTimeoutSec: 60,
      supportsA2dpSource: true,
      supportsA2dpSink: true,
      supportsLeAudio: false,
      activeStreamCount: 0,
      maxConcurrentStreams: 1,
    });
    coord.registerAdapter({
      adapterId: 'hci0',
      hubId: 'hub-pi',
      address: '00:00:00:00:00:02',
      alias: 'Pi BT',
      powered: true,
      discovering: false,
      discoverable: false,
      discoverableTimeoutSec: 60,
      supportsA2dpSource: true,
      supportsA2dpSink: true,
      supportsLeAudio: true,
      activeStreamCount: 0,
      maxConcurrentStreams: 2,
    });

    const c1 = coord.acquireOwnership({
      deviceAddress: 'aa:bb:cc:dd:ee:01',
      hubId: 'hub-miku',
      adapterId: 'hci0',
      reason: 'play',
      nowMs: 1000,
    });
    expect(c1.granted).toBe(true);

    // Hub-pi cannot silently steal hub-miku's active Bluetooth device
    const steal = coord.acquireOwnership({
      deviceAddress: 'aa:bb:cc:dd:ee:01',
      hubId: 'hub-pi',
      adapterId: 'hci0',
      reason: 'reconnect',
      nowMs: 2000,
    });
    expect(steal.granted).toBe(false);

    // Second BT device spills over automatically to hub-pi because hub-miku is at maxConcurrentStreams=1
    const picked = coord.selectAdapterForDevice('aa:bb:cc:dd:ee:02', 'hub-miku', 2000);
    expect(picked?.hubId).toBe('hub-pi');

    // Hub A2DP sink receiver: discoverable OFF by default, untrusted rejected, feedback target stripped
    const routedFrames: number[] = [];
    let routedTargets: readonly string[] = [];
    const receiver = new HubBluetoothAudioReceiver('hub-pi', 'hci0', {
      setDiscoverable: async () => true,
      startMediaRouteForBluetoothSource: async (inp) => {
        routedTargets = inp.targetDeviceIds;
        return { routeId: 'bt-rx-1' };
      },
      stopMediaRoute: async () => undefined,
      ingestPcm: async (_r, samples) => {
        routedFrames.push(samples.length);
      },
    });

    expect(receiver.state().discoverable).toBe(false);
    await receiver.configure({ enabled: true, acceptOnlyTrusted: true });

    const denied = await receiver.handleIncomingSourceConnected({
      sourceAddress: '11:22:33:44:55:66',
      sourceName: 'Unknown Phone',
      targetDeviceIds: ['speaker-narnia'],
    });
    expect(denied.accepted).toBe(false);
    expect(denied.reason).toBe('bluetooth_source_untrusted');

    // Explicit pairing window authorizes connecting phone and strips loopback target
    await receiver.enableDiscoverableWindow(60, 1000);
    const accepted = await receiver.handleIncomingSourceConnected({
      sourceAddress: '11:22:33:44:55:66',
      sourceName: 'Andrii Phone',
      targetDeviceIds: ['bt:hub-pi:112233445566', 'speaker-narnia-google'],
    });
    expect(accepted.accepted).toBe(true);
    expect(routedTargets).toEqual(['speaker-narnia-google']);
    await receiver.ingestIncomingAudioFrame(new Float32Array(960), 48_000, 2, 0);
    expect(routedFrames).toEqual([960]);
  });

  it('measures synthetic delayed chirps via FFT GCC-PHAT to sub-0.2ms accuracy despite noise and room reflections, rejecting clipping', () => {
    const sr = 48_000;
    const chirp = generateCalibrationLogChirp({ sampleRate: sr, durationMs: 180 });
    const mls = generateCalibrationMls(11);
    expect(mls.length).toBe(2047);

    const simulateRoomCapture = (delayMs: number, noiseAmp: number, reflectionDelayMs?: number) => {
      const len = sr * 1; // 1 second
      const buf = new Float32Array(len);
      // Deterministic pseudo-noise
      let s = 1337;
      for (let i = 0; i < len; i++) {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        buf[i] = ((s / 0xffffffff) * 2 - 1) * noiseAmp;
      }
      const dSamp = Math.round((delayMs / 1000) * sr);
      for (let i = 0; i < chirp.length && dSamp + i < len; i++) {
        buf[dSamp + i] = buf[dSamp + i]! + chirp[i]! * 0.7;
      }
      if (reflectionDelayMs !== undefined) {
        const rSamp = Math.round(((delayMs + reflectionDelayMs) / 1000) * sr);
        for (let i = 0; i < chirp.length && rSamp + i < len; i++) {
          // Strong early room reflection (0.85x amplitude, 12 ms after direct path)
          buf[rSamp + i] = buf[rSamp + i]! + chirp[i]! * 0.85;
        }
      }
      return buf;
    };

    const m1 = measureAcousticArrivalGccPhat({
      reference: chirp,
      captured: simulateRoomCapture(12.5, 0.004, 12.0),
      sampleRate: sr,
      micProcessingControlled: true,
    });
    expect(m1.valid).toBe(true);
    expect(m1.directPathSelected).toBe(true);
    expect(Math.abs(m1.delayMs - 12.5)).toBeLessThan(0.2);

    const m2 = measureAcousticArrivalGccPhat({
      reference: chirp,
      captured: simulateRoomCapture(187.25, 0.005),
      sampleRate: sr,
      micProcessingControlled: false, // browser mic DSP active -> confidence capped honestly
    });
    expect(m2.valid).toBe(true);
    expect(Math.abs(m2.delayMs - 187.25)).toBeLessThan(0.2);
    expect(m2.confidence).toBeLessThanOrEqual(0.72);

    // Clipping rejection
    const clippedBuf = new Float32Array(sr);
    clippedBuf.fill(1.0);
    const clipRes = measureAcousticArrivalGccPhat({
      reference: chirp,
      captured: clippedBuf,
      sampleRate: sr,
    });
    expect(clipRes.valid).toBe(false);
    expect(clipRes.clipped).toBe(true);
    expect(analyzeAmbientNoise(clippedBuf).acceptable).toBe(false);

    // Multi-trial MAD outlier rejection
    const agg = aggregateCalibrationTrials([
      m2,
      { ...m2, delayMs: 187.3 },
      { ...m2, delayMs: 187.2 },
      { ...m2, delayMs: 410.0 }, // outlier cough/door slam
    ]);
    expect(agg.valid).toBe(true);
    expect(agg.rejectedCount).toBe(1);
    expect(Math.abs(agg.medianDelayMs - 187.25)).toBeLessThan(0.2);

    // Relative multi-speaker compensation eliminates common mic latency without double-counting distance
    const comp = computeRelativeAcousticCompensation([
      {
        endpointId: 'fast',
        measuredArrivalMs: 62.5,
        distanceMeters: 3.43,
        includesAcousticDistance: true,
      },
      {
        endpointId: 'slow',
        measuredArrivalMs: 237.25,
        distanceMeters: 1.0,
        includesAcousticDistance: true,
      },
    ]);
    expect(comp.find((c) => c.endpointId === 'fast')?.compensationDelayMs).toBeCloseTo(174.75, 1);
    expect(comp.find((c) => c.endpointId === 'slow')?.compensationDelayMs).toBe(0);
    expect(comp.every((c) => c.distanceComponentMs === 0)).toBe(true);
  });
});
