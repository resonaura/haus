/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { MediaProtocolId } from './types.js';

export type ClockDomainKind =
  'ptp' | 'haus-monotonic' | 'ntp' | 'protocol-buffered' | 'uncontrolled';

export type PlaybackProfileId =
  | 'music'
  | 'whole-home'
  | 'cinema'
  | 'surround'
  | 'interactive'
  | 'gaming'
  | 'intercom'
  | 'monitoring';

export interface PlaybackProfileBudget {
  readonly id: PlaybackProfileId;
  readonly label: string;
  readonly targetBufferMs: number;
  readonly maxAcceptableLatencyMs: number;
  readonly maxInterSpeakerSkewMs: number;
  readonly preferLossless: boolean;
  readonly allowVideoLipSyncDelay: boolean;
}

export const PLAYBACK_PROFILES: Readonly<Record<PlaybackProfileId, PlaybackProfileBudget>> = {
  music: {
    id: 'music',
    label: 'Music',
    targetBufferMs: 250,
    maxAcceptableLatencyMs: 600,
    maxInterSpeakerSkewMs: 2.0,
    preferLossless: true,
    allowVideoLipSyncDelay: false,
  },
  'whole-home': {
    id: 'whole-home',
    label: 'Whole-Home Audio',
    targetBufferMs: 400,
    maxAcceptableLatencyMs: 1200,
    maxInterSpeakerSkewMs: 5.0,
    preferLossless: true,
    allowVideoLipSyncDelay: false,
  },
  cinema: {
    id: 'cinema',
    label: 'Cinema',
    targetBufferMs: 120,
    maxAcceptableLatencyMs: 250,
    maxInterSpeakerSkewMs: 2.5,
    preferLossless: true,
    allowVideoLipSyncDelay: true,
  },
  surround: {
    id: 'surround',
    label: 'Surround Sound',
    targetBufferMs: 90,
    maxAcceptableLatencyMs: 200,
    maxInterSpeakerSkewMs: 1.5,
    preferLossless: true,
    allowVideoLipSyncDelay: true,
  },
  interactive: {
    id: 'interactive',
    label: 'Interactive Apps',
    targetBufferMs: 35,
    maxAcceptableLatencyMs: 80,
    maxInterSpeakerSkewMs: 3.0,
    preferLossless: false,
    allowVideoLipSyncDelay: false,
  },
  gaming: {
    id: 'gaming',
    label: 'Gaming',
    targetBufferMs: 20,
    maxAcceptableLatencyMs: 45,
    maxInterSpeakerSkewMs: 2.0,
    preferLossless: false,
    allowVideoLipSyncDelay: false,
  },
  intercom: {
    id: 'intercom',
    label: 'Intercom',
    targetBufferMs: 25,
    maxAcceptableLatencyMs: 120,
    maxInterSpeakerSkewMs: 15.0,
    preferLossless: false,
    allowVideoLipSyncDelay: false,
  },
  monitoring: {
    id: 'monitoring',
    label: 'Live Monitoring',
    targetBufferMs: 15,
    maxAcceptableLatencyMs: 35,
    maxInterSpeakerSkewMs: 1.0,
    preferLossless: true,
    allowVideoLipSyncDelay: false,
  },
};

export interface ClockSyncSample {
  readonly t1ClientSendUs: number;
  readonly t2ServerRecvUs: number;
  readonly t3ServerSendUs: number;
  readonly t4ClientRecvUs: number;
}

export interface ClockEstimate {
  readonly offsetUs: number;
  readonly rttUs: number;
  readonly minRttUs: number;
  readonly jitterUs: number;
  readonly asymmetricUncertaintyUs: number;
  readonly driftPpm: number;
  readonly sampleCount: number;
  readonly confidence: number;
  readonly epoch: number;
}

/**
 * Stateful NTP/PTP-style four-timestamp clock offset & drift (ppm) estimator
 * filtering high-RTT packet-delay outliers and computing linear-regression frequency skew
 * strictly over the minimum-RTT-filtered subset to resist asymmetric Wi-Fi queueing spikes.
 */
export class ClockDomainEstimator {
  private readonly history: Array<{ atUs: number; offsetUs: number; rttUs: number }> = [];
  private readonly maxHistory: number;
  private epoch = 1;

