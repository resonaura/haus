/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import type {
  EndpointCalibrationRecord,
  PhysicalMediaDevice,
} from '@haus/core/media';
import { HubBluetoothService } from '../../src/media/bluetooth.service.js';
import { CalibrationSessionCoordinator } from '../../src/media/calibration/session.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { startMediaRouteExecution } from '../../src/media/route-executor.js';
import { makeObservation } from './test-harness.js';

function makeDevice(id: string, name: string, protocol: 'physical' | 'cast'): PhysicalMediaDevice {
  const now = Date.now();
  return {
    id,
    name,
    homeId: 'home-default',
    scope: 'home-existing',
    category: 'speaker',
    entityIds: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsSpeaker: true,
    supportsMicrophone: false,
    supportsVideo: false,
    preferredProtocol: protocol,
    endpoints: [
      {
        endpointId: `${id}:ep`,
        physicalDeviceId: id,
        protocol,
        displayName: name,
        scope: 'home-existing',
        addresses: ['127.0.0.1'],
        port: protocol === 'physical' ? 0 : 7000,
        discoveringHubIds: ['hub-narnia'],
        clientObserverIds: [],
        networkIds: ['lan-1'],
        reachable: true,
        lastSeenAt: now,
        expiresAt: now + 60_000,
        trustClassification: 'production',
        maxChannels: 2,
      },
    ],
  };
}

