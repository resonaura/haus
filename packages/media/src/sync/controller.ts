/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { PLAYBACK_MODE_POLICIES, type ClockEstimate, type ClockSyncSample, type LatencyBudgetReport, type LatencyObservation, type PlaybackModeId } from '@haus/core/media';
import { type EndpointLatencyAggregate, UnifiedLatencyAggregator } from './latency-model.js';
import { buildGroupSyncTelemetrySnapshot, type EndpointControlAction, type EndpointRuntimeSnapshotSource, type GroupSyncTelemetrySnapshot, type SyncEndpointDescriptor } from './telemetry.js';
import { CommonPresentationTimeline } from './timeline.js';

export type { EndpointControlAction, EndpointSyncTelemetry, GroupSyncTelemetrySnapshot, SyncEndpointDescriptor } from './telemetry.js';

interface EndpointControlState extends EndpointRuntimeSnapshotSource {
  descriptor: SyncEndpointDescriptor;
  compensationDelayMs: number;
  driftPpm: number;
  integralErrorMsSec: number;
  lastErrorMs: number;
  smoothedErrorMs: number;
  resyncCount: number;
  underrunCount: number;
  overrunCount: number;
  lastStepAdjustmentMs: number;
  lastResyncMs: number;
  joinedAtMs: number;
  samplesObserved: number;
  lastStepAtMs?: number;
  driftSaturatedSinceMs?: number;
  driftSaturated: boolean;
}

export interface AdaptiveSyncControllerOptions {
  readonly routeId: string;
  readonly leaderNodeId: string;
  readonly sampleRate?: number;
  readonly playbackMode?: PlaybackModeId;
  readonly maxCompensationDelayMs?: number;
  readonly kpPpmPerMs?: number;
  readonly kiPpmPerMsSec?: number;
  readonly maxDriftPpm?: number;
  readonly deadbandMs?: number;
  readonly stepAdjustThresholdMs?: number;
  readonly resyncThresholdMs?: number;
  readonly resyncCooldownMs?: number;
  readonly targetLowerHysteresisMs?: number;
}

/**
 * Closed-loop adaptive multi-endpoint synchronization controller.
 * Computes heterogeneous target group latency, steers per-endpoint compensation delay
 * (feeding native C++ `SmoothDelayLine`) and bounded PI/PLL clock-drift correction
 * (feeding native C++ `PolyphaseFirResampler`), handles dynamic join/leave and failover,
 * and reports strictly honest synchronization status backed by measured evidence.
 */
export class AdaptiveLatencySyncController {
  readonly aggregator = new UnifiedLatencyAggregator();
  readonly timeline: CommonPresentationTimeline;

  private readonly routeId: string;
  private playbackMode: PlaybackModeId;
  private maxCompensationDelayMs: number;
  private readonly kpPpmPerMs: number;
  private readonly kiPpmPerMsSec: number;
  private readonly maxDriftPpm: number;
  private readonly deadbandMs: number;
  private readonly stepAdjustThresholdMs: number;
  private readonly resyncThresholdMs: number;
  private readonly resyncCooldownMs: number;
  private readonly targetLowerHysteresisMs: number;

  private readonly endpoints = new Map<string, EndpointControlState>();
  private targetGroupLatencyMs = 0;
  private targetLowerEligibleSinceMs: number | null = null;
  private calibrating = false;
  private latestBudgetReport?: LatencyBudgetReport;

  constructor(options: AdaptiveSyncControllerOptions) {
    this.routeId = options.routeId;
    this.playbackMode = options.playbackMode ?? 'automatic';
    this.maxCompensationDelayMs = Math.max(500, Math.min(10_000, options.maxCompensationDelayMs ?? 4000));
    // Critically damped PI defaults (zeta ~= 0.79 for plant d(errMs)/dt = -1e-3 * driftPpm):
    // eliminates underdamped ringing across irregular feedback intervals while keeping pitch shifts inaudible.
    this.kpPpmPerMs = options.kpPpmPerMs ?? 55;
    this.kiPpmPerMsSec = options.kiPpmPerMsSec ?? 1.2;
    this.maxDriftPpm = Math.max(20, Math.min(400, options.maxDriftPpm ?? 250));
    this.deadbandMs = Math.max(0.05, options.deadbandMs ?? 0.25);
    this.stepAdjustThresholdMs = Math.max(4, options.stepAdjustThresholdMs ?? 12);
    this.resyncThresholdMs = Math.max(250, options.resyncThresholdMs ?? 3500);
    this.resyncCooldownMs = Math.max(500, options.resyncCooldownMs ?? 2000);
    this.targetLowerHysteresisMs = Math.max(500, options.targetLowerHysteresisMs ?? 3000);

    this.timeline = new CommonPresentationTimeline({
      leaderNodeId: options.leaderNodeId,
      sampleRate: options.sampleRate ?? 48000,
      targetGroupLatencyMs: PLAYBACK_MODE_POLICIES[this.playbackMode].safetyHeadroomMs,
    });
  }

