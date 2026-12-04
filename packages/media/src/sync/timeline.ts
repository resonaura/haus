/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  ClockDomainEstimator,
  ClockLeaderSelector,
  type ClockEstimate,
  type ClockLeaderCandidate,
  type ClockSyncSample,
} from '@haus/core/media';

export interface TimelineFrameStamp {
  readonly epoch: number;
  readonly sequence: number;
  readonly samplePosition: number;
  readonly sampleRate: number;
  readonly sourceClockId: string;
  readonly captureTimeUs: number;
  readonly presentationPtsUs: number;
}

export interface TimelineRecoveryEvent {
  readonly epoch: number;
  readonly reason:
    'reconnect' | 'suspend-resume' | 'sample-rate-change' | 'leader-failover' | 'manual';
  readonly atUs: number;
}

/**
 * Monotonic common presentation timeline for a Haus media route.
 * Anchors all packets to monotonically increasing sample positions and presentation timestamps
 * on a single elected master clock domain, and tracks remote endpoint clock domains cleanly
 * across network jitter, suspend/resume, sample-rate transitions, and leader failover.
 */
export class CommonPresentationTimeline {
  private epoch = 1;
  private sequence = 0;
  private samplePosition = 0;
  private sampleRate: number;
  private masterOriginUs: number;
  private targetGroupLatencyUs: number;
  private readonly leaderSelector: ClockLeaderSelector;
  private readonly remoteClocks = new Map<string, ClockDomainEstimator>();
  private readonly recoveryLog: TimelineRecoveryEvent[] = [];

  constructor(options: {
    readonly leaderNodeId: string;
    readonly sampleRate: number;
    readonly startTimeUs?: number;
    readonly targetGroupLatencyMs?: number;
    readonly leaderMinHoldMs?: number;
  }) {
    this.sampleRate = Math.max(8000, Math.round(options.sampleRate));
    this.masterOriginUs =
      options.startTimeUs ?? Math.round(Number(process.hrtime.bigint() / 1000n));
    this.targetGroupLatencyUs = Math.max(0, (options.targetGroupLatencyMs ?? 120) * 1000);
    this.leaderSelector = new ClockLeaderSelector(options.leaderMinHoldMs ?? 15_000, 15);
    this.leaderSelector.evaluate(
      [
        {
          nodeId: options.leaderNodeId,
          isReachable: true,
          hasHardwareClock: true,
          stabilityScore: 100,
          meanRttMs: 0,
        },
      ],
      Math.floor(this.masterOriginUs / 1000),
    );
  }

  currentEpoch(): number {
    return this.epoch;
  }

  currentLeaderId(): string {
    return this.leaderSelector.currentLeaderId() ?? 'local-hub';
  }

  currentSampleRate(): number {
    return this.sampleRate;
  }

  currentSamplePosition(): number {
    return this.samplePosition;
  }

  setTargetGroupLatencyMs(targetMs: number): void {
    this.targetGroupLatencyUs = Math.max(0, Math.round(targetMs * 1000));
  }

  targetGroupLatencyMs(): number {
    return this.targetGroupLatencyUs / 1000;
  }

  /**
   * Stamps the next contiguous source PCM block onto the common presentation timeline.
   */
  advanceFrames(frameCount: number): TimelineFrameStamp {
    const safeFrames = Math.max(0, Math.round(frameCount));
    const offsetUs = (this.samplePosition * 1_000_000) / this.sampleRate;
    const captureTimeUs = this.masterOriginUs + offsetUs;
    const stamp: TimelineFrameStamp = {
      epoch: this.epoch,
      sequence: this.sequence,
      samplePosition: this.samplePosition,
      sampleRate: this.sampleRate,
      sourceClockId: this.currentLeaderId(),
      captureTimeUs,
      presentationPtsUs: captureTimeUs + this.targetGroupLatencyUs,
    };
    this.sequence += 1;
    this.samplePosition += safeFrames;
    return stamp;
  }

  /**
   * Handles a clock discontinuity (reconnect, OS sleep/wake, sample-rate change, or leader failover)
   * without producing negative or wrapped timestamps.
   */
  recoverTimeline(
    reason: TimelineRecoveryEvent['reason'],
    nowUs: number,
    newSampleRate?: number,
  ): TimelineRecoveryEvent {
    this.epoch += 1;
    if (newSampleRate && newSampleRate >= 8000) {
      this.sampleRate = Math.round(newSampleRate);
    }
    this.samplePosition = 0;
    this.masterOriginUs = Math.max(nowUs, this.masterOriginUs + 1);
    for (const est of this.remoteClocks.values()) {
      est.reset();
    }
    const ev: TimelineRecoveryEvent = { epoch: this.epoch, reason, atUs: this.masterOriginUs };
    this.recoveryLog.push(ev);
    if (this.recoveryLog.length > 32) this.recoveryLog.shift();
    return ev;
  }

  evaluateLeader(
    candidates: readonly ClockLeaderCandidate[],
    nowMs: number,
  ): { readonly leaderId: string | null; readonly changed: boolean; readonly reason: string } {
    const result = this.leaderSelector.evaluate(candidates, nowMs);
    if (result.changed && result.leaderId) {
      this.recoverTimeline('leader-failover', nowMs * 1000);
    }
    return result;
  }

  ingestEndpointClockSample(endpointId: string, sample: ClockSyncSample): ClockEstimate {
    let est = this.remoteClocks.get(endpointId);
    if (!est) {
      est = new ClockDomainEstimator(32);
      this.remoteClocks.set(endpointId, est);
    }
    return est.ingest(sample);
  }

  resetEndpointClock(endpointId: string): void {
    this.remoteClocks.get(endpointId)?.reset();
  }

  getEndpointClockEstimate(endpointId: string): ClockEstimate | undefined {
    return this.remoteClocks.get(endpointId)?.current();
  }

  /**
   * Converts a master timeline presentation timestamp into the target endpoint's local clock domain.
   */
  projectMasterPtsToEndpointUs(endpointId: string, masterPtsUs: number): number {
    const est = this.remoteClocks.get(endpointId)?.current();
    if (!est || est.sampleCount === 0) return masterPtsUs;
    // offsetUs = remote - master (per NTP convention t2-t1 + t3-t4 / 2 when client is master)
    return masterPtsUs + est.offsetUs;
  }

  /**
   * Converts an endpoint's local presentation timestamp back into master timeline microseconds.
   */
  projectEndpointPtsToMasterUs(endpointId: string, endpointPtsUs: number): number {
    const est = this.remoteClocks.get(endpointId)?.current();
    if (!est || est.sampleCount === 0) return endpointPtsUs;
    return endpointPtsUs - est.offsetUs;
  }

  recentRecoveries(): readonly TimelineRecoveryEvent[] {
    return this.recoveryLog;
  }
}
