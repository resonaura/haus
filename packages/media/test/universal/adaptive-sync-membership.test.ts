/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  ClockDomainEstimator,
  ClockLeaderSelector,
  type LatencyObservation,
} from '@haus/core/media';
import { AdaptiveLatencySyncController, CommonPresentationTimeline } from '../../src/index.js';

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

describe('Adaptive latency compensation membership, clock leadership and failover', () => {
  it('handles dynamic join/leave, clock leadership hysteresis, failover, and min-RTT asymmetric outlier rejection', () => {
    const timeline = new CommonPresentationTimeline({
      leaderNodeId: 'hub-a',
      sampleRate: 48_000,
      startTimeUs: 1_000_000,
      targetGroupLatencyMs: 120,
      leaderMinHoldMs: 15_000,
    });

    // Asymmetric Wi-Fi queueing spikes must NOT corrupt min-RTT filtered drift estimation
    const est = new ClockDomainEstimator(24);
    for (let i = 0; i < 16; i++) {
      const t1 = i * 1_000_000;
      const trueOffset = 5000 + i * 50; // +50 ppm exact drift
      const spikeUs = i % 3 === 0 ? 45_000 : 0; // asymmetric uplink spike on 1/3 packets
      const oneWayFwd = 1000 + spikeUs;
      const oneWayBack = 1000;
      est.ingest({
        t1ClientSendUs: t1,
        t2ServerRecvUs: t1 + oneWayFwd + trueOffset,
        t3ServerSendUs: t1 + oneWayFwd + trueOffset + 100,
        t4ClientRecvUs: t1 + oneWayFwd + 100 + oneWayBack,
      });
    }
    const cur = est.current();
    expect(Math.abs(cur.driftPpm - 50)).toBeLessThan(5);
    expect(cur.minRttUs).toBeCloseTo(2000, 0);

    // Backwards timestamp jump on reconnect resets epoch cleanly without negative timestamps
    const beforeEpoch = est.currentEpoch();
    est.ingest({
      t1ClientSendUs: 100,
      t2ServerRecvUs: 200,
      t3ServerSendUs: 250,
      t4ClientRecvUs: 300,
    });
    expect(est.currentEpoch()).toBe(beforeEpoch + 1);

    // Clock leader hysteresis prevents flapping, but fails over immediately when leader drops
    const selector = new ClockLeaderSelector(15_000, 15);
    const e1 = selector.evaluate(
      [
        {
          nodeId: 'hub-a',
          isReachable: true,
          hasHardwareClock: true,
          stabilityScore: 80,
          meanRttMs: 1,
        },
        {
          nodeId: 'hub-b',
          isReachable: true,
          hasHardwareClock: true,
          stabilityScore: 85,
          meanRttMs: 1,
        },
      ],
      1000,
    );
    expect(e1.leaderId).toBe('hub-b');
    // Small advantage for hub-a within hold window does NOT flap
    const e2 = selector.evaluate(
      [
        {
          nodeId: 'hub-a',
          isReachable: true,
          hasHardwareClock: true,
          stabilityScore: 90,
          meanRttMs: 1,
        },
        {
          nodeId: 'hub-b',
          isReachable: true,
          hasHardwareClock: true,
          stabilityScore: 85,
          meanRttMs: 1,
        },
      ],
      5000,
    );
    expect(e2.leaderId).toBe('hub-b');
    expect(e2.changed).toBe(false);
    // Unreachable leader triggers immediate failover
    const e3 = selector.evaluate(
      [
        {
          nodeId: 'hub-a',
          isReachable: true,
          hasHardwareClock: true,
          stabilityScore: 90,
          meanRttMs: 1,
        },
        {
          nodeId: 'hub-b',
          isReachable: false,
          hasHardwareClock: true,
          stabilityScore: 85,
          meanRttMs: 1,
        },
      ],
      6000,
    );
    expect(e3.leaderId).toBe('hub-a');
    expect(e3.changed).toBe(true);

    // Dynamic group join/leave: fast member joining active multi-speaker group does NOT disturb existing sinks
    const ctrl = new AdaptiveLatencySyncController({
      routeId: 'dyn-join',
      leaderNodeId: 'hub-a',
      playbackMode: 'automatic',
      targetLowerHysteresisMs: 2000,
    });
    ctrl.addEndpoint(
      {
        endpointId: 'slow',
        physicalDeviceId: 'slow',
        label: 'Slow',
        protocol: 'airplay2',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: false,
        supportsLossless: true,
      },
      [obs('slow', 'acoustic-end-to-end', 400, 'measured')],
      1000,
    );
    ctrl.addEndpoint(
      {
        endpointId: 'mid',
        physicalDeviceId: 'mid',
        label: 'Mid',
        protocol: 'haus-native',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [obs('mid', 'acoustic-end-to-end', 150, 'measured')],
      1500,
    );
    const joinActions = ctrl.addEndpoint(
      {
        endpointId: 'fast',
        physicalDeviceId: 'fast',
        label: 'Fast',
        protocol: 'physical',
        supportsScheduledTimestamps: true,
        supportsHardwareTimestamp: true,
        supportsLossless: true,
      },
      [obs('fast', 'acoustic-end-to-end', 10, 'measured')],
      2000,
    );
    expect(joinActions.find((a) => a.endpointId === 'slow')?.delayChanged).toBe(false);
    expect(joinActions.find((a) => a.endpointId === 'mid')?.delayChanged).toBe(false);
    const fastDelay = joinActions.find((a) => a.endpointId === 'fast')?.compensationDelayMs ?? 0;
    const slowDelay = joinActions.find((a) => a.endpointId === 'slow')?.compensationDelayMs ?? 0;
    expect(fastDelay - slowDelay).toBeCloseTo(390, 1);

    // Leaving slowest endpoint lowers target latency only after hysteresis elapses
    ctrl.removeEndpoint('slow', 3000);
    expect(ctrl.targetLatencyMs()).toBeGreaterThan(400);
    ctrl.recomputeGroupDelays(6000, false);
    expect(ctrl.targetLatencyMs()).toBeLessThan(200);

    // Timeline monotonic progression & failover recovery
    const s1 = timeline.advanceFrames(960);
    const s2 = timeline.advanceFrames(960);
    expect(s2.presentationPtsUs).toBeGreaterThan(s1.presentationPtsUs);
    const rec = timeline.recoverTimeline('leader-failover', s2.captureTimeUs + 50_000, 44_100);
    expect(rec.epoch).toBe(2);
    expect(timeline.currentSampleRate()).toBe(44_100);
  });
});
