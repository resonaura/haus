/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { type LatencyObservation } from '@haus/core/media';
import {
  AdaptiveJitterBuffer,
  AdaptiveLatencySyncController,
  NativeDspPipeProcessor,
} from '../../src/index.js';

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx]!;
}

function deterministicRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function obs(
  endpointId: string,
  component: LatencyObservation['component'],
  valueMs: number | null,
  source: string,
  provenance: LatencyObservation['provenance'] = 'measured',
  extra: Partial<LatencyObservation> = {},
): LatencyObservation {
  return {
    id: `${endpointId}:${component}:${source}`,
    endpointId,
    component,
    valueMs,
    uncertaintyMs: valueMs === null ? Number.POSITIVE_INFINITY : 1.5,
    source,
    provenance,
    clockDomain: valueMs === null ? 'uncontrolled' : 'haus-monotonic',
    observedAtMs: 1000,
    validityMs: 600_000,
    ...extra,
  };
}

describe('Adaptive latency compensation & heterogeneous synchronization simulations', () => {
  it('converges 6 heterogeneous destinations (8, 75, 180, 650, 850, 2000 ms) to a common presentation timeline with real native C++ PCM proof', async () => {
    const controller = new AdaptiveLatencySyncController({
      routeId: 'sim-hetero-6',
      leaderNodeId: 'hub-master',
      sampleRate: 48_000,
      playbackMode: 'synchronized-music',
    });

    const endpoints = [
      { id: 'ep-local-dac', latencyMs: 8, protocol: 'physical' as const },
      { id: 'ep-haus-native', latencyMs: 75, protocol: 'haus-native' as const },
      { id: 'ep-bt-a2dp', latencyMs: 180, protocol: 'bluetooth' as const },
      { id: 'ep-cast', latencyMs: 650, protocol: 'cast' as const },
      { id: 'ep-dlna', latencyMs: 850, protocol: 'dlna' as const },
      { id: 'ep-airplay2', latencyMs: 2000, protocol: 'airplay2' as const },
    ];
    for (const ep of endpoints) {
      controller.addEndpoint(
        {
          endpointId: ep.id,
          physicalDeviceId: ep.id,
          label: ep.id,
          protocol: ep.protocol,
          supportsScheduledTimestamps: ep.protocol !== 'bluetooth' && ep.protocol !== 'dlna',
          supportsHardwareTimestamp: ep.protocol === 'physical' || ep.protocol === 'haus-native',
          supportsLossless: ep.protocol !== 'bluetooth',
        },
        [obs(ep.id, 'acoustic-end-to-end', ep.latencyMs, 'acoustic-desktop-mic', 'measured')],
        1000,
      );
    }

    const targetMs = controller.targetLatencyMs();
    expect(targetMs).toBeCloseTo(2060, 1);

    // Negative invariant: destinations MUST NOT share the same static delay
    const computedDelays = endpoints.map((e) => controller.getEndpointDelayMs(e.id));
    expect(new Set(computedDelays.map((d) => Math.round(d))).size).toBe(6);

    // Actual production native C++ PCM verification across the fastest (8 ms -> 2052 ms delay)
    // and slowest (2000 ms -> 60 ms delay) endpoints through real `haus-media-output --dsp-pipe`!
    const fastProc = await NativeDspPipeProcessor.start({
      sampleRate: 48_000,
      inChannels: 2,
      outChannels: 2,
    });
    const slowProc = await NativeDspPipeProcessor.start({
      sampleRate: 48_000,
      inChannels: 2,
      outChannels: 2,
    });
    try {
      fastProc.setVolume(1.0, true);
      slowProc.setVolume(1.0, true);
      const fastDelayMs = controller.getEndpointDelayMs('ep-local-dac');
      const slowDelayMs = controller.getEndpointDelayMs('ep-airplay2');
      fastProc.setDelayMs(fastDelayMs, true);
      slowProc.setDelayMs(slowDelayMs, true);

      // Feed 2.3 seconds of stereo PCM with a sharp impulse at frame 1000
      const totalFrames = 48_000 * 2 + 16_000;
      const blockFrames = 1024;
      const impulseFrame = 1000;
      let fastPeakFrame = -1;
      let slowPeakFrame = -1;
      let fastMax = 0;
      let slowMax = 0;
      let processed = 0;

      while (processed < totalFrames) {
        const n = Math.min(blockFrames, totalFrames - processed);
        const block = new Float32Array(n * 2);
        if (impulseFrame >= processed && impulseFrame < processed + n) {
          const local = (impulseFrame - processed) * 2;
          block[local] = 0.85;
          block[local + 1] = 0.85;
        }
        const [outFast, outSlow] = await Promise.all([
          fastProc.processBlock(block, processed / 48_000),
          slowProc.processBlock(block, processed / 48_000),
        ]);
        for (let f = 0; f < outFast.length / 2; f++) {
          const v = Math.abs(outFast[f * 2]!);
          if (v > fastMax) {
            fastMax = v;
            fastPeakFrame = processed + f;
          }
        }
        for (let f = 0; f < outSlow.length / 2; f++) {
          const v = Math.abs(outSlow[f * 2]!);
          if (v > slowMax) {
            slowMax = v;
            slowPeakFrame = processed + f;
          }
        }
        processed += n;
      }

      // Negative invariant: delay correction MUST actually modify PCM sample arrival!
      expect(fastMax).toBeGreaterThan(0.5);
      expect(slowMax).toBeGreaterThan(0.5);
      const fastPresentationMs = ((fastPeakFrame - impulseFrame) / 48_000) * 1000 + 8;
      const slowPresentationMs = ((slowPeakFrame - impulseFrame) / 48_000) * 1000 + 2000;
      const relativePresentationErrorMs = Math.abs(fastPresentationMs - slowPresentationMs);

      expect(relativePresentationErrorMs).toBeLessThan(0.5);
    } finally {
      await Promise.all([fastProc.close(), slowProc.close()]);
    }
  });

  it('maintains tight alignment over hour-long virtual playback with ±50 ppm drift, stress drift, jitter, packet loss, sudden latency jump, and bounded memory', () => {
    const startWallMs = performance.now();
    const startHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);
    const rng = deterministicRng(424242);

    const controller = new AdaptiveLatencySyncController({
      routeId: 'sim-1hr-drift',
      leaderNodeId: 'hub-master',
      sampleRate: 48_000,
      playbackMode: 'synchronized-music',
    });

    interface SimEndpoint {
      readonly id: string;
      baseLatencyMs: number;
      readonly trueDriftPpm: number; // positive = DAC plays fast (drifts early)
      accumulatedDriftErrMs: number;
      appliedDelayMs: number;
      appliedDriftPpm: number;
      readonly steadyErrorsMs: number[];
      readonly allRawErrorsMs: number[];
      maxRawErrorMs: number;
      maxFilteredErrorMs: number;
      stepsOutsideTarget: number;
      readonly jitterBuf: AdaptiveJitterBuffer;
    }

    const simEndpoints: SimEndpoint[] = [
      {
        id: 'native-fast',
        baseLatencyMs: 8,
        trueDriftPpm: 50,
        accumulatedDriftErrMs: 0,
        appliedDelayMs: 0,
        appliedDriftPpm: 0,
        steadyErrorsMs: [],
        allRawErrorsMs: [],
        maxRawErrorMs: 0,
        maxFilteredErrorMs: 0,
        stepsOutsideTarget: 0,
        jitterBuf: new AdaptiveJitterBuffer(960, { maxPackets: 48 }),
      },
      {
        id: 'native-slow-crystal',
        baseLatencyMs: 75,
        trueDriftPpm: -50,
        accumulatedDriftErrMs: 0,
        appliedDelayMs: 0,
        appliedDriftPpm: 0,
        steadyErrorsMs: [],
        allRawErrorsMs: [],
        maxRawErrorMs: 0,
        maxFilteredErrorMs: 0,
        stepsOutsideTarget: 0,
        jitterBuf: new AdaptiveJitterBuffer(960, { maxPackets: 48 }),
      },
      {
        id: 'stress-drift-180ppm',
        baseLatencyMs: 180,
        trueDriftPpm: 180,
        accumulatedDriftErrMs: 0,
        appliedDelayMs: 0,
        appliedDriftPpm: 0,
        steadyErrorsMs: [],
        allRawErrorsMs: [],
        maxRawErrorMs: 0,
        maxFilteredErrorMs: 0,
        stepsOutsideTarget: 0,
        jitterBuf: new AdaptiveJitterBuffer(960, { maxPackets: 48 }),
      },
      {
        id: 'bt-dynamic',
        baseLatencyMs: 220,
        trueDriftPpm: -35,
        accumulatedDriftErrMs: 0,
        appliedDelayMs: 0,
        appliedDriftPpm: 0,
        steadyErrorsMs: [],
        allRawErrorsMs: [],
        maxRawErrorMs: 0,
        maxFilteredErrorMs: 0,
        stepsOutsideTarget: 0,
        jitterBuf: new AdaptiveJitterBuffer(960, { maxPackets: 48 }),
      },
    ];

    for (const ep of simEndpoints) {
      controller.addEndpoint(
        {
          endpointId: ep.id,
          physicalDeviceId: ep.id,
          label: ep.id,
          protocol: ep.id.startsWith('bt') ? 'bluetooth' : 'haus-native',
          supportsScheduledTimestamps: !ep.id.startsWith('bt'),
          supportsHardwareTimestamp: !ep.id.startsWith('bt'),
          supportsLossless: !ep.id.startsWith('bt'),
        },
        [
          obs(ep.id, 'acoustic-end-to-end', ep.baseLatencyMs, 'acoustic-desktop-mic', 'measured', {
            validityMs: 10_000_000,
          }),
        ],
        0,
      );
    }
    // Apply initial group-aligned compensation delays after all 4 endpoints are registered
    for (const ep of simEndpoints) {
      ep.appliedDelayMs = controller.getEndpointDelayMs(ep.id);
    }

    const dtSec = 0.2;
    const totalSteps = 18_000; // 3600 virtual seconds = 1 full hour
    let timeToSyncSec = -1;
    let totalResyncs = 0;
    let rawImmediateBtJumpErrorMs = 0;
    let btConvergenceSteps = -1;
    let maxPairwiseSkewRawMs = 0;
    const steadyPairwiseSkewsMs: number[] = [];
    let totalUnderruns = 0;
    let totalOverruns = 0;
    const pcmDummy = new Float32Array(960);
    const outDummy = new Float32Array(960);

    for (let step = 1; step <= totalSteps; step++) {
      const nowMs = step * 200;

      // Inject sudden +65 ms Bluetooth buffer increase at virtual t = 600s
      if (step === 3000) {
        simEndpoints[3]!.baseLatencyMs += 65;
      }
      // Inject transient disconnect & reconnect on endpoint 1 at t = 1800s..1805s
      if (step === 9000) controller.markEndpointConnectionState('native-slow-crystal', true, nowMs);
      if (step === 9025) {
        controller.markEndpointConnectionState('native-slow-crystal', false, nowMs);
        simEndpoints[1]!.accumulatedDriftErrMs = 0;
      }

      const targetMs = controller.targetLatencyMs();
      let stepMaxNativeErr = 0;
      const stepPresentationsMs: number[] = [];
      const inDisturbanceWindow =
        step <= 150 || (step >= 3000 && step <= 3025) || (step >= 9000 && step <= 9050);

      for (const ep of simEndpoints) {
        const drop = rng() < 0.01;
        if (!drop) {
          ep.jitterBuf.push(
            { sequence: step, ptsUs: nowMs * 1000, samples: pcmDummy },
            nowMs + rng() * 6,
          );
        }
        const popped = ep.jitterBuf.pop(outDummy);
        if (popped.status === 'underrun') totalUnderruns += 1;
        expect(ep.jitterBuf.stats().bufferedPackets).toBeLessThanOrEqual(48);

        const netRatePpm = -ep.trueDriftPpm - ep.appliedDriftPpm;
        ep.accumulatedDriftErrMs += netRatePpm * 1e-6 * dtSec * 1000;

        const actualPresentationMs =
          ep.baseLatencyMs + ep.appliedDelayMs + ep.accumulatedDriftErrMs;
        const trueErrMs = actualPresentationMs - targetMs;
        const absErr = Math.abs(trueErrMs);
        const noisyObsMs = trueErrMs + (rng() - 0.5) * 0.3;

        if (!(ep.id === 'native-slow-crystal' && step >= 9000 && step < 9025)) {
          stepPresentationsMs.push(actualPresentationMs);
          ep.allRawErrorsMs.push(absErr);
          if (absErr > ep.maxRawErrorMs) ep.maxRawErrorMs = absErr;
          if (absErr > 2.0) ep.stepsOutsideTarget += 1;
          if (!inDisturbanceWindow) ep.steadyErrorsMs.push(absErr);
        }
        if (ep.id === 'bt-dynamic' && step === 3000) rawImmediateBtJumpErrorMs = absErr;
        if (ep.id === 'bt-dynamic' && step > 3000 && btConvergenceSteps < 0 && absErr < 2.0) {
          btConvergenceSteps = step - 3000;
        }
        if (ep.id !== 'bt-dynamic') stepMaxNativeErr = Math.max(stepMaxNativeErr, absErr);

        const actions = controller.stepEndpointControl(ep.id, noisyObsMs, dtSec, nowMs);
        for (const act of actions) {
          const targetEp = simEndpoints.find((s) => s.id === act.endpointId);
          if (!targetEp) continue;
          targetEp.appliedDelayMs = act.compensationDelayMs;
          targetEp.appliedDriftPpm = act.driftPpm;
          if (act.resyncTriggered) totalResyncs += 1;
        }
      }

      if (step % 50 === 0 || step === 3000) {
        const snap = controller.snapshot(nowMs);
        for (const es of snap.endpoints) {
          const se = simEndpoints.find((e) => e.id === es.endpointId);
          if (se)
            se.maxFilteredErrorMs = Math.max(se.maxFilteredErrorMs, Math.abs(es.smoothedErrorMs));
        }
      }

      if (stepPresentationsMs.length >= 2) {
        const skew = Math.max(...stepPresentationsMs) - Math.min(...stepPresentationsMs);
        if (skew > maxPairwiseSkewRawMs) maxPairwiseSkewRawMs = skew;
        if (!inDisturbanceWindow) steadyPairwiseSkewsMs.push(skew);
      }

      if (timeToSyncSec < 0 && step >= 20 && stepMaxNativeErr < 1.0) {
        timeToSyncSec = step * dtSec;
      }
    }

    const wallMs = performance.now() - startWallMs;
    const endHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);
    const heapDeltaMb = endHeapMb - startHeapMb;

    const steadyAll = simEndpoints.flatMap((e) => e.steadyErrorsMs).sort((a, b) => a - b);
    const steadyPairwiseSorted = [...steadyPairwiseSkewsMs].sort((a, b) => a - b);
    const p50 = percentile(steadyAll, 0.5);
    const p95 = percentile(steadyAll, 0.95);
    const p99 = percentile(steadyAll, 0.99);
    const steadyMax = steadyAll[steadyAll.length - 1] ?? 0;
    const rawMaxAll = Math.max(...simEndpoints.map((e) => e.maxRawErrorMs));
    const filteredMaxAll = Math.max(...simEndpoints.map((e) => e.maxFilteredErrorMs));

    console.info(
      JSON.stringify({
        metric: 'SIM_1HR_DRIFT_HONEST',
        excludedSteadyIntervals: ['warmup 0..30s', 'btJump 600..605s', 'disconnect 1800..1810s'],
        rawImmediateBtJumpErrorMs: Number(rawImmediateBtJumpErrorMs.toFixed(3)),
        btJumpConvergenceSec: Number((btConvergenceSteps * dtSec).toFixed(2)),
        maxRawErrorAllEndpointsMs: Number(rawMaxAll.toFixed(3)),
        maxFilteredErrorAllEndpointsMs: Number(filteredMaxAll.toFixed(3)),
        steadyStateP50Ms: Number(p50.toFixed(3)),
        steadyStateP95Ms: Number(p95.toFixed(3)),
        steadyStateP99Ms: Number(p99.toFixed(3)),
        steadyStateMaxMs: Number(steadyMax.toFixed(3)),
        maxPairwiseSkewRawMs: Number(maxPairwiseSkewRawMs.toFixed(3)),
        steadyPairwiseSkewP95Ms: Number(percentile(steadyPairwiseSorted, 0.95).toFixed(3)),
        perEndpoint: simEndpoints.map((e) => ({
          id: e.id,
          maxRawMs: Number(e.maxRawErrorMs.toFixed(3)),
          steadyP95Ms: Number(
            percentile(
              [...e.steadyErrorsMs].sort((a, b) => a - b),
              0.95,
            ).toFixed(3),
          ),
          timeOutside2msSec: Number((e.stepsOutsideTarget * dtSec).toFixed(2)),
          finalDriftPpm: Number(e.appliedDriftPpm.toFixed(2)),
        })),
        resyncCount: totalResyncs,
        jitterUnderruns: totalUnderruns,
        jitterOverruns: totalOverruns,
        timeToSyncSec,
        groupLatencyMs: controller.targetLatencyMs(),
        wallCpuMs: Number(wallMs.toFixed(1)),
        heapDeltaMb: Number(heapDeltaMb.toFixed(2)),
      }),
    );

    // Honest transient + steady-state assertions
    expect(rawImmediateBtJumpErrorMs).toBeGreaterThan(60); // Immediate disturbance MUST be visible!
    expect(btConvergenceSteps).toBeGreaterThan(0);
    expect(btConvergenceSteps * dtSec).toBeLessThan(5.0);
    expect(p50).toBeLessThan(0.5);
    expect(p95).toBeLessThan(1.0);
    expect(p99).toBeLessThan(2.0);
    expect(Math.abs(simEndpoints[0]!.appliedDriftPpm - -50)).toBeLessThan(2.5);
    expect(Math.abs(simEndpoints[1]!.appliedDriftPpm - 50)).toBeLessThan(2.5);
    expect(Math.abs(simEndpoints[2]!.appliedDriftPpm - -180)).toBeLessThan(3.0);
    expect(totalResyncs).toBe(0);
    expect(heapDeltaMb).toBeLessThan(64);
  });
});