  setPlaybackMode(mode: PlaybackModeId, nowMs = Date.now()): readonly EndpointControlAction[] {
    this.playbackMode = mode;
    return this.recomputeGroupDelays(nowMs, false);
  }

  setMaxCompensationDelayMs(nextMaxMs: number, nowMs = Date.now()): readonly EndpointControlAction[] {
    this.maxCompensationDelayMs = Math.max(500, Math.min(10_000, Math.round(nextMaxMs)));
    return this.recomputeGroupDelays(nowMs, false);
  }

  getMaxCompensationDelayMs(): number {
    return this.maxCompensationDelayMs;
  }
  getLatencyBudgetReport(): LatencyBudgetReport | undefined {
    return this.latestBudgetReport;
  }
  getPlaybackMode(): PlaybackModeId {
    return this.playbackMode;
  }
  setCalibrating(active: boolean): void {
    this.calibrating = active;
  }

  setManualOffsetMs(endpointId: string, manualOffsetMs: number, nowMs = Date.now()): readonly EndpointControlAction[] {
    const st = this.endpoints.get(endpointId);
    if (!st) return [];
    st.descriptor = {
      ...st.descriptor,
      manualOffsetMs: Math.max(-500, Math.min(500, manualOffsetMs)),
    };
    return this.recomputeGroupDelays(nowMs, false);
  }

  recordLatency(observation: LatencyObservation): void {
    this.aggregator.record(observation);
  }

  ingestClockSample(endpointId: string, sample: ClockSyncSample): ClockEstimate {
    return this.timeline.ingestEndpointClockSample(endpointId, sample);
  }

  addEndpoint(descriptor: SyncEndpointDescriptor, initialObservations: readonly LatencyObservation[] = [], nowMs = Date.now()): readonly EndpointControlAction[] {
    this.aggregator.recordMany(initialObservations);
    const existing = this.endpoints.get(descriptor.endpointId);
    if (existing) {
      existing.descriptor = descriptor;
      return this.recomputeGroupDelays(nowMs, false);
    }

    this.endpoints.set(descriptor.endpointId, {
      descriptor,
      compensationDelayMs: 0,
      driftPpm: 0,
      integralErrorMsSec: 0,
      lastErrorMs: 0,
      smoothedErrorMs: 0,
      resyncCount: 0,
      underrunCount: 0,
      overrunCount: 0,
      lastStepAdjustmentMs: 0,
      lastResyncMs: 0,
      joinedAtMs: nowMs,
      samplesObserved: 0,
      driftSaturated: false,
    });

    const actions = this.recomputeGroupDelays(nowMs, this.endpoints.size === 1);
    return actions.map((a) => (a.endpointId === descriptor.endpointId ? { ...a, delayInstant: true } : a));
  }

  removeEndpoint(endpointId: string, nowMs = Date.now()): readonly EndpointControlAction[] {
    this.endpoints.delete(endpointId);
    this.aggregator.clearEndpoint(endpointId);
    this.targetLowerEligibleSinceMs = nowMs;
    return this.recomputeGroupDelays(nowMs, false);
  }

  markEndpointConnectionState(endpointId: string, disconnected: boolean, nowMs = Date.now()): void {
    const st = this.endpoints.get(endpointId);
    if (!st) return;
    st.descriptor = { ...st.descriptor, disconnected };
    if (!disconnected) {
      this.timeline.resetEndpointClock(endpointId);
      st.integralErrorMsSec = 0;
      st.driftPpm = 0;
      st.lastStepAdjustmentMs = nowMs;
    }
  }

  recordBufferEvent(endpointId: string, kind: 'underrun' | 'overrun'): void {
    const st = this.endpoints.get(endpointId);
    if (!st) return;
    if (kind === 'underrun') st.underrunCount += 1;
    else st.overrunCount += 1;
  }

