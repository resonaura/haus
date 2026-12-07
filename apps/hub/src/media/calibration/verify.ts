/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  buildExtendedCalibrationKey,
  type CalibrationCaptureMode,
  type CalibrationChirpSpec,
  type CalibrationSessionSnapshot,
  type CalibrationTargetSpeaker,
  type ExtendedCalibrationProfile,
} from '@haus/core/media';
import { computeRelativeAcousticCompensation } from '@haus/media';
import { classifyCalibrationOrigin } from './origin.js';

export function buildInitialSessionSnapshot(input: {
  readonly sessionId: string;
  readonly scopedToken: string;
  readonly routeId?: string;
  readonly captureMode: CalibrationCaptureMode;
  readonly listeningPositionId?: string;
  readonly publicOrigin: string;
  readonly selfSignedTls?: boolean;
  readonly certificateDownloadUrl?: string;
  readonly targets: readonly Omit<CalibrationTargetSpeaker, 'status' | 'trialsCompleted'>[];
  readonly baselineMap: ReadonlyMap<string, number>;
  readonly ttlMs: number;
  readonly trialsPerSpeaker?: number;
  readonly nowMs: number;
}): CalibrationSessionSnapshot {
  const classified = classifyCalibrationOrigin(input.publicOrigin);
  const origin = classified.origin;
  const chirpSpec: CalibrationChirpSpec = {
    kind: 'log-chirp',
    sampleRate: 48_000,
    durationMs: 180,
    startHz: 250,
    endHz: 4500,
    amplitudeLinear: 0.125,
    trialsPerSpeaker: Math.max(1, Math.min(5, input.trialsPerSpeaker ?? 3)),
  };
  return {
    sessionId: input.sessionId,
    routeId: input.routeId,
    listeningPositionId: input.listeningPositionId?.trim() || 'default',
    captureMode: input.captureMode,
    stage: 'waiting-for-mic',
    chirpSpec,
    createdAtMs: input.nowMs,
    expiresAtMs: input.nowMs + input.ttlMs,
    updatedAtMs: input.nowMs,
    micConnected: false,
    recordingActive: false,
    activeSpeakerIndex: 0,
    claimed: false,
    targets: input.targets.map((t) => ({
      ...t,
      status: 'pending',
      trialsCompleted: 0,
      baselineCompensationMs: input.baselineMap.get(t.endpointId) ?? 0,
    })),
    deepLinkUrl: `haus://calibrate?session=${encodeURIComponent(input.sessionId)}&hub=${encodeURIComponent(origin)}&token=${encodeURIComponent(input.scopedToken)}`,
    browserUrl: `${origin}/api/media/calibration/web/${encodeURIComponent(input.sessionId)}#token=${encodeURIComponent(input.scopedToken)}`,
    secureContextRequired: classified.secureContextRequired,
    qrReachableFromPhone: classified.qrReachableFromPhone,
    ...(classified.qrReachabilityReason
      ? { qrReachabilityReason: classified.qrReachabilityReason }
      : {}),
    ...(input.selfSignedTls ? { selfSignedTls: true } : {}),
    ...(input.certificateDownloadUrl
      ? { certificateDownloadUrl: input.certificateDownloadUrl }
      : {}),
    savedProfileIds: [],
  };
}

export interface VerificationArrivalSample {
  readonly endpointId: string;
  readonly arrivalMs: number;
}

export interface ComputedCalibrationPlan {
  readonly preCalibrationSkewMs: number;
  readonly compensationByEndpoint: ReadonlyMap<string, number>;
  readonly updatedTargets: readonly CalibrationTargetSpeaker[];
}

export function computeBaselineAwareCalibrationPlan(
  targets: readonly CalibrationTargetSpeaker[],
  baselineByEndpoint: ReadonlyMap<string, number>,
): ComputedCalibrationPlan | undefined {
  const measured = targets.filter(
    (t) => t.status === 'measured' && t.measuredArrivalMs !== undefined,
  );
  if (measured.length === 0) return undefined;

  const rawArrivals = measured.map((t) => t.measuredArrivalMs!);
  const preCalibrationSkewMs = Number(
    (rawArrivals.length >= 2 ? Math.max(...rawArrivals) - Math.min(...rawArrivals) : 0).toFixed(3),
  );

  // Subtract existing route compensation so re-calibrating an already-aligned or partially
  // compensated group recovers true physical arrival times without doubling or erasing delays.
  const relative = computeRelativeAcousticCompensation(
    measured.map((t) => {
      const baseline = baselineByEndpoint.get(t.endpointId) ?? 0;
      return {
        endpointId: t.endpointId,
        measuredArrivalMs: Math.max(0, t.measuredArrivalMs! - baseline),
        includesAcousticDistance: true,
      };
    }),
  );

  const relByEp = new Map(relative.map((r) => [r.endpointId, r]));
  const compensationByEndpoint = new Map<string, number>();
  const updatedTargets = targets.map((t) => {
    const r = relByEp.get(t.endpointId);
    if (!r) return t;
    compensationByEndpoint.set(t.endpointId, r.compensationDelayMs);
    return {
      ...t,
      measuredRelativeMs: r.relativeArrivalMs,
      computedCompensationDelayMs: r.compensationDelayMs,
    };
  });

  return { preCalibrationSkewMs, compensationByEndpoint, updatedTargets };
}