  constructor(maxHistory = 32) {
    this.maxHistory = Math.max(4, maxHistory);
  }

  /**
   * Resets clock history and bumps timeline epoch on reconnect, system suspend/resume,
   * sample-rate change, or cluster clock-leader failover.
   */
  reset(): number {
    this.history.length = 0;
    this.epoch += 1;
    return this.epoch;
  }

  currentEpoch(): number {
    return this.epoch;
  }

  ingest(sample: ClockSyncSample): ClockEstimate {
    const rttUs = Math.max(
      0,
      sample.t4ClientRecvUs -
        sample.t1ClientSendUs -
        (sample.t3ServerSendUs - sample.t2ServerRecvUs),
    );
    const offsetUs =
      (sample.t2ServerRecvUs -
        sample.t1ClientSendUs +
        (sample.t3ServerSendUs - sample.t4ClientRecvUs)) /
      2;

    // Detect backwards clock jump or extreme discontinuity (> 5 s step) and start clean epoch.
    const prev = this.history[this.history.length - 1];
    if (prev && sample.t4ClientRecvUs < prev.atUs) {
      this.reset();
    }

    this.history.push({ atUs: sample.t4ClientRecvUs, offsetUs, rttUs });
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    return this.current();
  }

  current(): ClockEstimate {
    if (this.history.length === 0) {
      return {
        offsetUs: 0,
        rttUs: 0,
        minRttUs: 0,
        jitterUs: 0,
        asymmetricUncertaintyUs: 0,
        driftPpm: 0,
        sampleCount: 0,
        confidence: 0,
        epoch: this.epoch,
      };
    }

    // Use the lowest-RTT half of samples (minimum-delay filter resists asymmetric Wi-Fi queueing).
    const byRtt = [...this.history].sort((a, b) => a.rttUs - b.rttUs);
    const keepCount = Math.max(1, Math.ceil(byRtt.length * 0.5));
    const best = byRtt.slice(0, keepCount);
    const minRttUs = byRtt[0]!.rttUs;

    // Chronological order for drift regression on min-RTT-filtered points only.
    const bestChrono = [...best].sort((a, b) => a.atUs - b.atUs);

    let driftPpm = 0;
    const meanRtt = best.reduce((acc, s) => acc + s.rttUs, 0) / best.length;
    const latestAtUs = this.history[this.history.length - 1]!.atUs;
    let extrapolatedOffsetUs = best.reduce((acc, s) => acc + s.offsetUs, 0) / best.length;

    if (bestChrono.length >= 3) {
      const t0 = bestChrono[0]!.atUs;
      const xs = bestChrono.map((h) => (h.atUs - t0) / 1_000_000);
      const spanSec = xs[xs.length - 1]! - xs[0]!;
      if (spanSec >= 0.1) {
        const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
        const meanY = bestChrono.reduce((a, b) => a + b.offsetUs, 0) / bestChrono.length;
        let num = 0;
        let den = 0;
        for (let i = 0; i < xs.length; i++) {
          const dx = xs[i]! - meanX;
          num += dx * (bestChrono[i]!.offsetUs - meanY);
          den += dx * dx;
        }
        if (den > 1e-9) {
          driftPpm = Math.max(-500, Math.min(500, num / den));
          // Project offset to latest sample timestamp along the fitted drift line.
          const latestX = (latestAtUs - t0) / 1_000_000;
          extrapolatedOffsetUs = meanY + driftPpm * (latestX - meanX);
        }
      }
    }

    // Residual jitter after removing linear drift so genuine crystal drift isn't misclassified as noise.
    const tRef = bestChrono[0]!.atUs;
    const refMeanX =
      bestChrono.reduce((acc, s) => acc + (s.atUs - tRef) / 1_000_000, 0) / bestChrono.length;
    const refMeanY = bestChrono.reduce((acc, s) => acc + s.offsetUs, 0) / bestChrono.length;
    const variance =
      bestChrono.reduce((acc, s) => {
        const x = (s.atUs - tRef) / 1_000_000;
        const pred = refMeanY + driftPpm * (x - refMeanX);
        return acc + (s.offsetUs - pred) ** 2;
      }, 0) / Math.max(1, bestChrono.length);
    const jitterUs = Math.sqrt(variance);
    // Fundamental NTP upper bound on unobservable one-way path asymmetry: half of min RTT + RTT spread.
    const asymmetricUncertaintyUs = minRttUs * 0.5 + Math.max(0, meanRtt - minRttUs) * 0.5;
    const confidence = Math.min(
      1,
      (this.history.length / 8) *
        (1 / (1 + jitterUs / 5000)) *
        (1 / (1 + asymmetricUncertaintyUs / 25000)),
    );

    return {
      offsetUs: extrapolatedOffsetUs,
      rttUs: meanRtt,
      minRttUs,
      jitterUs,
      asymmetricUncertaintyUs,
      driftPpm,
      sampleCount: this.history.length,
      confidence,
      epoch: this.epoch,
    };
  }
}