  recomputeGroupDelays(nowMs = Date.now(), instant = false, forceExact = true): readonly EndpointControlAction[] {
    const policy = PLAYBACK_MODE_POLICIES[this.playbackMode];
    const aggregates = new Map<string, EndpointLatencyAggregate>();
    let maxKnownLatencyMs = 0;
    let minKnownLatencyMs = Number.POSITIVE_INFINITY;
    let knownCount = 0;
    let minManualOffsetMs = 0;

    for (const [id, st] of this.endpoints) {
      if (st.descriptor.disconnected) continue;
      const agg = this.aggregator.aggregate(id, nowMs);
      aggregates.set(id, agg);
      const manual = st.descriptor.manualOffsetMs ?? 0;
      if (manual < minManualOffsetMs) minManualOffsetMs = manual;
      if (agg.effectiveLatencyMs !== null) {
        knownCount += 1;
        maxKnownLatencyMs = Math.max(maxKnownLatencyMs, agg.effectiveLatencyMs);
        minKnownLatencyMs = Math.min(minKnownLatencyMs, agg.effectiveLatencyMs);
      }
    }

    const isSingle = this.endpoints.size <= 1;
    const manualGroupShiftMs = isSingle ? 0 : -minManualOffsetMs;
    const headroomMs = isSingle ? 0 : policy.safetyHeadroomMs;
    const requiredGroupLatencyMs = knownCount === 0 ? headroomMs + manualGroupShiftMs : maxKnownLatencyMs + headroomMs + manualGroupShiftMs;

    const incompatibleEndpointIds: string[] = [];
    if (requiredGroupLatencyMs > this.maxCompensationDelayMs) {
      for (const [id, agg] of aggregates) {
        if (agg.effectiveLatencyMs !== null && agg.effectiveLatencyMs + policy.safetyHeadroomMs + manualGroupShiftMs > this.maxCompensationDelayMs) {
          incompatibleEndpointIds.push(id);
        }
      }
    }
    const spreadExceedsBuffer = knownCount > 1 && maxKnownLatencyMs - minKnownLatencyMs + manualGroupShiftMs > this.maxCompensationDelayMs;
    const budgetCompatible = incompatibleEndpointIds.length === 0 && !spreadExceedsBuffer;
    const suggestedBudgetMs = !budgetCompatible && requiredGroupLatencyMs <= 10_000 ? Math.ceil(requiredGroupLatencyMs / 250) * 250 : undefined;
    this.latestBudgetReport = {
      compatible: budgetCompatible,
      requiredGroupLatencyMs: Number(requiredGroupLatencyMs.toFixed(2)),
      maxCompensationDelayMs: this.maxCompensationDelayMs,
      maxAllowedGroupLatencyMs: policy.maxAcceptableGroupLatencyMs,
      incompatibleEndpointIds,
      suggestedExcludeIds: incompatibleEndpointIds,
      canIncreaseBudget: suggestedBudgetMs !== undefined,
      ...(suggestedBudgetMs !== undefined ? { suggestedBudgetMs } : {}),
      ...(!budgetCompatible
        ? {
            reason: `Required group latency (${Math.round(requiredGroupLatencyMs)} ms) exceeds configured ${this.maxCompensationDelayMs} ms compensation buffer.`,
          }
        : {}),
    };

    const desiredTargetMs = Math.min(this.maxCompensationDelayMs, requiredGroupLatencyMs);

    if (this.targetGroupLatencyMs === 0 || desiredTargetMs >= this.targetGroupLatencyMs) {
      this.targetGroupLatencyMs = desiredTargetMs;
      this.targetLowerEligibleSinceMs = null;
    } else if (this.targetGroupLatencyMs - desiredTargetMs > 5) {
      if (this.targetLowerEligibleSinceMs === null) {
        this.targetLowerEligibleSinceMs = nowMs;
      } else if (nowMs - this.targetLowerEligibleSinceMs >= this.targetLowerHysteresisMs) {
        this.targetGroupLatencyMs = desiredTargetMs;
        this.targetLowerEligibleSinceMs = null;
      }
    }

    this.timeline.setTargetGroupLatencyMs(this.targetGroupLatencyMs);
    const actions: EndpointControlAction[] = [];

    for (const [id, st] of this.endpoints) {
      if (st.descriptor.disconnected) continue;
      const agg = aggregates.get(id) ?? this.aggregator.aggregate(id, nowMs);
      const manual = st.descriptor.manualOffsetMs ?? 0;
      // Group-relative manual shift so negative offsets delay other speakers instead of clamping to 0.
      const relativeManual = this.endpoints.size > 1 ? manual - minManualOffsetMs : Math.max(0, manual);
      let desiredDelayMs: number;
      if (agg.effectiveLatencyMs === null || this.endpoints.size === 1) {
        desiredDelayMs = Math.max(0, Math.min(this.maxCompensationDelayMs, relativeManual));
      } else {
        desiredDelayMs = Math.max(0, Math.min(this.maxCompensationDelayMs, this.targetGroupLatencyMs - manualGroupShiftMs - agg.effectiveLatencyMs + relativeManual));
      }
      const threshold = forceExact || instant ? 0.05 : Math.max(4, this.stepAdjustThresholdMs);
      const delayChanged = Math.abs(desiredDelayMs - st.compensationDelayMs) >= threshold;
      if (delayChanged) st.compensationDelayMs = desiredDelayMs;
      actions.push({
        endpointId: id,
        physicalDeviceId: st.descriptor.physicalDeviceId,
        compensationDelayMs: st.compensationDelayMs,
        delayChanged,
        delayInstant: instant,
        driftPpm: st.driftPpm,
        resyncTriggered: false,
      });
    }
    return actions;
  }

