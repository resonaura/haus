/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  evaluateBitPerfectEligibility,
  PLAYBACK_MODE_POLICIES,
  type BitPerfectEligibilityResult,
  type ExtendedCalibrationProfile,
  type LatencyBudgetReport,
  type MediaProtocolId,
  type PlaybackModeId,
  type SyncUiStatus,
} from '@haus/core/media';
import type { EndpointLatencyAggregate, UnifiedLatencyAggregator } from './latency-model.js';

export interface SyncEndpointDescriptor {
  readonly endpointId: string;
  readonly physicalDeviceId: string;
  readonly label: string;
  readonly protocol: MediaProtocolId;
  readonly supportsScheduledTimestamps: boolean;
  readonly supportsHardwareTimestamp: boolean;
  readonly supportsLossless: boolean;
  readonly manualOffsetMs?: number;
  readonly calibrationProfile?: ExtendedCalibrationProfile;
  readonly disconnected?: boolean;
}

export interface EndpointControlAction {
  readonly endpointId: string;
  readonly physicalDeviceId: string;
  readonly compensationDelayMs: number;
  readonly delayChanged: boolean;
  readonly delayInstant: boolean;
  readonly driftPpm: number;
  readonly resyncTriggered: boolean;
}

export interface EndpointSyncTelemetry {
  readonly endpointId: string;
  readonly physicalDeviceId: string;
  readonly label: string;
  readonly protocol: MediaProtocolId;
  readonly effectiveLatencyMs: number | null;
  readonly latencyKnown: boolean;
  readonly compensationDelayMs: number;
  readonly manualOffsetMs: number;
  readonly totalEffectiveGroupDelayMs: number | null;
  readonly driftPpm: number;
  readonly lastErrorMs: number;
  readonly smoothedErrorMs: number;
  readonly confidence: number;
  readonly measurementSource: string;
  readonly provenance: EndpointLatencyAggregate['provenance'];
  readonly calibrationStatus: 'calibrated' | 'uncalibrated' | 'invalidated';
  readonly resyncCount: number;
  readonly underrunCount: number;
  readonly overrunCount: number;
  readonly status: SyncUiStatus;
  readonly stale: boolean;
  readonly driftSaturated: boolean;
  readonly unknownComponents: readonly string[];
  readonly deduplicatedComponents: readonly string[];
}

export interface GroupSyncTelemetrySnapshot {
  readonly routeId: string;
  readonly playbackMode: PlaybackModeId;
  readonly status: SyncUiStatus;
  readonly statusSummary: string;
  readonly targetGroupLatencyMs: number;
  readonly timelineEpoch: number;
  readonly clockLeaderId: string;
  readonly maxObservedSkewMs: number;
  readonly budgetReport?: LatencyBudgetReport;
  readonly bitPerfect?: BitPerfectEligibilityResult;
  readonly warnings: readonly string[];
  readonly endpoints: readonly EndpointSyncTelemetry[];
  readonly updatedAtMs: number;
}

export interface EndpointRuntimeSnapshotSource {
  readonly descriptor: SyncEndpointDescriptor;
  readonly compensationDelayMs: number;
  readonly driftPpm: number;
  readonly lastErrorMs: number;
  readonly smoothedErrorMs: number;
  readonly resyncCount: number;
  readonly underrunCount: number;
  readonly overrunCount: number;
  readonly samplesObserved: number;
  readonly lastStepAtMs?: number;
  readonly driftSaturated?: boolean;
}

/**
 * Computes strictly truthful group and per-endpoint synchronization telemetry snapshots.
 * Never reports `synchronized` without credible latency/clock evidence and in-bounds skew.
 */