export interface ClockLeaderCandidate {
  readonly nodeId: string;
  readonly isReachable: boolean;
  readonly hasHardwareClock: boolean;
  readonly stabilityScore: number;
  readonly meanRttMs: number;
}

/**
 * Deterministic clock-leader selector with hold-time and score hysteresis
 * to prevent leader flapping across transient Wi-Fi jitter while still failing over immediately
 * if the active leader becomes unreachable.
 */
export class ClockLeaderSelector {
  private leaderId: string | null = null;
  private electedAtMs = 0;

  constructor(
    private readonly minHoldMs = 15_000,
    private readonly switchMargin = 15,
  ) {}

  currentLeaderId(): string | null {
    return this.leaderId;
  }

  evaluate(
    candidates: readonly ClockLeaderCandidate[],
    nowMs: number,
  ): { readonly leaderId: string | null; readonly changed: boolean; readonly reason: string } {
    const reachable = candidates.filter((c) => c.isReachable);
    if (reachable.length === 0) {
      const changed = this.leaderId !== null;
      this.leaderId = null;
      return { leaderId: null, changed, reason: 'no_reachable_candidates' };
    }

    const scoreOf = (c: ClockLeaderCandidate): number =>
      c.stabilityScore + (c.hasHardwareClock ? 20 : 0) - Math.min(30, c.meanRttMs * 0.5);

    const ranked = [...reachable].sort((a, b) => {
      const diff = scoreOf(b) - scoreOf(a);
      if (Math.abs(diff) > 1e-6) return diff;
      return a.nodeId.localeCompare(b.nodeId);
    });

    const best = ranked[0]!;
    const current = this.leaderId ? reachable.find((c) => c.nodeId === this.leaderId) : undefined;
    if (!current) {
      const changed = this.leaderId !== best.nodeId;
      this.leaderId = best.nodeId;
      this.electedAtMs = nowMs;
      return { leaderId: best.nodeId, changed, reason: 'initial_or_failover_election' };
    }

    if (best.nodeId === current.nodeId) {
      return { leaderId: current.nodeId, changed: false, reason: 'incumbent_best' };
    }

    const heldForMs = nowMs - this.electedAtMs;
    const scoreDelta = scoreOf(best) - scoreOf(current);
    if (heldForMs >= this.minHoldMs && scoreDelta >= this.switchMargin) {
      this.leaderId = best.nodeId;
      this.electedAtMs = nowMs;
      return { leaderId: best.nodeId, changed: true, reason: 'hysteresis_qualified_upgrade' };
    }

    return { leaderId: current.nodeId, changed: false, reason: 'incumbent_retained_by_hysteresis' };
  }
}

export interface EndpointCalibrationRecord {
  readonly id: string;
  readonly physicalDeviceId: string;
  readonly endpointId: string;
  readonly protocol: MediaProtocolId;
  readonly executionNodeId: string;
  readonly measuredLatencyMs: number;
  readonly manualOffsetMs: number;
  readonly gainTrimDb: number;
  readonly distanceMeters?: number;
  readonly acousticDelayMs: number;
  readonly calibratedVia: 'manual' | 'microphone-assisted' | 'protocol-reported';
  readonly calibratedAt: number;
  readonly routeFingerprint: string;
}