  stepEndpointControl(endpointId: string, observedErrorMs: number, dtSec: number, nowMs = Date.now()): readonly EndpointControlAction[] {
    const st = this.endpoints.get(endpointId);
    if (!st || st.descriptor.disconnected || !Number.isFinite(observedErrorMs)) return [];
    const safeDt = Math.max(0.01, Math.min(2.0, dtSec));

    st.samplesObserved += 1;
    st.lastStepAtMs = nowMs;
    st.lastErrorMs = observedErrorMs;
    const alpha = st.samplesObserved === 1 ? 1 : 1 - Math.exp(-safeDt / 0.5);
    st.smoothedErrorMs = alpha * observedErrorMs + (1 - alpha) * st.smoothedErrorMs;
    const absErr = Math.abs(observedErrorMs);

    if (this.endpoints.size > 1 && absErr >= this.resyncThresholdMs && nowMs - st.lastResyncMs >= this.resyncCooldownMs) {
      st.resyncCount += 1;
      st.lastResyncMs = nowMs;
      st.integralErrorMsSec = 0;
      st.driftPpm = 0;
      st.compensationDelayMs = Math.max(0, Math.min(this.maxCompensationDelayMs, st.compensationDelayMs - observedErrorMs));
      return [
        {
          endpointId,
          physicalDeviceId: st.descriptor.physicalDeviceId,
          compensationDelayMs: st.compensationDelayMs,
          delayChanged: true,
          delayInstant: false,
          driftPpm: 0,
          resyncTriggered: true,
        },
      ];
    }

    if (
      this.endpoints.size > 1 &&
      absErr >= this.stepAdjustThresholdMs &&
      nowMs - st.lastStepAtMs >= 0 &&
      nowMs - st.lastStepAdjustmentMs >= 350 &&
      PLAYBACK_MODE_POLICIES[this.playbackMode].allowCrossfadedDelayAdjustment
    ) {
      st.lastStepAdjustmentMs = nowMs;
      st.integralErrorMsSec = 0;
      if (observedErrorMs > 0 && st.compensationDelayMs > 0.5) {
        const drop = Math.min(st.compensationDelayMs, observedErrorMs);
        st.compensationDelayMs = Math.max(0, st.compensationDelayMs - drop);
        const remainingLate = observedErrorMs - drop;
        if (remainingLate > 2 && this.targetGroupLatencyMs + remainingLate <= this.maxCompensationDelayMs) {
          return this.shiftGroupTargetLatency(remainingLate, endpointId);
        }
        return [
          {
            endpointId,
            physicalDeviceId: st.descriptor.physicalDeviceId,
            compensationDelayMs: st.compensationDelayMs,
            delayChanged: true,
            delayInstant: false,
            driftPpm: st.driftPpm,
            resyncTriggered: false,
          },
        ];
      }
      if (observedErrorMs > 0 && st.compensationDelayMs <= 0.5) {
        return this.shiftGroupTargetLatency(observedErrorMs, endpointId);
      }
      const added = Math.min(this.maxCompensationDelayMs - st.compensationDelayMs, -observedErrorMs);
      st.compensationDelayMs += Math.max(0, added);
      return [
        {
          endpointId,
          physicalDeviceId: st.descriptor.physicalDeviceId,
          compensationDelayMs: st.compensationDelayMs,
          delayChanged: added > 0.05,
          delayInstant: false,
          driftPpm: st.driftPpm,
          resyncTriggered: false,
        },
      ];
    }

    if (this.playbackMode === 'bit-perfect' && this.endpoints.size === 1) {
      st.driftPpm = 0;
      return [
        {
          endpointId,
          physicalDeviceId: st.descriptor.physicalDeviceId,
          compensationDelayMs: st.compensationDelayMs,
          delayChanged: false,
          delayInstant: false,
          driftPpm: 0,
          resyncTriggered: false,
        },
      ];
    }

    const effectiveError = absErr <= this.deadbandMs ? 0 : observedErrorMs - Math.sign(observedErrorMs) * this.deadbandMs;
    const maxIntegral = this.maxDriftPpm / Math.max(0.05, this.kiPpmPerMsSec);
    const nextIntegral = Math.max(-maxIntegral, Math.min(maxIntegral, st.integralErrorMsSec + effectiveError * safeDt));
    const rawPpm = this.kpPpmPerMs * effectiveError + this.kiPpmPerMsSec * nextIntegral;
    const clampedPpm = Math.max(-this.maxDriftPpm, Math.min(this.maxDriftPpm, rawPpm));
    if (Math.abs(rawPpm) <= this.maxDriftPpm || Math.sign(effectiveError) !== Math.sign(rawPpm)) {
      st.integralErrorMsSec = nextIntegral;
    }
    const maxSlew = 45 * safeDt;
    const deltaPpm = Math.max(-maxSlew, Math.min(maxSlew, clampedPpm - st.driftPpm));
    st.driftPpm = Math.max(-this.maxDriftPpm, Math.min(this.maxDriftPpm, st.driftPpm + deltaPpm));

    const atRail = Math.abs(st.driftPpm) >= this.maxDriftPpm - 1 && Math.abs(observedErrorMs) > 2.0;
    if (atRail) {
      if (st.driftSaturatedSinceMs === undefined) st.driftSaturatedSinceMs = nowMs;
      if (nowMs - st.driftSaturatedSinceMs >= 4000) st.driftSaturated = true;
    } else {
      st.driftSaturatedSinceMs = undefined;
      st.driftSaturated = false;
    }

    return [
      {
        endpointId,
        physicalDeviceId: st.descriptor.physicalDeviceId,
        compensationDelayMs: st.compensationDelayMs,
        delayChanged: false,
        delayInstant: false,
        driftPpm: st.driftPpm,
        resyncTriggered: false,
      },
    ];
  }