describe('Production Hub adaptive sync, Bluetooth profile invalidation, and cross-device calibration', () => {
  it('fixes the calibration sign bug so faster speakers wait for slower calibrated speakers', async () => {
    const fast = makeDevice('dev-fast', 'Narnia DAC', 'physical');
    const slow = makeDevice('dev-slow', 'Narnia Cast', 'cast');
    const calibrations: Record<string, EndpointCalibrationRecord> = {
      'cal-fast': {
        id: 'cal-fast', physicalDeviceId: 'dev-fast', endpointId: 'dev-fast:ep', protocol: 'physical',
        executionNodeId: 'hub-narnia', measuredLatencyMs: 15, manualOffsetMs: 0, gainTrimDb: 0,
        acousticDelayMs: 0, calibratedVia: 'microphone-assisted', calibratedAt: 1000, routeFingerprint: 'f',
      },
      'cal-slow': {
        id: 'cal-slow', physicalDeviceId: 'dev-slow', endpointId: 'dev-slow:ep', protocol: 'cast',
        executionNodeId: 'hub-narnia', measuredLatencyMs: 215, manualOffsetMs: 0, gainTrimDb: 0,
        acousticDelayMs: 0, calibratedVia: 'microphone-assisted', calibratedAt: 1000, routeFingerprint: 's',
      },
    };

    const handle = startMediaRouteExecution({
      routeId: 'route-cal-sign-fix',
      coordinatorHubId: 'hub-narnia',
      sourceLabel: 'Test Stream',
      targets: [fast, slow],
      calibrations,
    });

    try {
      const fastDsp = handle.graph.nodes.find((n) => n.id === 'dsp:dev-fast')?.dsp;
      const slowDsp = handle.graph.nodes.find((n) => n.id === 'dsp:dev-slow')?.dsp;
      expect(fastDsp?.delayMs).toBeCloseTo(200, 1);
      expect(slowDsp?.delayMs).toBeCloseTo(0, 1);

      // Playback modes: bit-perfect MUST honestly explain why multi-speaker group is not bit-perfect
      const bp = handle.setPlaybackMode('bit-perfect');
      expect(bp.bitPerfect?.eligible).toBe(false);
      expect(bp.warnings.some((w) => w.includes('Bit-perfect unavailable'))).toBe(true);

      // Low-latency mode MUST warn when slow speaker forces unavoidable latency > 60 ms
      const ll = handle.setPlaybackMode('low-latency');
      expect(ll.warnings.some((w) => w.includes('exceeds 60 ms'))).toBe(true);

      // Cinema mode supports manual lip-sync offset
      const cinema = handle.setPlaybackMode('cinema');
      expect(cinema.playbackMode).toBe('cinema');
      const offsetSnap = handle.setEndpointManualOffset('dev-fast', 25);
      expect(offsetSnap.endpoints.find((e) => e.physicalDeviceId === 'dev-fast')?.manualOffsetMs).toBe(25);
    } finally {
      await handle.stop();
    }
  });

  it('invalidates Bluetooth calibration profiles on A2DP->HFP switch and routes Hub BT receiver audio into media service', async () => {
    const mediaService = new HubMediaService();
    const btService = new HubBluetoothService(undefined, mediaService);

    btService.registerExtendedCalibrationProfile({
      id: 'calprof:bt-1',
      contextKey: 'bt:hub-standalone-01:aabbccddeeff|ep|bluetooth|hub-standalone-01|pipewire|a2dp|aac|48000|2.0|default',
      physicalDeviceId: 'bt:hub-standalone-01:aabbccddeeff',
      endpointId: 'ep',
      protocol: 'bluetooth',
      hubId: 'hub-standalone-01',
      audioBackend: 'pipewire',
      bluetoothProfile: 'a2dp',
      codec: 'aac',
      sampleRate: 48_000,
      channelLayout: '2.0',
      listeningPositionId: 'default',
      measuredTotalLatencyMs: 182,
      relativeOffsetMs: 170,
      manualOffsetMs: 0,
      includesAcousticDistance: true,
      confidence: 0.9,
      snrDb: 25,
      trialCount: 3,
      residualJitterMs: 0.7,
      method: 'acoustic-mobile-browser',
      calibratedAt: 1000,
    });

    btService.upsertDeviceWithTransitionCheck({
      id: 'bt:hub-standalone-01:aabbccddeeff', address: 'AA:BB:CC:DD:EE:FF', name: 'Headphones',
      hubId: 'hub-standalone-01', adapterId: 'hci0', paired: true, trusted: true, connected: true,
      blocked: false, activeProfile: 'a2dp', supportedRoles: ['a2dp-sink', 'hfp'], negotiatedCodec: 'aac',
      sampleRate: 48_000, channels: 2, reportedDelayMs: 180, state: 'connected', lastSeenAt: 1000,
    });

    // Switch to HFP voice call profile -> calibration profile MUST be invalidated!
    const trans = btService.upsertDeviceWithTransitionCheck({
      id: 'bt:hub-standalone-01:aabbccddeeff', address: 'AA:BB:CC:DD:EE:FF', name: 'Headphones',
      hubId: 'hub-standalone-01', adapterId: 'hci0', paired: true, trusted: true, connected: true,
      blocked: false, activeProfile: 'hfp', supportedRoles: ['a2dp-sink', 'hfp'], negotiatedCodec: 'msbc',
      sampleRate: 16_000, channels: 1, reportedDelayMs: 35, state: 'connected', lastSeenAt: 2000,
    });
    expect(trans.invalidatedProfiles).toContain('calprof:bt-1');
    expect(btService.listExtendedCalibrationProfiles()[0]?.invalidatedReason).toContain('bt_profile_changed:a2dp->hfp');

    // Register a synthetic speaker in mediaService and route incoming Bluetooth receiver audio into it
    mediaService.ingestDiscoveryObservation(
      makeObservation('narnia-syn', 'physical', '127.0.0.1', 0, 'Narnia Synthetic', {
        homeId: 'home-default',
      }),
    );
    const devs = mediaService.listReconciledDevices();
    expect(devs.length).toBeGreaterThan(0);

    await btService.configureReceiver({ enabled: true, acceptOnlyTrusted: true });
    btService.receiver.trustSourceDevice('11:22:33:44:55:66', true);
    const conn = await btService.receiver.handleIncomingSourceConnected({
      sourceAddress: '11:22:33:44:55:66',
      sourceName: 'Test Phone',
      targetDeviceIds: [devs[0]!.id],
    });
    expect(conn.accepted).toBe(true);
    expect(conn.routeId).toBeTruthy();

    const pushed = await btService.receiver.ingestIncomingAudioFrame(new Float32Array(960), 48_000, 2, 0);
    expect(pushed).toBe(true);
    await btService.receiver.disconnectSource();
    await mediaService.onModuleDestroy();
  });

  it('isolates scoped calibration tokens per session, zeroes transient audio buffers, and applies calibrated delays', async () => {
    const applied = new Map<string, number>();
    const savedIds: string[] = [];
    const coord = new CalibrationSessionCoordinator({
      applyCompensation: async ({ compensationByEndpointId }) => {
        for (const [k, v] of compensationByEndpointId) applied.set(k, v);
      },
      saveCalibrationProfile: async (p) => { savedIds.push(p.id); },
    });

    try {
      const s1 = coord.createSession({
        routeId: 'route-1',
        captureMode: 'mobile-browser',
        publicOrigin: 'https://haus.example.local',
        trialsPerSpeaker: 2,
        targets: [
          {
            physicalDeviceId: 'spk-a', endpointId: 'spk-a:ep', label: 'Speaker A',
            protocol: 'physical', hubId: 'hub-1', audioBackend: 'coreaudio',
            bluetoothProfile: 'none', codec: 'pcm-f32le', sampleRate: 48_000, channelLayout: '2.0',
          },
          {
            physicalDeviceId: 'spk-b', endpointId: 'spk-b:ep', label: 'Speaker B',
            protocol: 'bluetooth', hubId: 'hub-1', audioBackend: 'pipewire',
            bluetoothProfile: 'a2dp', codec: 'aac', sampleRate: 48_000, channelLayout: '2.0',
          },
        ],
      });
      const s2 = coord.createSession({
        captureMode: 'mobile-browser',
        publicOrigin: 'https://haus.example.local',
        targets: [
          {
            physicalDeviceId: 'spk-c', endpointId: 'spk-c:ep', label: 'Speaker C',
            protocol: 'physical', hubId: 'hub-1', audioBackend: 'coreaudio',
            bluetoothProfile: 'none', codec: 'pcm-f32le', sampleRate: 48_000, channelLayout: '2.0',
          },
        ],
      });

      // Token isolation: s1 token MUST work for s1 and MUST FAIL for s2
      expect(coord.validateScopedToken(s1.snapshot.sessionId, s1.scopedToken)).toBe(true);
      expect(coord.validateScopedToken(s2.snapshot.sessionId, s1.scopedToken)).toBe(false);
      expect(s1.snapshot.browserUrl).toContain('#token=');
      expect(s1.snapshot.deepLinkUrl).toContain('haus://calibrate?');

      // Connect mic & test transient buffer zeroing (zero household audio retention!)
      coord.connectMicrophone(s1.snapshot.sessionId, {
        micLabel: 'iPhone Mic',
        capabilities: {
          sampleRate: 48_000, channelCount: 1, echoCancellation: false,
          noiseSuppression: false, autoGainControl: false, processingControlled: true,
          captureMechanism: 'audio-worklet',
        },
      });
      const transientAudio = new Float32Array(4800).fill(0.01);
      coord.analyzeTransientCaptureBuffer(s1.snapshot.sessionId, {
        endpointId: 'spk-a:ep',
        capturedSamples: transientAudio,
        sampleRate: 48_000,
        ambientOnly: true,
      });
      // Every sample in transientAudio MUST be zeroed immediately after analysis!
      expect(transientAudio.every((v) => v === 0)).toBe(true);

      // Record trials and finalize
      for (let i = 0; i < 2; i++) {
        coord.recordClientTrialMeasurement(s1.snapshot.sessionId, {
          endpointId: 'spk-a:ep',
          measurement: { valid: true, delayMs: 22.0, delaySamples: 1056, snrDb: 28, confidence: 0.94, clipped: false, directPathSelected: true },
        });
        coord.recordClientTrialMeasurement(s1.snapshot.sessionId, {
          endpointId: 'spk-b:ep',
          measurement: { valid: true, delayMs: 202.0, delaySamples: 9696, snrDb: 26, confidence: 0.91, clipped: false, directPathSelected: true },
        });
      }

      const done = await coord.finalizeAndApply(s1.snapshot.sessionId, { verificationResidualMs: 0.6 });
      expect(done.stage).toBe('completed');
      expect(done.verificationPassed).toBe(true);
      expect(applied.get('spk-a:ep')).toBeCloseTo(180, 1);
      expect(applied.get('spk-b:ep')).toBeCloseTo(0, 1);
      expect(savedIds).toHaveLength(2);
    } finally {
      coord.dispose();
    }
  });
});
