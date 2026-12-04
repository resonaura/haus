/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  evaluateBitPerfectEligibility,
  validateCalibrationProfileForContext,
  type ExtendedCalibrationProfile,
  type LatencyObservation,
} from '@haus/core/media';
import {
  AdaptiveLatencySyncController,
  buildBluetoothLatencyObservations,
  NativeDspPipeProcessor,
  UnifiedLatencyAggregator,
} from '../../src/index.js';

function measuredObs(
  endpointId: string,
  ms: number,
  nowMs = 1000,
  validityMs = 60_000,
): LatencyObservation {
  return {
    id: `${endpointId}:e2e`,
    endpointId,
    component: 'acoustic-end-to-end',
    valueMs: ms,
    uncertaintyMs: 1.0,
    source: 'acoustic-desktop-mic',
    provenance: 'measured',
    clockDomain: 'haus-monotonic',
    observedAtMs: nowMs,
    validityMs,
  };
}

describe('Adaptive sync controller adversarial invariants (budget, stale, negative offset, irregular cadence)', () => {
  it('Adversarial #5: detects incompatible latency budget > buffer capacity instead of silently clamping and claiming synchronized', () => {
    const ctrl = new AdaptiveLatencySyncController({
      routeId: 'budget-check',
      leaderNodeId: 'hub-1',
      maxCompensationDelayMs: 4000,
      playbackMode: 'synchronized-music',
    });
    ctrl.addEndpoint(
      {
        endpointId: 'fast',
        physicalDeviceId: 'fast',
        label: 'Fast DAC',
        protocol: 'physical',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [measuredObs('fast', 10)],
      1000,
    );
    ctrl.addEndpoint(
      {
        endpointId: 'ultra-slow',
        physicalDeviceId: 'ultra-slow',
        label: 'Slow TV',
        protocol: 'dlna',
        supportsScheduledTimestamps: false,
        supportsHardwareTimestamp: false,
        supportsLossless: true,
      },
      [measuredObs('ultra-slow', 4500)],
      1000,
    );

    const snap = ctrl.snapshot(1000);
    expect(snap.status).toBe('incompatible-latency-budget');
    expect(snap.budgetReport?.compatible).toBe(false);
    expect(snap.budgetReport?.incompatibleEndpointIds).toContain('ultra-slow');
    expect(snap.budgetReport?.canIncreaseBudget).toBe(true);
    expect(snap.budgetReport?.suggestedBudgetMs).toBeGreaterThanOrEqual(4560);

    // Explicit user-approved budget increase resolves incompatibility
    ctrl.setMaxCompensationDelayMs(5000, 1100);
    const recovered = ctrl.snapshot(1100);
    expect(recovered.budgetReport?.compatible).toBe(true);
    expect(recovered.status).toBe('synchronized');
    expect(ctrl.getEndpointDelayMs('fast')).toBeCloseTo(4550, 1);
  });

  it('Adversarial #4: stale timing observations downgrade status from synchronized and reduce confidence', () => {
    const ctrl = new AdaptiveLatencySyncController({
      routeId: 'stale-check',
      leaderNodeId: 'hub-1',
      playbackMode: 'synchronized-music',
    });
    ctrl.addEndpoint(
      {
        endpointId: 'ep-a',
        physicalDeviceId: 'ep-a',
        label: 'Speaker A',
        protocol: 'haus-native',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [measuredObs('ep-a', 40, 1000, 10_000)],
      1000,
    );
    ctrl.addEndpoint(
      {
        endpointId: 'ep-b',
        physicalDeviceId: 'ep-b',
        label: 'Speaker B',
        protocol: 'haus-native',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [measuredObs('ep-b', 100, 1000, 10_000)],
      1000,
    );

    ctrl.stepEndpointControl('ep-a', 0.2, 0.2, 2000);
    ctrl.stepEndpointControl('ep-b', 0.1, 0.2, 2000);
    const freshSnap = ctrl.snapshot(2500);
    expect(freshSnap.status).toBe('synchronized');
    expect(freshSnap.endpoints.every((e) => !e.stale)).toBe(true);

    // Advance 25 seconds with zero new observations -> MUST NOT stay synchronized!
    const staleSnap = ctrl.snapshot(27_000);
    expect(staleSnap.status).not.toBe('synchronized');
    expect(staleSnap.endpoints.every((e) => e.stale)).toBe(true);
    expect(staleSnap.warnings.some((w) => w.toLowerCase().includes('stale'))).toBe(true);
  });

  it('applies negative manual offsets through a coherent group-relative shift instead of clamping to 0', () => {
    const ctrl = new AdaptiveLatencySyncController({
      routeId: 'neg-offset',
      leaderNodeId: 'hub-1',
      playbackMode: 'cinema',
    });
    ctrl.addEndpoint(
      {
        endpointId: 'sp-a',
        physicalDeviceId: 'sp-a',
        label: 'A',
        protocol: 'haus-native',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [measuredObs('sp-a', 50)],
      1000,
    );
    ctrl.addEndpoint(
      {
        endpointId: 'sp-b',
        physicalDeviceId: 'sp-b',
        label: 'B',
        protocol: 'haus-native',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [measuredObs('sp-b', 50)],
      1000,
    );

    // Setting -40 ms on sp-a must delay sp-b by +40 ms relative to sp-a
    ctrl.setManualOffsetMs('sp-a', -40, 1100);
    const delayA = ctrl.getEndpointDelayMs('sp-a');
    const delayB = ctrl.getEndpointDelayMs('sp-b');
    expect(delayB - delayA).toBeCloseTo(40, 1);
  });

  it('Adversarial #9: remains stable across irregular feedback cadences and exposes sustained drift saturation', () => {
    const ctrl = new AdaptiveLatencySyncController({
      routeId: 'irregular-cadence',
      leaderNodeId: 'hub-1',
      playbackMode: 'synchronized-music',
      maxDriftPpm: 250,
    });
    ctrl.addEndpoint(
      {
        endpointId: 'ep-irreg',
        physicalDeviceId: 'ep-irreg',
        label: 'Irregular',
        protocol: 'haus-native',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [measuredObs('ep-irreg', 50, 0, 600_000)],
      0,
    );

    const cadencesSec = [0.05, 0.2, 0.75, 0.1, 1.4, 0.25, 0.08, 0.5];
    let nowMs = 0;
    let errMs = 4.0;
    for (let i = 0; i < 400; i++) {
      const dt = cadencesSec[i % cadencesSec.length]!;
      nowMs += Math.round(dt * 1000);
      const [act] = ctrl.stepEndpointControl('ep-irreg', errMs, dt, nowMs);
      const ppm = act?.driftPpm ?? 0;
      expect(Number.isFinite(ppm)).toBe(true);
      expect(Math.abs(ppm)).toBeLessThanOrEqual(250);
      // Plant: +50 ppm crystal drift + controller correction
      errMs += (-50 - ppm) * 1e-6 * dt * 1000;
    }
    expect(Math.abs(errMs)).toBeLessThan(0.5);

    // Sustained >250 ppm uncorrectable error triggers explicit driftSaturated warning
    for (let i = 0; i < 60; i++) {
      nowMs += 250;
      ctrl.stepEndpointControl('ep-irreg', 8.0, 0.25, nowMs);
    }
    const satSnap = ctrl.snapshot(nowMs);
    expect(satSnap.endpoints[0]?.driftSaturated).toBe(true);
    expect(satSnap.status).toBe('limited-sync');
  });

  it('distinguishes sample-value preservation (pure integer delay) from strict zero-delay bit-perfect bitstream', () => {
    const delayedLossless = evaluateBitPerfectEligibility({
      dspActive: false,
      resamplingActive: false,
      mixingActive: false,
      softwareVolumeActive: false,
      compensationDelayMs: 40,
      protocolSupportsLossless: true,
      endpointCount: 1,
    });
    expect(delayedLossless.sampleValuesPreserved).toBe(true);
    expect(delayedLossless.unmodifiedSourceBitstream).toBe(false);
    expect(delayedLossless.eligible).toBe(false);

    const resampled = evaluateBitPerfectEligibility({
      dspActive: false,
      resamplingActive: true,
      mixingActive: false,
      softwareVolumeActive: false,
      compensationDelayMs: 0,
      protocolSupportsLossless: true,
      endpointCount: 1,
    });
    expect(resampled.sampleValuesPreserved).toBe(false);
  });

  it('Adversarial #3, #7, #15: enforces unknown!=0, double-count suppression, profile invalidation, and 5.1 JS stall immunity', async () => {
    const agg = new UnifiedLatencyAggregator();
    const unknownBt = buildBluetoothLatencyObservations(
      {
        id: 'bt:hub:aabbccddeeff',
        address: 'AA:BB:CC:DD:EE:FF',
        name: 'Test BT',
        hubId: 'hub-1',
        adapterId: 'hci0',
        paired: true,
        trusted: true,
        connected: true,
        blocked: false,
        activeProfile: 'a2dp',
        supportedRoles: ['a2dp-sink'],
        negotiatedCodec: 'sbc',
        reportedDelayMs: null,
        state: 'connected',
        lastSeenAt: 1000,
      },
      'ep-bt-unknown',
      1000,
    );
    agg.recordMany(unknownBt);
    const resUnknown = agg.aggregate('ep-bt-unknown', 1000);
    expect(resUnknown.effectiveLatencyMs).toBeNull();
    expect(resUnknown.provenance).toBe('unknown');

    agg.record({
      ...measuredObs('ep-bt-dedup', 195),
      component: 'os-audio-stack',
      source: 'pipewire-pw-dump',
      provenance: 'reported',
      alreadyIncludesBluetoothDelay: true,
    });
    agg.record({
      ...measuredObs('ep-bt-dedup', 180),
      component: 'bluetooth-transport',
      source: 'bluez-media-transport',
      provenance: 'reported',
    });
    const resDedup = agg.aggregate('ep-bt-dedup', 1000);
    expect(resDedup.effectiveLatencyMs).toBeCloseTo(195, 1);
    expect(resDedup.deduplicated.some((d) => d.component === 'bluetooth-transport')).toBe(true);

    const ctrl = new AdaptiveLatencySyncController({
      routeId: 'honest-status',
      leaderNodeId: 'hub-1',
    });
    ctrl.addEndpoint(
      {
        endpointId: 'ep-opaque',
        physicalDeviceId: 'dev-opaque',
        label: 'Opaque BT',
        protocol: 'bluetooth',
        supportsScheduledTimestamps: false,
        supportsHardwareTimestamp: false,
        supportsLossless: false,
      },
      unknownBt.map((o) => ({ ...o, endpointId: 'ep-opaque' })),
      1000,
    );
    const snap = ctrl.snapshot(1000);
    expect(snap.status).toBe('calibration-recommended');
    expect(snap.endpoints[0]?.latencyKnown).toBe(false);

    const savedProfile: ExtendedCalibrationProfile = {
      id: 'cal-1',
      contextKey: 'dev|ep|bluetooth|hub|pipewire|a2dp|aac|48000|2.0|default',
      physicalDeviceId: 'dev',
      endpointId: 'ep',
      protocol: 'bluetooth',
      hubId: 'hub',
      audioBackend: 'pipewire',
      bluetoothProfile: 'a2dp',
      codec: 'aac',
      sampleRate: 48_000,
      channelLayout: '2.0',
      listeningPositionId: 'default',
      measuredTotalLatencyMs: 185,
      relativeOffsetMs: 170,
      manualOffsetMs: 0,
      includesAcousticDistance: true,
      confidence: 0.9,
      snrDb: 28,
      trialCount: 3,
      residualJitterMs: 0.6,
      method: 'acoustic-mobile-browser',
      calibratedAt: 1000,
    };
    const validation = validateCalibrationProfileForContext(savedProfile, {
      ...savedProfile,
      bluetoothProfile: 'hfp',
      codec: 'msbc',
    });
    expect(validation.valid).toBe(false);
    expect(validation.reasons.some((r) => r.includes('bluetooth_profile_changed'))).toBe(true);

    const multiProc = await NativeDspPipeProcessor.start({
      sampleRate: 44_100,
      inChannels: 6,
      outChannels: 6,
    });
    try {
      multiProc.setDelayMs(25, true);
      multiProc.setDriftPpm(-50);
      const block = new Float32Array(512 * 6);
      block[0] = 0.7;
      block[5] = 0.5;
      const before = await multiProc.processBlock(block, 0);
      expect(before.length).toBeGreaterThan(0);
      const stallEnd = Date.now() + 210;
      while (Date.now() < stallEnd) {
        /* deliberate stall */
      }
      const after = await multiProc.processBlock(new Float32Array(512 * 6), 512 / 44_100);
      expect(after.length).toBeGreaterThan(0);
    } finally {
      await multiProc.close();
    }
  });
});