  private shiftGroupTargetLatency(deltaMs: number, slowestEndpointId: string): readonly EndpointControlAction[] {
    const safeDelta = Math.max(0, Math.min(this.maxCompensationDelayMs - this.targetGroupLatencyMs, deltaMs));
    if (safeDelta <= 0.1) return [];
    this.targetGroupLatencyMs += safeDelta;
    this.timeline.setTargetGroupLatencyMs(this.targetGroupLatencyMs);
    const actions: EndpointControlAction[] = [];
    for (const [id, other] of this.endpoints) {
      if (other.descriptor.disconnected) continue;
      if (id !== slowestEndpointId) {
        other.compensationDelayMs = Math.min(this.maxCompensationDelayMs, other.compensationDelayMs + safeDelta);
      }
      actions.push({
        endpointId: id,
        physicalDeviceId: other.descriptor.physicalDeviceId,
        compensationDelayMs: other.compensationDelayMs,
        delayChanged: id !== slowestEndpointId,
        delayInstant: false,
        driftPpm: other.driftPpm,
        resyncTriggered: false,
      });
    }
    return actions;
  }

  getEndpointDelayMs(endpointId: string): number {
    return this.endpoints.get(endpointId)?.compensationDelayMs ?? 0;
  }
  getEndpointDriftPpm(endpointId: string): number {
    return this.endpoints.get(endpointId)?.driftPpm ?? 0;
  }
  targetLatencyMs(): number {
    return this.targetGroupLatencyMs;
  }

  snapshot(
    nowMs = Date.now(),
    dspContext?: {
      readonly dspActive?: boolean;
      readonly resamplingActive?: boolean;
      readonly softwareVolumeActive?: boolean;
    },
  ): GroupSyncTelemetrySnapshot {
    return buildGroupSyncTelemetrySnapshot({
      routeId: this.routeId,
      playbackMode: this.playbackMode,
      targetGroupLatencyMs: this.targetGroupLatencyMs,
      timelineEpoch: this.timeline.currentEpoch(),
      clockLeaderId: this.timeline.currentLeaderId(),
      calibrating: this.calibrating,
      endpoints: this.endpoints,
      aggregator: this.aggregator,
      nowMs,
      budgetReport: this.latestBudgetReport,
      dspContext,
    });
  }
}
