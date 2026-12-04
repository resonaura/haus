/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { PLAYBACK_MODE_POLICIES, type PlaybackModeId } from '@haus/core/media';
import type {
  EndpointRuntimeSnapshotSource,
  SyncEndpointDescriptor,
  EndpointControlAction,
} from './telemetry.js';
export interface EndpointControlState extends EndpointRuntimeSnapshotSource {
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
interface EndpointControlContext {
  readonly endpoints: ReadonlyMap<string, EndpointControlState>;
  readonly resyncThresholdMs: number;
  readonly resyncCooldownMs: number;
  readonly maxCompensationDelayMs: number;
  readonly stepAdjustThresholdMs: number;
  readonly playbackMode: PlaybackModeId;
  readonly targetGroupLatencyMs: number;
  readonly shiftGroupTargetLatency: (
    deltaMs: number,
    endpointId: string,
  ) => readonly EndpointControlAction[];
  readonly deadbandMs: number;
  readonly maxDriftPpm: number;
  readonly kiPpmPerMsSec: number;
  readonly kpPpmPerMs: number;
}
export function stepEndpointControl(
  context: EndpointControlContext,
  endpointId: string,
  observedErrorMs: number,
  dtSec: number,
  nowMs = Date.now(),
): readonly EndpointControlAction[] {
  const st = context.endpoints.get(endpointId);
  if (!st || st.descriptor.disconnected || !Number.isFinite(observedErrorMs)) return [];
  const safeDt = Math.max(0.01, Math.min(2.0, dtSec));

  st.samplesObserved += 1;
  st.lastStepAtMs = nowMs;
  st.lastErrorMs = observedErrorMs;
  const alpha = st.samplesObserved === 1 ? 1 : 1 - Math.exp(-safeDt / 0.5);
  st.smoothedErrorMs = alpha * observedErrorMs + (1 - alpha) * st.smoothedErrorMs;
  const absErr = Math.abs(observedErrorMs);

  if (
    context.endpoints.size > 1 &&
    absErr >= context.resyncThresholdMs &&
    nowMs - st.lastResyncMs >= context.resyncCooldownMs
  ) {
    st.resyncCount += 1;
    st.lastResyncMs = nowMs;
    st.integralErrorMsSec = 0;
    st.driftPpm = 0;
    st.compensationDelayMs = Math.max(
      0,
      Math.min(context.maxCompensationDelayMs, st.compensationDelayMs - observedErrorMs),
    );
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
    context.endpoints.size > 1 &&
    absErr >= context.stepAdjustThresholdMs &&
    nowMs - st.lastStepAtMs >= 0 &&
    nowMs - st.lastStepAdjustmentMs >= 350 &&
    PLAYBACK_MODE_POLICIES[context.playbackMode].allowCrossfadedDelayAdjustment
  ) {
    st.lastStepAdjustmentMs = nowMs;
    st.integralErrorMsSec = 0;
    if (observedErrorMs > 0 && st.compensationDelayMs > 0.5) {
      const drop = Math.min(st.compensationDelayMs, observedErrorMs);
      st.compensationDelayMs = Math.max(0, st.compensationDelayMs - drop);
      const remainingLate = observedErrorMs - drop;
      if (
        remainingLate > 2 &&
        context.targetGroupLatencyMs + remainingLate <= context.maxCompensationDelayMs
      ) {
        return context.shiftGroupTargetLatency(remainingLate, endpointId);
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
      return context.shiftGroupTargetLatency(observedErrorMs, endpointId);
    }
    const added = Math.min(
      context.maxCompensationDelayMs - st.compensationDelayMs,
      -observedErrorMs,
    );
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

  if (context.playbackMode === 'bit-perfect' && context.endpoints.size === 1) {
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

  const effectiveError =
    absErr <= context.deadbandMs
      ? 0
      : observedErrorMs - Math.sign(observedErrorMs) * context.deadbandMs;
  const maxIntegral = context.maxDriftPpm / Math.max(0.05, context.kiPpmPerMsSec);
  const nextIntegral = Math.max(
    -maxIntegral,
    Math.min(maxIntegral, st.integralErrorMsSec + effectiveError * safeDt),
  );
  const rawPpm = context.kpPpmPerMs * effectiveError + context.kiPpmPerMsSec * nextIntegral;
  const clampedPpm = Math.max(-context.maxDriftPpm, Math.min(context.maxDriftPpm, rawPpm));
  if (Math.abs(rawPpm) <= context.maxDriftPpm || Math.sign(effectiveError) !== Math.sign(rawPpm)) {
    st.integralErrorMsSec = nextIntegral;
  }
  const maxSlew = 45 * safeDt;
  const deltaPpm = Math.max(-maxSlew, Math.min(maxSlew, clampedPpm - st.driftPpm));
  st.driftPpm = Math.max(
    -context.maxDriftPpm,
    Math.min(context.maxDriftPpm, st.driftPpm + deltaPpm),
  );

  const atRail =
    Math.abs(st.driftPpm) >= context.maxDriftPpm - 1 && Math.abs(observedErrorMs) > 2.0;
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