export function evaluatePostApplyVerification(options: {
  readonly measuredCount: number;
  readonly preCalibrationSkewMs: number;
  readonly verificationArrivals?: readonly VerificationArrivalSample[];
  readonly verificationResidualMs?: number;
}): { readonly passed: boolean; readonly residualMs?: number; readonly reason?: string } {
  let residualMs: number | undefined;
  if (options.verificationArrivals && options.verificationArrivals.length >= 2) {
    const vals = options.verificationArrivals
      .map((a) => a.arrivalMs)
      .filter((n) => Number.isFinite(n));
    if (vals.length >= 2) residualMs = Math.max(...vals) - Math.min(...vals);
  } else if (
    typeof options.verificationResidualMs === 'number' &&
    Number.isFinite(options.verificationResidualMs)
  ) {
    residualMs = Math.abs(options.verificationResidualMs);
  } else if (options.measuredCount <= 1) {
    residualMs = 0;
  }

  if (residualMs === undefined) {
    return {
      passed: false,
      reason: 'Verification measurement missing; previous delays restored.',
    };
  }
  const improved = options.preCalibrationSkewMs <= 5.0 || residualMs < options.preCalibrationSkewMs;
  const passed = residualMs <= 5.0 && improved;
  return {
    passed,
    residualMs: Number(residualMs.toFixed(2)),
    ...(passed
      ? {}
      : {
          reason: `Verification residual ${residualMs.toFixed(2)} ms did not meet alignment target (<= 5.0 ms, before ${options.preCalibrationSkewMs.toFixed(1)} ms); previous delays restored.`,
        }),
  };
}

export function buildCalibrationProfilesFromTargets(options: {
  readonly targets: readonly CalibrationTargetSpeaker[];
  readonly baselineByEndpoint: ReadonlyMap<string, number>;
  readonly listeningPositionId: string;
  readonly captureMode: CalibrationCaptureMode;
  readonly processingControlled?: boolean;
  readonly nowMs: number;
}): readonly ExtendedCalibrationProfile[] {
  const method =
    options.captureMode === 'mobile-browser'
      ? 'acoustic-mobile-browser'
      : options.captureMode === 'mobile-app'
        ? 'acoustic-mobile-app'
        : 'acoustic-desktop-mic';

  const profiles: ExtendedCalibrationProfile[] = [];
  for (const t of options.targets) {
    if (t.status !== 'measured' || t.measuredArrivalMs === undefined) continue;
    const baseline = options.baselineByEndpoint.get(t.endpointId) ?? 0;
    const physicalLatencyMs = Math.max(0, t.measuredArrivalMs - baseline);
    const ctx = {
      physicalDeviceId: t.physicalDeviceId,
      endpointId: t.endpointId,
      protocol: t.protocol,
      hubId: t.hubId,
      audioBackend: t.audioBackend,
      bluetoothProfile: t.bluetoothProfile,
      codec: t.codec,
      sampleRate: t.sampleRate,
      channelLayout: t.channelLayout,
      listeningPositionId: options.listeningPositionId,
    };
    profiles.push({
      ...ctx,
      id: `calprof:${t.physicalDeviceId}:${t.endpointId}:${options.listeningPositionId}`,
      contextKey: buildExtendedCalibrationKey(ctx),
      measuredTotalLatencyMs: Number(physicalLatencyMs.toFixed(3)),
      relativeOffsetMs: t.measuredRelativeMs ?? 0,
      manualOffsetMs: 0,
      includesAcousticDistance: true,
      confidence: t.confidence ?? 0.5,
      snrDb: t.snrDb ?? 0,
      trialCount: t.trialsCompleted,
      residualJitterMs: t.residualJitterMs ?? 0,
      method,
      micProcessingDisabled: options.processingControlled,
      calibratedAt: options.nowMs,
    });
  }
  return profiles;
}
