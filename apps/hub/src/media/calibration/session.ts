/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { isTerminal, requireActive, pruneExpired, expireSession, updateSnapshot } from './state.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  isCalibrationTokenFormatValid,
  type CalibrationCaptureMode,
  type CalibrationMicrophoneCapabilities,
  type CalibrationSessionSnapshot,
  type CalibrationSessionStage,
} from '@haus/core/media';
import {
  aggregateCalibrationTrials,
  analyzeAmbientNoise,
  generateCalibrationLogChirp,
  measureAcousticArrivalGccPhat,
  type GccPhatMeasurementResult,
} from '@haus/media';
import {
  buildCalibrationProfilesFromTargets,
  buildInitialSessionSnapshot,
  computeBaselineAwareCalibrationPlan,
  evaluatePostApplyVerification,
  type VerificationArrivalSample,
} from './verify.js';
import type {
  CalibrationSessionCallbacks,
  InternalSession,
  CreateCalibrationSessionInput,
  CreatedCalibrationSession,
  ClaimedCalibrationSession,
} from './types.js';

export type { VerificationArrivalSample };

const MAX_MEASUREMENTS_PER_SESSION = 64;

function sha256(input: string): Buffer {
  return createHash('sha256').update(input, 'utf8').digest();
}

function hashMatches(expected: Buffer | undefined, suppliedToken: string): boolean {
  if (!expected || !isCalibrationTokenFormatValid(suppliedToken)) return false;
  const supplied = sha256(suppliedToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

/**
 * Coordinates cross-device acoustic latency calibration sessions across desktop, mobile app,
 * and mobile browser microphone clients using one-time claimable 256-bit single-session
 * credentials, baseline-aware repeat-calibration math, and automatic verification rollback.
 */
export class CalibrationSessionCoordinator {
  private readonly sessions = new Map<string, InternalSession>();
  private readonly pruneInterval: ReturnType<typeof setInterval>;

  constructor(private readonly callbacks: CalibrationSessionCallbacks = {}) {
    this.pruneInterval = setInterval(() => pruneExpired(this.sessions), 15_000);
    this.pruneInterval.unref();
  }

  dispose(): void {
    clearInterval(this.pruneInterval);
    this.sessions.clear();
  }

  createSession(
    input: CreateCalibrationSessionInput,
    nowMs = Date.now(),
  ): CreatedCalibrationSession {
    pruneExpired(this.sessions, nowMs);
    if (input.targets.length === 0) throw new Error('calibration_requires_at_least_one_speaker');

    const sessionId = `cal_${randomBytes(12).toString('hex')}`;
    const scopedToken = randomBytes(32).toString('base64url');
    const ttlMs = Math.max(30_000, Math.min(15 * 60_000, input.ttlMs ?? 5 * 60_000));

    const baselineMap = new Map<string, number>();
    for (const t of input.targets) {
      const existing = input.baselineCompensationByEndpoint?.get(t.endpointId) ?? 0;
      baselineMap.set(t.endpointId, Math.max(0, Number.isFinite(existing) ? existing : 0));
    }

    const snapshot = buildInitialSessionSnapshot({
      sessionId,
      scopedToken,
      routeId: input.routeId,
      captureMode: input.captureMode,
      listeningPositionId: input.listeningPositionId,
      publicOrigin: input.publicOrigin,
      selfSignedTls: input.selfSignedTls,
      certificateDownloadUrl: input.certificateDownloadUrl,
      targets: input.targets,
      baselineMap,
      ttlMs,
      trialsPerSpeaker: input.trialsPerSpeaker,
      nowMs,
    });

    this.sessions.set(sessionId, {
      snapshot,
      bootstrapTokenHash: sha256(scopedToken),
      claimed: false,
      baselineCompensationByEndpoint: baselineMap,
      totalSubmittedMeasurements: 0,
      trialsByEndpoint: new Map(),
      listeners: new Set(),
    });
    return { snapshot, scopedToken };
  }

  claimParticipant(
    sessionId: string,
    bootstrapToken: string,
    _info?: { readonly clientKind?: string; readonly deviceLabel?: string },
    nowMs = Date.now(),
  ): ClaimedCalibrationSession {
    const entry = requireActive(this.sessions, sessionId, nowMs);
    if (entry.claimed) throw new Error('calibration_session_already_claimed');
    if (!hashMatches(entry.bootstrapTokenHash, bootstrapToken)) {
      throw new Error('invalid_or_expired_calibration_token');
    }
    const participantToken = randomBytes(32).toString('base64url');
    entry.participantTokenHash = sha256(participantToken);
    entry.claimed = true;
    updateSnapshot(entry, { claimed: true, updatedAtMs: nowMs });
    return { participantToken, snapshot: entry.snapshot };
  }

  validateScopedToken(sessionId: string, token: string, nowMs = Date.now()): boolean {
    if (!isCalibrationTokenFormatValid(token)) return false;
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    if (nowMs >= entry.snapshot.expiresAtMs) {
      expireSession(entry, nowMs);
      return false;
    }
    return entry.claimed
      ? hashMatches(entry.participantTokenHash, token)
      : hashMatches(entry.bootstrapTokenHash, token);
  }

  getSnapshot(sessionId: string, nowMs = Date.now()): CalibrationSessionSnapshot | undefined {
    const entry = this.sessions.get(sessionId);
    if (!entry) return undefined;
    if (nowMs >= entry.snapshot.expiresAtMs && !isTerminal(entry.snapshot.stage)) {
      expireSession(entry, nowMs);
    }
    return entry.snapshot;
  }

  subscribe(sessionId: string, listener: (s: CalibrationSessionSnapshot) => void): () => void {
    const entry = this.sessions.get(sessionId);
    if (!entry) return () => undefined;
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }

  connectMicrophone(
    sessionId: string,
    input: {
      readonly micLabel: string;
      readonly captureMode?: CalibrationCaptureMode;
      readonly capabilities: CalibrationMicrophoneCapabilities;
    },
    nowMs = Date.now(),
  ): CalibrationSessionSnapshot {
    const entry = requireActive(this.sessions, sessionId, nowMs);
    updateSnapshot(entry, {
      captureMode: input.captureMode ?? entry.snapshot.captureMode,
      micConnected: true,
      micLabel: input.micLabel,
      micCapabilities: input.capabilities,
      stage: 'ambient-check',
      recordingActive: true,
      updatedAtMs: nowMs,
    });
    return entry.snapshot;
  }

  reportAmbientNoise(
    sessionId: string,
    input: { readonly rmsDbfs: number; readonly acceptable: boolean; readonly reason?: string },
    nowMs = Date.now(),
  ): CalibrationSessionSnapshot {
    const entry = requireActive(this.sessions, sessionId, nowMs);
    updateSnapshot(entry, {
      ambientNoiseDbfs: Number(input.rmsDbfs.toFixed(1)),
      ambientNoiseAcceptable: input.acceptable,
      stage: input.acceptable ? 'speaker-identify' : 'ambient-check',
      errorMessage: input.acceptable
        ? undefined
        : (input.reason ?? 'Ambient noise too loud; retry in a quieter moment.'),
      updatedAtMs: nowMs,
    });
    return entry.snapshot;
  }

  async triggerSpeakerProbe(
    sessionId: string,
    speakerIndex: number,
    nowMs = Date.now(),
  ): Promise<CalibrationSessionSnapshot> {
    const entry = requireActive(this.sessions, sessionId, nowMs);
    const target = entry.snapshot.targets[speakerIndex];
    if (!target) throw new Error('calibration_speaker_index_out_of_range');

    const nextStage: CalibrationSessionStage =
      entry.snapshot.stage === 'verifying' ? 'verifying' : 'measuring';
    const targets = entry.snapshot.targets.map((t, idx) =>
      idx === speakerIndex && nextStage !== 'verifying'
        ? {
            ...t,
            status:
              entry.snapshot.stage === 'speaker-identify'
                ? ('identifying' as const)
                : ('measuring' as const),
          }
        : t,
    );
    updateSnapshot(entry, {
      stage: nextStage,
      activeSpeakerIndex: speakerIndex,
      recordingActive: true,
      targets,
      updatedAtMs: nowMs,
    });

    const chirpPcm = generateCalibrationLogChirp({
      sampleRate: entry.snapshot.chirpSpec.sampleRate,
      durationMs: entry.snapshot.chirpSpec.durationMs,
      startHz: entry.snapshot.chirpSpec.startHz,
      endHz: entry.snapshot.chirpSpec.endHz,
      amplitudeLinear: entry.snapshot.chirpSpec.amplitudeLinear,
    });
    if (this.callbacks.emitCalibrationChirp) {
      await this.callbacks.emitCalibrationChirp({
        sessionId,
        routeId: entry.snapshot.routeId,
        target,
        chirpPcm,
        sampleRate: entry.snapshot.chirpSpec.sampleRate,
      });
    }
    return entry.snapshot;
  }

  recordClientTrialMeasurement(
    sessionId: string,
    input: { readonly endpointId: string; readonly measurement: GccPhatMeasurementResult },
    nowMs = Date.now(),
  ): CalibrationSessionSnapshot {
    const entry = requireActive(this.sessions, sessionId, nowMs);
    if (entry.totalSubmittedMeasurements >= MAX_MEASUREMENTS_PER_SESSION) {
      throw new Error('calibration_submission_limit_exceeded');
    }
    if (input.measurement.clockDomain === 'network-http') {
      throw new Error('network_timestamp_clock_rejected');
    }
    const idx = entry.snapshot.targets.findIndex((t) => t.endpointId === input.endpointId);
    if (idx < 0) throw new Error('calibration_unknown_endpoint');

    entry.totalSubmittedMeasurements += 1;
    const list = entry.trialsByEndpoint.get(input.endpointId) ?? [];
    list.push(input.measurement);
    entry.trialsByEndpoint.set(input.endpointId, list);

    const agg = aggregateCalibrationTrials(list);
    const req = entry.snapshot.chirpSpec.trialsPerSpeaker;
    const done = list.length >= req || (agg.valid && agg.confidence >= 0.85 && list.length >= 2);

    const targets = entry.snapshot.targets.map((t, i) => {
      if (i !== idx) return t;
      if (!done) {
        return {
          ...t,
          status: 'measuring' as const,
          trialsCompleted: list.length,
          snrDb: agg.valid ? agg.meanSnrDb : input.measurement.snrDb,
        };
      }
      if (!agg.valid) {
        return {
          ...t,
          status: 'failed' as const,
          trialsCompleted: list.length,
          confidence: 0,
          snrDb: input.measurement.snrDb,
          errorReason: agg.reason ?? 'unreliable_acoustic_measurement',
        };
      }
      return {
        ...t,
        status: 'measured' as const,
        trialsCompleted: list.length,
        measuredArrivalMs: agg.medianDelayMs,
        confidence: agg.confidence,
        snrDb: agg.meanSnrDb,
        residualJitterMs: agg.residualJitterMs,
        errorReason: undefined,
      };
    });

    const nextPending = targets.findIndex(
      (t) => t.status === 'pending' || t.status === 'measuring',
    );
    updateSnapshot(entry, {
      targets,
      activeSpeakerIndex: nextPending >= 0 ? nextPending : entry.snapshot.activeSpeakerIndex,
      updatedAtMs: nowMs,
    });
    return entry.snapshot;
  }

  analyzeTransientCaptureBuffer(
    sessionId: string,
    input: {
      readonly endpointId: string;
      readonly capturedSamples: Float32Array;
      readonly sampleRate: number;
      readonly ambientOnly?: boolean;
    },
    nowMs = Date.now(),
  ): CalibrationSessionSnapshot {
    const entry = requireActive(this.sessions, sessionId, nowMs);
    try {
      if (input.ambientOnly) {
        const amb = analyzeAmbientNoise(input.capturedSamples);
        return this.reportAmbientNoise(
          sessionId,
          { rmsDbfs: amb.rmsDbfs, acceptable: amb.acceptable, reason: amb.reason },
          nowMs,
        );
      }
      const ref = generateCalibrationLogChirp({
        sampleRate: input.sampleRate,
        durationMs: entry.snapshot.chirpSpec.durationMs,
        startHz: entry.snapshot.chirpSpec.startHz,
        endHz: entry.snapshot.chirpSpec.endHz,
        amplitudeLinear: entry.snapshot.chirpSpec.amplitudeLinear,
      });
      const result = measureAcousticArrivalGccPhat({
        reference: ref,
        captured: input.capturedSamples,
        sampleRate: input.sampleRate,
        micProcessingControlled: entry.snapshot.micCapabilities?.processingControlled,
      });
      return this.recordClientTrialMeasurement(
        sessionId,
        { endpointId: input.endpointId, measurement: result },
        nowMs,
      );
    } finally {
      input.capturedSamples.fill(0);
    }
  }

  async applyComputedCompensation(
    sessionId: string,
    nowMs = Date.now(),
  ): Promise<CalibrationSessionSnapshot> {
    const entry = requireActive(this.sessions, sessionId, nowMs);
    const plan = computeBaselineAwareCalibrationPlan(
      entry.snapshot.targets,
      entry.baselineCompensationByEndpoint,
    );
    if (!plan) {
      updateSnapshot(entry, {
        stage: 'failed',
        recordingActive: false,
        errorMessage: 'No reliable speaker measurements completed.',
        updatedAtMs: nowMs,
      });
      return entry.snapshot;
    }
    entry.preCalibrationSkewMs = plan.preCalibrationSkewMs;
    entry.appliedCompensationByEndpoint = plan.compensationByEndpoint;
    updateSnapshot(entry, {
      stage: 'verifying',
      targets: plan.updatedTargets,
      verificationBeforeSkewMs: plan.preCalibrationSkewMs,
      updatedAtMs: nowMs,
    });
    if (this.callbacks.applyCompensation) {
      await this.callbacks.applyCompensation({
        sessionId,
        routeId: entry.snapshot.routeId,
        compensationByEndpointId: plan.compensationByEndpoint,
      });
    }
    return entry.snapshot;
  }

  async finalizeAndApply(
    sessionId: string,
    options?: {
      readonly verificationArrivals?: readonly VerificationArrivalSample[];
      readonly verificationResidualMs?: number;
      readonly nowMs?: number;
    },
  ): Promise<CalibrationSessionSnapshot> {
    const nowMs = options?.nowMs ?? Date.now();
    const entry = requireActive(this.sessions, sessionId, nowMs);
    if (entry.snapshot.stage !== 'verifying' || !entry.appliedCompensationByEndpoint) {
      const appliedSnap = await this.applyComputedCompensation(sessionId, nowMs);
      if (appliedSnap.stage === 'failed') return appliedSnap;
    }

    const measuredCount = entry.snapshot.targets.filter((t) => t.status === 'measured').length;
    const check = evaluatePostApplyVerification({
      measuredCount,
      preCalibrationSkewMs: entry.preCalibrationSkewMs ?? 0,
      verificationArrivals: options?.verificationArrivals,
      verificationResidualMs: options?.verificationResidualMs,
    });

    if (!check.passed) {
      if (this.callbacks.applyCompensation) {
        await this.callbacks.applyCompensation({
          sessionId,
          routeId: entry.snapshot.routeId,
          compensationByEndpointId: entry.baselineCompensationByEndpoint,
        });
      }
      updateSnapshot(entry, {
        stage: 'failed',
        recordingActive: false,
        verificationResidualMs: check.residualMs,
        verificationPassed: false,
        verificationRolledBack: true,
        errorMessage: check.reason,
        savedProfileIds: [],
        updatedAtMs: nowMs,
      });
      return entry.snapshot;
    }

    const profiles = buildCalibrationProfilesFromTargets({
      targets: entry.snapshot.targets,
      baselineByEndpoint: entry.baselineCompensationByEndpoint,
      listeningPositionId: entry.snapshot.listeningPositionId,
      captureMode: entry.snapshot.captureMode,
      processingControlled: entry.snapshot.micCapabilities?.processingControlled,
      nowMs,
    });
    const savedProfileIds: string[] = [];
    for (const profile of profiles) {
      if (this.callbacks.saveCalibrationProfile)
        await this.callbacks.saveCalibrationProfile(profile);
      savedProfileIds.push(profile.id);
    }

    updateSnapshot(entry, {
      stage: 'completed',
      recordingActive: false,
      verificationResidualMs: check.residualMs,
      verificationPassed: true,
      verificationRolledBack: false,
      savedProfileIds,
      updatedAtMs: nowMs,
    });
    return entry.snapshot;
  }

  cancelSession(
    sessionId: string,
    reason = 'cancelled_by_user',
    nowMs = Date.now(),
  ): CalibrationSessionSnapshot | undefined {
    const entry = this.sessions.get(sessionId);
    if (!entry) return undefined;
    updateSnapshot(entry, {
      stage: 'cancelled',
      recordingActive: false,
      errorMessage: reason,
      updatedAtMs: nowMs,
    });
    return entry.snapshot;
  }
}

export type {
  CalibrationSessionCallbacks,
  CreateCalibrationSessionInput,
  CreatedCalibrationSession,
  ClaimedCalibrationSession,
} from './types.js';
