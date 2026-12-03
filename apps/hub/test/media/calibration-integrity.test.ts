/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  generateCalibrationLogChirp,
  measureAcousticArrivalGccPhat,
} from '@haus/media';
import { classifyCalibrationOrigin, resolveCalibrationOrigin } from '../../src/media/calibration/origin.js';
import { CalibrationSessionCoordinator } from '../../src/media/calibration/session.js';

const TARGETS = [
  {
    physicalDeviceId: 'spk-dac', endpointId: 'spk-dac:ep', label: 'Narnia DAC',
    protocol: 'physical' as const, hubId: 'hub-narnia', audioBackend: 'coreaudio' as const,
    bluetoothProfile: 'none' as const, codec: 'pcm-f32le', sampleRate: 48_000, channelLayout: '2.0' as const,
  },
  {
    physicalDeviceId: 'spk-bt', endpointId: 'spk-bt:ep', label: 'Narnia Bluetooth',
    protocol: 'bluetooth' as const, hubId: 'hub-narnia', audioBackend: 'pipewire' as const,
    bluetoothProfile: 'a2dp' as const, codec: 'aac', sampleRate: 48_000, channelLayout: '2.0' as const,
  },
];

describe('Calibration integrity, QR HTTPS security, repeat-calibration guard & verification rollback', () => {
  it('Adversarial #17: classifies loopback/HTTP calibration URLs as unreachable from phones and resolves reachable LAN/HTTPS', () => {
    const loopback = classifyCalibrationOrigin('http://127.0.0.1:4100');
    expect(loopback.isLoopback).toBe(true);
    expect(loopback.qrReachableFromPhone).toBe(false);
    expect(loopback.secureContextRequired).toBe(true);
    expect(loopback.qrReachabilityReason).toContain('loopback');

    const lanHttp = classifyCalibrationOrigin('http://192.168.1.50:4100');
    expect(lanHttp.isLoopback).toBe(false);
    expect(lanHttp.qrReachableFromPhone).toBe(false);
    expect(lanHttp.secureContextRequired).toBe(true);
    expect(lanHttp.qrReachabilityReason).toContain('HTTPS');

    const httpsOrigin = resolveCalibrationOrigin(
      { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'haus.narnia.home' } },
      undefined,
    );
    expect(httpsOrigin.origin).toBe('https://haus.narnia.home');
    expect(httpsOrigin.qrReachableFromPhone).toBe(true);
    expect(httpsOrigin.secureContextRequired).toBe(false);
  });

  it('Adversarial #18: enforces one-time QR token claim and rejects session takeover replay', () => {
    const coord = new CalibrationSessionCoordinator();
    try {
      const created = coord.createSession({
        captureMode: 'mobile-browser',
        publicOrigin: 'https://haus.narnia.home',
        targets: TARGETS,
      });
      const sid = created.snapshot.sessionId;
      const qrToken = created.scopedToken;

      const claim1 = coord.claimParticipant(sid, qrToken, { clientKind: 'mobile-browser' });
      expect(claim1.participantToken).toBeTruthy();
      expect(claim1.participantToken).not.toBe(qrToken);
      expect(claim1.snapshot.claimed).toBe(true);

      // Replaying original QR token to claim again MUST throw calibration_session_already_claimed
      expect(() => coord.claimParticipant(sid, qrToken)).toThrow('calibration_session_already_claimed');
      // Original QR token is dead for API access; only bound participantToken succeeds
      expect(coord.validateScopedToken(sid, qrToken)).toBe(false);
      expect(coord.validateScopedToken(sid, claim1.participantToken)).toBe(true);
    } finally {
      coord.dispose();
    }
  });

  it('Adversarial #19 & Section 10.3: rejects network-http clock measurements and ambiguous multi-peak captures', () => {
    const coord = new CalibrationSessionCoordinator();
    try {
      const created = coord.createSession({
        captureMode: 'mobile-app',
        publicOrigin: 'https://haus.narnia.home',
        targets: TARGETS,
      });
      expect(() =>
        coord.recordClientTrialMeasurement(created.snapshot.sessionId, {
          endpointId: 'spk-dac:ep',
          measurement: {
            valid: true, delayMs: 42, delaySamples: 2016, snrDb: 25, confidence: 0.9,
            clipped: false, directPathSelected: true, clockDomain: 'network-http',
          },
        }),
      ).toThrow('network_timestamp_clock_rejected');
    } finally {
      coord.dispose();
    }

    // GCC-PHAT MUST reject ambiguous dual equal peaks separated by > 30 ms rather than guessing!
    const sr = 48_000;
    const ref = generateCalibrationLogChirp({ sampleRate: sr, durationMs: 180, startHz: 250, endHz: 4500 });
    const ambig = new Float32Array(sr * 1.2);
    const p1 = Math.round(sr * 0.12);
    const p2 = Math.round(sr * 0.35);
    for (let i = 0; i < ref.length; i++) {
      ambig[p1 + i] = ambig[p1 + i]! + ref[i]!;
      ambig[p2 + i] = ambig[p2 + i]! + ref[i]! * 0.96;
    }
    const res = measureAcousticArrivalGccPhat({ reference: ref, captured: ambig, sampleRate: sr });
    expect(res.valid).toBe(false);
    expect(res.rejectionReason).toBe('ambiguous_multipath_peaks');
  });

  it('Adversarial #20: repeat calibration subtracts active baseline compensation and never doubles or erases delay', async () => {
    let activeComp = new Map<string, number>([
      ['spk-dac:ep', 0],
      ['spk-bt:ep', 0],
    ]);
    const coord = new CalibrationSessionCoordinator({
      applyCompensation: async ({ compensationByEndpointId }) => {
        activeComp = new Map(compensationByEndpointId);
      },
    });

    try {
      // Pass 1 (uncompensated route: physical latencies 15 ms and 195 ms)
      const s1 = coord.createSession({
        routeId: 'route-repeat',
        captureMode: 'mobile-app',
        publicOrigin: 'https://haus.narnia.home',
        trialsPerSpeaker: 1,
        targets: TARGETS,
        baselineCompensationByEndpoint: activeComp,
      });
      coord.recordClientTrialMeasurement(s1.snapshot.sessionId, {
        endpointId: 'spk-dac:ep',
        measurement: { valid: true, delayMs: 15.0, delaySamples: 720, snrDb: 28, confidence: 0.94, clipped: false, directPathSelected: true, sampleRate: 48_000, clockDomain: 'mobile-audio-hardware' },
      });
      coord.recordClientTrialMeasurement(s1.snapshot.sessionId, {
        endpointId: 'spk-bt:ep',
        measurement: { valid: true, delayMs: 195.0, delaySamples: 9360, snrDb: 26, confidence: 0.91, clipped: false, directPathSelected: true, sampleRate: 48_000, clockDomain: 'mobile-audio-hardware' },
      });
      const r1 = await coord.finalizeAndApply(s1.snapshot.sessionId, {
        verificationArrivals: [
          { endpointId: 'spk-dac:ep', arrivalMs: 195.3 },
          { endpointId: 'spk-bt:ep', arrivalMs: 194.9 },
        ],
      });
      expect(r1.stage).toBe('completed');
      expect(activeComp.get('spk-dac:ep')).toBeCloseTo(180, 1);
      expect(activeComp.get('spk-bt:ep')).toBeCloseTo(0, 1);

      // Pass 2 (re-calibrating while 180 ms is ALREADY active -> both speakers now arrive at ~195 ms!)
      const s2 = coord.createSession({
        routeId: 'route-repeat',
        captureMode: 'mobile-app',
        publicOrigin: 'https://haus.narnia.home',
        trialsPerSpeaker: 1,
        targets: TARGETS,
        baselineCompensationByEndpoint: activeComp,
      });
      coord.recordClientTrialMeasurement(s2.snapshot.sessionId, {
        endpointId: 'spk-dac:ep',
        measurement: { valid: true, delayMs: 195.0, delaySamples: 9360, snrDb: 28, confidence: 0.94, clipped: false, directPathSelected: true, sampleRate: 48_000, clockDomain: 'mobile-audio-hardware' },
      });
      coord.recordClientTrialMeasurement(s2.snapshot.sessionId, {
        endpointId: 'spk-bt:ep',
        measurement: { valid: true, delayMs: 195.0, delaySamples: 9360, snrDb: 26, confidence: 0.91, clipped: false, directPathSelected: true, sampleRate: 48_000, clockDomain: 'mobile-audio-hardware' },
      });
      const r2 = await coord.finalizeAndApply(s2.snapshot.sessionId, {
        verificationArrivals: [
          { endpointId: 'spk-dac:ep', arrivalMs: 195.2 },
          { endpointId: 'spk-bt:ep', arrivalMs: 195.0 },
        ],
      });
      expect(r2.stage).toBe('completed');
      // MUST remain 180 ms (NOT doubled to 360 ms and NOT erased to 0 ms!)
      expect(activeComp.get('spk-dac:ep')).toBeCloseTo(180, 1);
      expect(activeComp.get('spk-bt:ep')).toBeCloseTo(0, 1);
    } finally {
      coord.dispose();
    }
  });

  it('Adversarial #21: automatically rolls back route delays and refuses to save profiles when post-apply verification fails', async () => {
    const baseline = new Map<string, number>([
      ['spk-dac:ep', 40],
      ['spk-bt:ep', 0],
    ]);
    let applied = new Map(baseline);
    const saved: string[] = [];

    const coord = new CalibrationSessionCoordinator({
      applyCompensation: async ({ compensationByEndpointId }) => {
        applied = new Map(compensationByEndpointId);
      },
      saveCalibrationProfile: async (p) => {
        saved.push(p.id);
      },
    });

    try {
      const s = coord.createSession({
        routeId: 'route-rollback',
        captureMode: 'desktop-mic',
        publicOrigin: 'https://haus.narnia.home',
        trialsPerSpeaker: 1,
        targets: TARGETS,
        baselineCompensationByEndpoint: baseline,
      });
      coord.recordClientTrialMeasurement(s.snapshot.sessionId, {
        endpointId: 'spk-dac:ep',
        measurement: { valid: true, delayMs: 55.0, delaySamples: 2640, snrDb: 26, confidence: 0.9, clipped: false, directPathSelected: true, sampleRate: 48_000, clockDomain: 'desktop-audio-context' },
      });
      coord.recordClientTrialMeasurement(s.snapshot.sessionId, {
        endpointId: 'spk-bt:ep',
        measurement: { valid: true, delayMs: 215.0, delaySamples: 10320, snrDb: 25, confidence: 0.89, clipped: false, directPathSelected: true, sampleRate: 48_000, clockDomain: 'desktop-audio-context' },
      });

      const appliedSnap = await coord.applyComputedCompensation(s.snapshot.sessionId);
      expect(appliedSnap.stage).toBe('verifying');
      expect(applied.get('spk-dac:ep')).toBeCloseTo(200, 1);

      // Verification reveals BAD residual skew of 38 ms (> 5 ms threshold) -> MUST ROLL BACK to 40 ms!
      const failed = await coord.finalizeAndApply(s.snapshot.sessionId, {
        verificationArrivals: [
          { endpointId: 'spk-dac:ep', arrivalMs: 248.0 },
          { endpointId: 'spk-bt:ep', arrivalMs: 210.0 },
        ],
      });
      expect(failed.stage).toBe('failed');
      expect(failed.verificationPassed).toBe(false);
      expect(failed.verificationRolledBack).toBe(true);
      expect(failed.verificationResidualMs).toBeCloseTo(38, 1);
      expect(saved).toHaveLength(0);
      expect(applied.get('spk-dac:ep')).toBeCloseTo(40, 1);
      expect(applied.get('spk-bt:ep')).toBeCloseTo(0, 1);
    } finally {
      coord.dispose();
    }
  });

  it('Adversarial #16 & Section 8.2: verifies native mobile/browser matched-filter matches GCC-PHAT on identical deterministic chirp', () => {
    const sr = 48_000;
    const trueDelayMs = 83.25; // 3996 samples
    const trueDelaySamples = Math.round((sr * trueDelayMs) / 1000);
    const ref = generateCalibrationLogChirp({ sampleRate: sr, durationMs: 180, startHz: 250, endHz: 4500 });
    const captured = new Float32Array(sr);
    // Deterministic subtle noise floor + exact chirp + 35% early reflection at +11 ms
    let seed = 0x1337c0de;
    for (let i = 0; i < captured.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      captured[i] = ((seed / 0xffffffff) - 0.5) * 0.002;
    }
    const reflSamples = trueDelaySamples + Math.round(sr * 0.011);
    for (let i = 0; i < ref.length; i++) {
      captured[trueDelaySamples + i] = captured[trueDelaySamples + i]! + ref[i]!;
      captured[reflSamples + i] = captured[reflSamples + i]! + ref[i]! * 0.35;
    }

    const gcc = measureAcousticArrivalGccPhat({ reference: ref, captured, sampleRate: sr });
    expect(gcc.valid).toBe(true);
    expect(Math.abs(gcc.delayMs - trueDelayMs)).toBeLessThan(0.25);

    // Identical matched-filter + parabolic peak estimator used in HausAudioCalibrationRecorder.{kt,swift} and browser.ts
    let refE = 0;
    for (let i = 0; i < ref.length; i++) refE += ref[i]! * ref[i]!;
    const maxLag = captured.length - ref.length;
    let bestCoarseLag = 0;
    let bestCoarse = -1;
    for (let lag = 0; lag < maxLag; lag += 4) {
      let dot = 0;
      let sigE = 0;
      for (let j = 0; j < ref.length; j += 2) {
        const c = captured[lag + j]!;
        dot += c * ref[j]!;
        sigE += c * c;
      }
      const sc = sigE > 1e-9 ? Math.abs(dot) / (Math.sqrt(sigE) * Math.sqrt(refE * 0.5)) : 0;
      if (sc > bestCoarse) { bestCoarse = sc; bestCoarseLag = lag; }
    }
    let bestLag = bestCoarseLag;
    let bestScore = -1;
    for (let lag = Math.max(0, bestCoarseLag - 8); lag <= Math.min(maxLag - 1, bestCoarseLag + 8); lag++) {
      let dot = 0;
      let sigE = 0;
      for (let j = 0; j < ref.length; j++) {
        const c = captured[lag + j]!;
        dot += c * ref[j]!;
        sigE += c * c;
      }
      const sc = sigE > 1e-9 ? Math.abs(dot) / (Math.sqrt(sigE) * Math.sqrt(refE)) : 0;
      if (sc > bestScore) { bestScore = sc; bestLag = lag; }
    }
    const matchedMs = (bestLag / sr) * 1000;
    expect(Math.abs(matchedMs - trueDelayMs)).toBeLessThan(0.25);
    expect(Math.abs(matchedMs - gcc.delayMs)).toBeLessThan(0.25);
  });
});