export function buildGroupSyncTelemetrySnapshot(input: {
  readonly routeId: string;
  readonly playbackMode: PlaybackModeId;
  readonly targetGroupLatencyMs: number;
  readonly timelineEpoch: number;
  readonly clockLeaderId: string;
  readonly calibrating: boolean;
  readonly endpoints: ReadonlyMap<string, EndpointRuntimeSnapshotSource>;
  readonly aggregator: UnifiedLatencyAggregator;
  readonly nowMs: number;
  readonly budgetReport?: LatencyBudgetReport;
  readonly observationFreshnessTtlMs?: number;
  readonly dspContext?: {
    readonly dspActive?: boolean;
    readonly resamplingActive?: boolean;
    readonly softwareVolumeActive?: boolean;
  };
}): GroupSyncTelemetrySnapshot {
  const policy = PLAYBACK_MODE_POLICIES[input.playbackMode];
  const warnings: string[] = [];
  const endpointSnapshots: EndpointSyncTelemetry[] = [];
  const freshnessTtlMs = input.observationFreshnessTtlMs ?? 15_000;
  const incompatibleSet = new Set(input.budgetReport?.incompatibleEndpointIds ?? []);

  let anyReconnecting = false;
  let anyBudgetIncompatible = Boolean(input.budgetReport && !input.budgetReport.compatible);
  let anyLimited = false;
  let anyUnknownLatency = false;
  let anyNeedsCalibration = false;
  let anyStillConverging = false;
  let maxObservedSkewMs = 0;

  for (const [id, st] of input.endpoints) {
    const agg = input.aggregator.aggregate(id, input.nowMs);
    const manual = st.descriptor.manualOffsetMs ?? 0;
    const cal = st.descriptor.calibrationProfile;
    const calStatus: EndpointSyncTelemetry['calibrationStatus'] = !cal
      ? 'uncalibrated'
      : cal.invalidatedReason
        ? 'invalidated'
        : 'calibrated';

    const latencyKnown = agg.effectiveLatencyMs !== null && !agg.hasUnknownComponents;
    const allObservationsExpired =
      agg.staleComponents.length > 0 && agg.activeObservations.length === 0;
    const feedbackStale =
      st.samplesObserved > 0 &&
      st.lastStepAtMs !== undefined &&
      input.nowMs - st.lastStepAtMs > freshnessTtlMs;
    const stale = allObservationsExpired || feedbackStale;
    const driftSaturated = Boolean(st.driftSaturated);

    const hasCredibleTiming =
      latencyKnown &&
      !stale &&
      (agg.provenance === 'measured' ||
        agg.provenance === 'reported' ||
        (st.descriptor.supportsScheduledTimestamps && agg.confidence >= 0.65));

    let epStatus: SyncUiStatus;
    if (input.calibrating) {
      epStatus = 'calibrating';
    } else if (st.descriptor.disconnected) {
      epStatus = 'reconnecting';
      anyReconnecting = true;
    } else if (incompatibleSet.has(id)) {
      epStatus = 'incompatible-latency-budget';
      anyBudgetIncompatible = true;
    } else if (stale) {
      epStatus = 'limited-sync';
      anyLimited = true;
      warnings.push(`Timing observations for ${st.descriptor.label} are stale.`);
    } else if (!latencyKnown || calStatus === 'invalidated') {
      epStatus =
        st.descriptor.protocol === 'bluetooth' || st.descriptor.protocol === 'dlna'
          ? 'calibration-recommended'
          : 'unknown-latency';
      if (epStatus === 'calibration-recommended') anyNeedsCalibration = true;
      else anyUnknownLatency = true;
    } else if (!hasCredibleTiming && input.endpoints.size > 1) {
      epStatus =
        st.descriptor.protocol === 'bluetooth' ||
        st.descriptor.protocol === 'dlna' ||
        st.descriptor.protocol === 'cast'
          ? 'calibration-recommended'
          : 'limited-sync';
      anyLimited = true;
    } else if (driftSaturated) {
      epStatus = 'limited-sync';
      anyLimited = true;
      warnings.push(`Clock drift on ${st.descriptor.label} saturated the correction ceiling.`);
    } else if (Math.abs(st.smoothedErrorMs) > policy.targetSkewToleranceMs) {
      epStatus = st.samplesObserved < 4 ? 'synchronizing' : 'limited-sync';
      if (epStatus === 'synchronizing') anyStillConverging = true;
      else anyLimited = true;
    } else {
      epStatus = 'synchronized';
    }

    maxObservedSkewMs = Math.max(maxObservedSkewMs, Math.abs(st.smoothedErrorMs));
    const primarySource =
      agg.activeObservations.find((o) => o.component === 'acoustic-end-to-end')?.source ??
      agg.activeObservations[0]?.source ??
      'unknown';

    endpointSnapshots.push({
      endpointId: id,
      physicalDeviceId: st.descriptor.physicalDeviceId,
      label: st.descriptor.label,
      protocol: st.descriptor.protocol,
      effectiveLatencyMs: agg.effectiveLatencyMs,
      latencyKnown,
      compensationDelayMs: Number(st.compensationDelayMs.toFixed(2)),
      manualOffsetMs: manual,
      totalEffectiveGroupDelayMs:
        agg.effectiveLatencyMs !== null
          ? Number((agg.effectiveLatencyMs + st.compensationDelayMs).toFixed(2))
          : null,
      driftPpm: Number(st.driftPpm.toFixed(2)),
      lastErrorMs: Number(st.lastErrorMs.toFixed(3)),
      smoothedErrorMs: Number(st.smoothedErrorMs.toFixed(3)),
      confidence: stale
        ? Number((agg.confidence * 0.35).toFixed(3))
        : Number(agg.confidence.toFixed(3)),
      measurementSource: primarySource,
      provenance: agg.provenance,
      calibrationStatus: calStatus,
      resyncCount: st.resyncCount,
      underrunCount: st.underrunCount,
      overrunCount: st.overrunCount,
      status: epStatus,
      stale,
      driftSaturated,
      unknownComponents: agg.unknownComponents,
      deduplicatedComponents: agg.deduplicated.map((d) => `${d.component}:${d.reason}`),
    });
  }

  if (input.budgetReport && !input.budgetReport.compatible) {
    warnings.push(
      input.budgetReport.reason ??
        `Group requires ${Math.round(input.budgetReport.requiredGroupLatencyMs)} ms latency, exceeding configured ${input.budgetReport.maxCompensationDelayMs} ms delay buffer.`,
    );
  }
  if (
    input.endpoints.size === 1 &&
    [...input.endpoints.values()][0] &&
    ([...input.endpoints.values()][0]!.descriptor.manualOffsetMs ?? 0) < 0
  ) {
    warnings.push(
      'Negative manual offset on a lone speaker cannot advance live audio before arrival.',
    );
  }

  if (
    policy.warnWhenUnavoidableLatencyMs !== undefined &&
    input.targetGroupLatencyMs > policy.warnWhenUnavoidableLatencyMs
  ) {
    warnings.push(
      `${policy.label} mode target latency (${Math.round(input.targetGroupLatencyMs)} ms) exceeds ${policy.warnWhenUnavoidableLatencyMs} ms due to a high-latency speaker.`,
    );
  }

  let bitPerfect: BitPerfectEligibilityResult | undefined;
  if (policy.requireBitPerfectCheck) {
    const allLossless = [...input.endpoints.values()].every((e) => e.descriptor.supportsLossless);
    const anyDelay = [...input.endpoints.values()].some((e) => e.compensationDelayMs > 0.01);
    const anyDrift = [...input.endpoints.values()].some((e) => Math.abs(e.driftPpm) > 0.1);
    bitPerfect = evaluateBitPerfectEligibility({
      dspActive: Boolean(input.dspContext?.dspActive),
      resamplingActive: Boolean(input.dspContext?.resamplingActive) || anyDrift,
      mixingActive: input.endpoints.size > 1,
      softwareVolumeActive: Boolean(input.dspContext?.softwareVolumeActive),
      compensationDelayMs: anyDelay ? input.targetGroupLatencyMs : 0,
      protocolSupportsLossless: allLossless,
      endpointCount: input.endpoints.size,
    });
    if (!bitPerfect.eligible) {
      warnings.push(`Bit-perfect unavailable: ${bitPerfect.reasons.join(' ')}`);
    }
  }

  let groupStatus: SyncUiStatus;
  let statusSummary: string;
  if (input.calibrating) {
    groupStatus = 'calibrating';
    statusSummary = 'Measuring speaker timing.';
  } else if (anyBudgetIncompatible) {
    groupStatus = 'incompatible-latency-budget';
    statusSummary =
      input.budgetReport?.reason ??
      'A speaker exceeds the configured group latency budget. Increase budget or exclude it.';
  } else if (anyReconnecting) {
    groupStatus = 'reconnecting';
    statusSummary = 'Reconnecting to a speaker in this group.';
  } else if (anyNeedsCalibration) {
    groupStatus = 'calibration-recommended';
    statusSummary = 'Run a quick calibration to align mixed speaker delays.';
  } else if (anyUnknownLatency) {
    groupStatus = 'unknown-latency';
    statusSummary = 'One or more speakers have unknown latency; calibration required.';
  } else if (anyLimited) {
    groupStatus = 'limited-sync';
    statusSummary = 'Synchronized within the timing limits of these speakers.';
  } else if (anyStillConverging || endpointSnapshots.length === 0) {
    groupStatus = 'synchronizing';
    statusSummary =
      endpointSnapshots.length === 0
        ? 'Waiting for active speakers.'
        : 'Aligning speaker playback timing.';
  } else {
    groupStatus = 'synchronized';
    statusSummary =
      endpointSnapshots.length === 1
        ? 'Single speaker active.'
        : `Aligned across ${endpointSnapshots.length} speakers.`;
  }

  return {
    routeId: input.routeId,
    playbackMode: input.playbackMode,
    status: groupStatus,
    statusSummary,
    targetGroupLatencyMs: Number(input.targetGroupLatencyMs.toFixed(2)),
    timelineEpoch: input.timelineEpoch,
    clockLeaderId: input.clockLeaderId,
    maxObservedSkewMs: Number(maxObservedSkewMs.toFixed(3)),
    ...(input.budgetReport ? { budgetReport: input.budgetReport } : {}),
    bitPerfect,
    warnings,
    endpoints: endpointSnapshots,
    updatedAtMs: input.nowMs,
  };
}