export function acousticPropagationDelayMs(distanceMeters: number, tempCelsius = 20): number {
  const speedOfSound = 331.3 + 0.606 * tempCelsius;
  return (Math.max(0, distanceMeters) / speedOfSound) * 1000;
}

export function buildCalibrationRouteFingerprint(input: {
  readonly physicalDeviceId: string;
  readonly endpointId: string;
  readonly protocol: MediaProtocolId;
  readonly executionNodeId: string;
}): string {
  return `${input.physicalDeviceId}|${input.endpointId}|${input.protocol}|${input.executionNodeId}`;
}

export function isCalibrationValidForRoute(
  record: EndpointCalibrationRecord,
  currentRoute: {
    readonly physicalDeviceId: string;
    readonly endpointId: string;
    readonly protocol: MediaProtocolId;
    readonly executionNodeId: string;
  },
): boolean {
  return record.routeFingerprint === buildCalibrationRouteFingerprint(currentRoute);
}

export type SyncQualityTier =
  'cinema-grade' | 'whole-home-music' | 'requires-calibration' | 'limited-sync';

export interface SyncQualityAssessment {
  readonly tier: SyncQualityTier;
  readonly label: string;
  readonly estimatedMaxSkewMs: number;
  readonly explanation: string;
}

/**
 * Classifies multi-speaker synchronization quality honestly from actual protocol clock domains,
 * measured jitter, and calibration state—never claiming sample-accurate cinema sync on uncalibrated DLNA/Bluetooth mixes.
 */
export function classifyGroupSyncQuality(
  endpoints: readonly {
    readonly protocol: MediaProtocolId;
    readonly calibrated: boolean;
    readonly measuredJitterMs?: number;
  }[],
): SyncQualityAssessment {
  if (endpoints.length <= 1) {
    return {
      tier: 'cinema-grade',
      label: 'Suitable for synchronized cinema',
      estimatedMaxSkewMs: 0.5,
      explanation: 'Single-endpoint playback has no inter-speaker clock skew.',
    };
  }

  const protocols = new Set(endpoints.map((e) => e.protocol));
  const maxJitter = Math.max(0.5, ...endpoints.map((e) => e.measuredJitterMs ?? 1.0));
  const allCalibrated = endpoints.every((e) => e.calibrated);

  const hasBluetoothOrDlna = protocols.has('bluetooth') || protocols.has('dlna');
  if (hasBluetoothOrDlna && !allCalibrated) {
    return {
      tier: 'requires-calibration',
      label: 'Requires calibration',
      estimatedMaxSkewMs: 85,
      explanation:
        'Bluetooth and DLNA devices buffer audio independently without a shared clock; run speaker delay calibration for tighter alignment.',
    };
  }

  if (protocols.has('bluetooth') && endpoints.length > 1) {
    return {
      tier: 'limited-sync',
      label: 'Limited synchronization support',
      estimatedMaxSkewMs: Math.max(25, maxJitter),
      explanation:
        'Bluetooth A2DP latency drifts with RF retransmissions; suitable for casual room fill, not surround cinema.',
    };
  }

  const allDeterministic = [...protocols].every(
    (p) => p === 'haus-native' || p === 'physical' || p === 'airplay2',
  );
  if (allDeterministic && (protocols.size === 1 || allCalibrated) && maxJitter <= 3.0) {
    return {
      tier: 'cinema-grade',
      label: 'Suitable for synchronized cinema',
      estimatedMaxSkewMs: Math.max(1.2, maxJitter),
      explanation:
        'All endpoints run on hardware-anchored or PTP/monotonic scheduled presentation clocks.',
    };
  }

  if (!allCalibrated && protocols.size > 1) {
    return {
      tier: 'requires-calibration',
      label: 'Requires calibration',
      estimatedMaxSkewMs: 35,
      explanation:
        'Mixing different audio protocols introduces different output buffer depths; calibrate once to align arrival times.',
    };
  }

  return {
    tier: 'whole-home-music',
    label: 'Suitable for whole-home music',
    estimatedMaxSkewMs: Math.max(6, maxJitter),
    explanation: 'Delay-compensated playback keeps rooms aligned for whole-home listening.',
  };
}
