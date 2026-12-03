/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  MEDIA_PROTOCOL_CAPABILITIES,
  type ClockEstimate,
  type ClockSyncSample,
  type EndpointCalibrationRecord,
  type ExtendedCalibrationProfile,
  type LatencyObservation,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type PlaybackModeId,
} from '@haus/core/media';
import {
  AdaptiveLatencySyncController,
  type EndpointControlAction,
  type GroupSyncTelemetrySnapshot,
} from '@haus/media';
import type { NativeRouteDspPipeline } from './native-route-pipeline.js';
import {
  buildCalibratedEndpointLatenciesMap,
  clockDomainForProtocol,
  isLosslessProtocol,
} from './sync/calibrations.js';
import type { SinkTimingFeedbackEvent } from './sync/feedback.js';

export { buildCalibratedEndpointLatenciesMap };

export interface RouteSyncFeedbackStats {
  readonly totalFeedbackEvents: number;
  readonly driverObservationsConsumed: number;
  readonly byDevice: Readonly<Record<string, number>>;
}

/**
 * Coordinates live closed-loop synchronization (`AdaptiveLatencySyncController`) for an active
 * production Hub route and pushes compensation delay + drift adjustments directly into
 * `NativeRouteDspPipeline` (`SmoothDelayLine` + `PolyphaseFirResampler`).
 */
export class HubRouteSyncManager {
  readonly controller: AdaptiveLatencySyncController;
  private readonly deviceByEndpoint = new Map<string, string>();
  private readonly endpointByDevice = new Map<string, string>();
  private readonly lastClockByEndpoint = new Map<string, ClockEstimate>();
  private readonly lastFeedbackAtByEndpoint = new Map<string, number>();
  private readonly feedbackCountByDevice = new Map<string, number>();
  private readonly lastUnderrunsByDevice = new Map<string, number>();
  private readonly lastOverrunsByDevice = new Map<string, number>();
  private readonly lastEmittedPtsUsByDevice = new Map<string, number>();
  private readonly smoothedPositionLagMsByDevice = new Map<string, number>();
  private readonly lastAppliedPositionLagMsByDevice = new Map<string, number>();
  private routeOriginHubUs: number | null = null;
  private totalFeedbackEvents = 0;
  private driverObservationsConsumed = 0;
  private readonly nativePipeline?: NativeRouteDspPipeline;

  constructor(input: {
    readonly routeId: string;
    readonly coordinatorHubId: string;
    readonly targets: readonly PhysicalMediaDevice[];
    readonly playbackMode?: PlaybackModeId;
    readonly sampleRate?: number;
    readonly calibrations?: Readonly<Record<string, EndpointCalibrationRecord>>;
    readonly extendedCalibrations?: Readonly<Record<string, ExtendedCalibrationProfile>>;
    readonly nativePipeline?: NativeRouteDspPipeline;
  }) {
    this.nativePipeline = input.nativePipeline;
    this.controller = new AdaptiveLatencySyncController({
      routeId: input.routeId,
      leaderNodeId: input.coordinatorHubId,
      sampleRate: input.sampleRate ?? 48_000,
      playbackMode: input.playbackMode ?? 'automatic',
    });

    const nowMs = Date.now();
    const legacyList = Object.values(input.calibrations ?? {});
    const extList = Object.values(input.extendedCalibrations ?? {});

    for (const dev of input.targets) {
      const ep =
        dev.endpoints.find((e) => e.protocol === dev.preferredProtocol) ?? dev.endpoints[0];
      const protocol: MediaProtocolId = ep?.protocol ?? dev.preferredProtocol ?? 'haus-native';
      const caps =
        MEDIA_PROTOCOL_CAPABILITIES[protocol] ?? MEDIA_PROTOCOL_CAPABILITIES['haus-native'];
      const endpointId = ep?.endpointId ?? `${dev.id}:default`;
      this.deviceByEndpoint.set(endpointId, dev.id);
      this.endpointByDevice.set(dev.id, endpointId);

      const extCal = extList.find(
        (c) => c.physicalDeviceId === dev.id && c.protocol === protocol && !c.invalidatedReason,
      );
      const legacyCal = legacyList.find(
        (c) => c.physicalDeviceId === dev.id && c.protocol === protocol,
      );

      const observations: LatencyObservation[] = [];
      if (extCal) {
        observations.push({
          id: `cal:${endpointId}:e2e`,
          endpointId,
          component: 'acoustic-end-to-end',
          valueMs: extCal.measuredTotalLatencyMs,
          uncertaintyMs: Math.max(1.5, extCal.residualJitterMs * 2),
          source: extCal.method,
          provenance: 'measured',
          clockDomain: clockDomainForProtocol(protocol),
          observedAtMs: nowMs,
          validityMs: 24 * 60 * 60_000,
          transport: protocol,
          alreadyIncludesAcousticDistance: extCal.includesAcousticDistance,
        });
      } else if (legacyCal && legacyCal.measuredLatencyMs > 0) {
        const acousticDelayMs =
          typeof legacyCal.acousticDelayMs === 'number' &&
          Number.isFinite(legacyCal.acousticDelayMs)
            ? legacyCal.acousticDelayMs
            : 0;
        observations.push({
          id: `cal:${endpointId}:legacy`,
          endpointId,
          component: 'acoustic-end-to-end',
          valueMs: legacyCal.measuredLatencyMs + acousticDelayMs,
          uncertaintyMs: 5.0,
          source: legacyCal.calibratedVia ?? 'legacy-calibration',
          provenance: 'measured',
          clockDomain: clockDomainForProtocol(protocol),
          observedAtMs: nowMs,
          validityMs: 24 * 60 * 60_000,
          transport: protocol,
          alreadyIncludesAcousticDistance: acousticDelayMs > 0,
        });
      } else if (protocol === 'bluetooth' || protocol === 'dlna') {
        // Honest unknown latency for uncalibrated Bluetooth / DLNA — never silently treated as 0.
        observations.push({
          id: `unknown:${endpointId}:transport`,
          endpointId,
          component: protocol === 'bluetooth' ? 'bluetooth-transport' : 'receiver-prebuffer',
          valueMs: null,
          uncertaintyMs: Number.POSITIVE_INFINITY,
          source: 'uncalibrated-opaque-protocol',
          provenance: 'unknown',
          clockDomain: 'uncontrolled',
          observedAtMs: nowMs,
          validityMs: 60_000,
          transport: protocol,
        });
      } else {
        observations.push({
          id: `prior:${endpointId}:protocol`,
          endpointId,
          component: 'receiver-prebuffer',
          valueMs: caps.typicalLatencyMs,
          uncertaintyMs: protocol === 'haus-native' || protocol === 'physical' ? 4 : 30,
          source: `protocol-cap:${protocol}`,
          provenance:
            protocol === 'haus-native' || protocol === 'physical' ? 'reported' : 'inferred',
          clockDomain: clockDomainForProtocol(protocol),
          observedAtMs: nowMs,
          validityMs: 60_000,
          transport: protocol,
        });
      }

      this.controller.addEndpoint(
        {
          endpointId,
          physicalDeviceId: dev.id,
          label: dev.name,
          protocol,
          supportsScheduledTimestamps:
            protocol === 'haus-native' || protocol === 'physical' || protocol === 'airplay2',
          supportsHardwareTimestamp: protocol === 'physical' || protocol === 'haus-native',
          supportsLossless: isLosslessProtocol(protocol),
          manualOffsetMs: extCal?.manualOffsetMs ?? legacyCal?.manualOffsetMs ?? 0,
          calibrationProfile: extCal,
        },
        observations,
        nowMs,
      );
    }
  }

  private applyActionsToNativePipeline(actions: readonly EndpointControlAction[]): void {
    if (!this.nativePipeline) return;
    for (const action of actions) {
      if (action.delayChanged) {
        this.nativePipeline.updateSinkDelayMs(
          action.physicalDeviceId,
          action.compensationDelayMs,
          action.delayInstant,
        );
      }
      this.nativePipeline.updateSinkDriftPpm(action.physicalDeviceId, action.driftPpm);
    }
  }

  endpointIdForDevice(deviceId: string): string {
    return this.endpointByDevice.get(deviceId) ?? `${deviceId}:default`;
  }

  setPlaybackMode(mode: PlaybackModeId): GroupSyncTelemetrySnapshot {
    const actions = this.controller.setPlaybackMode(mode);
    this.applyActionsToNativePipeline(actions);
    return this.controller.snapshot();
  }

  setManualOffset(deviceOrEndpointId: string, manualOffsetMs: number): GroupSyncTelemetrySnapshot {
    const epId = this.endpointByDevice.get(deviceOrEndpointId) ?? deviceOrEndpointId;
    const actions = this.controller.setManualOffsetMs(epId, manualOffsetMs);
    this.applyActionsToNativePipeline(actions);
    return this.controller.snapshot();
  }

  recordLatencyObservation(
    observation: LatencyObservation,
    forceExact = false,
  ): GroupSyncTelemetrySnapshot {
    // Never feed driver-reported downstream route latency echo back into route compensation.
    if (observation.source === 'driver-reported-route-echo') {
      return this.controller.snapshot();
    }
    this.controller.recordLatency(observation);
    const actions = this.controller.recomputeGroupDelays(Date.now(), false, forceExact);
    this.applyActionsToNativePipeline(actions);
    return this.controller.snapshot();
  }

  applyCalibratedCompensations(compensationByEndpointId: ReadonlyMap<string, number>): void {
    const nowMs = Date.now();
    let maxComp = 0;
    for (const v of compensationByEndpointId.values()) {
      if (Number.isFinite(v) && v > maxComp) maxComp = v;
    }
    for (const [epId, delayMs] of compensationByEndpointId) {
      const deviceId = this.deviceByEndpoint.get(epId) ?? epId;
      const safeDelay = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
      this.controller.recordLatency({
        id: `acoustic:${epId}`,
        endpointId: epId,
        component: 'acoustic-end-to-end',
        valueMs: Number(Math.max(1, maxComp - safeDelay + 15).toFixed(2)),
        uncertaintyMs: 1.5,
        source: 'acoustic-calibration',
        provenance: 'measured',
        clockDomain: 'haus-monotonic',
        observedAtMs: nowMs,
        validityMs: 3_600_000,
        transport: 'physical',
        alreadyIncludesAcousticDistance: true,
      });
      this.nativePipeline?.updateSinkDelayMs(deviceId, safeDelay, false);
    }
    this.controller.recomputeGroupDelays(nowMs, false);
  }

  computeEmittedWaveformPtsUs(deviceId: string, inputPtsUs: number): number {
    const sampleOriginUs = Math.round(performance.now() * 1000) - inputPtsUs;
    this.routeOriginHubUs =
      this.routeOriginHubUs === null
        ? sampleOriginUs
        : Math.round(this.routeOriginHubUs * 0.85 + sampleOriginUs * 0.15);
    const epId = this.endpointIdForDevice(deviceId);
    const delayMs = this.controller.getEndpointDelayMs(epId);
    const candidate = Math.max(0, Math.round(inputPtsUs - delayMs * 1000));
    const prev = this.lastEmittedPtsUsByDevice.get(deviceId) ?? 0;
    const monotonic = candidate >= prev ? candidate : prev;
    this.lastEmittedPtsUsByDevice.set(deviceId, monotonic);
    return monotonic;
  }

  ingestClockSample(deviceId: string, sample: ClockSyncSample): ClockEstimate {
    const epId = this.endpointIdForDevice(deviceId);
    const est = this.controller.ingestClockSample(epId, sample);
    this.lastClockByEndpoint.set(epId, est);
    if (est.rttUs > 0 && Number.isFinite(est.rttUs)) {
      this.controller.recordLatency({
        id: `rtt:${epId}`,
        endpointId: epId,
        component: 'network-rtt-one-way',
        valueMs: Number((est.rttUs / 2000).toFixed(3)),
        uncertaintyMs: Math.max(0.5, est.jitterUs / 1000),
        source: 'clock-probe-rtt',
        provenance: 'measured',
        clockDomain: 'haus-monotonic',
        observedAtMs: Date.now(),
        validityMs: 15_000,
        transport: 'haus-native',
      });
    }
    return est;
  }

  handleSinkTimingFeedback(event: SinkTimingFeedbackEvent): void {
    this.totalFeedbackEvents += 1;
    this.feedbackCountByDevice.set(
      event.deviceId,
      (this.feedbackCountByDevice.get(event.deviceId) ?? 0) + 1,
    );
    const epId = this.endpointIdForDevice(event.deviceId);

    if (event.kind === 'clock-sample') {
      this.ingestClockSample(event.deviceId, event.sample);
      return;
    }

    if (event.kind === 'transport-latency') {
      if (event.source === 'driver-reported-route-echo') return;
      if (event.source.startsWith('driver-timing-probe:')) this.driverObservationsConsumed += 1;
      this.recordLatencyObservation({
        id: `fb:${epId}:${event.component}:${event.source}`,
        endpointId: epId,
        component: event.component,
        valueMs: event.latencyMs,
        uncertaintyMs: event.uncertaintyMs,
        source: event.source,
        provenance: event.provenance,
        clockDomain: clockDomainForProtocol(event.protocol),
        observedAtMs: event.observedAtMs,
        validityMs: 15_000,
        transport: event.protocol,
        ...(event.alreadyIncludesBluetoothDelay !== undefined
          ? { alreadyIncludesBluetoothDelay: event.alreadyIncludesBluetoothDelay }
          : {}),
      });
      return;
    }

    if (event.kind === 'media-position') {
      const rawLagMs = Math.max(
        0,
        Math.min(8000, (event.expectedMediaPositionSec - event.mediaPositionSec) * 1000),
      );
      const prevLag = this.smoothedPositionLagMsByDevice.get(event.deviceId);
      const boundedRaw =
        prevLag !== undefined
          ? prevLag + Math.max(-250, Math.min(250, rawLagMs - prevLag))
          : rawLagMs;
      const smoothedLagMs = prevLag !== undefined ? prevLag * 0.8 + boundedRaw * 0.2 : boundedRaw;
      this.smoothedPositionLagMsByDevice.set(event.deviceId, smoothedLagMs);
      const lastApplied = this.lastAppliedPositionLagMsByDevice.get(event.deviceId);
      if (lastApplied !== undefined && Math.abs(smoothedLagMs - lastApplied) < 35) {
        return;
      }
      this.lastAppliedPositionLagMsByDevice.set(event.deviceId, smoothedLagMs);
      this.recordLatencyObservation({
        id: `pos:${epId}:${event.protocol}`,
        endpointId: epId,
        component: 'receiver-prebuffer',
        valueMs: Number(smoothedLagMs.toFixed(1)),
        uncertaintyMs: 120,
        source: event.source,
        provenance: 'inferred',
        clockDomain: 'protocol-buffered',
        observedAtMs: event.observedAtMs,
        validityMs: 15_000,
        transport: event.protocol,
      });
      return;
    }

    // presentation-telemetry: actual receiver/output presentation position + queue occupancy
    const prevUnder = this.lastUnderrunsByDevice.get(event.deviceId) ?? 0;
    if (event.underruns > prevUnder) {
      for (let i = 0; i < Math.min(8, event.underruns - prevUnder); i++) {
        this.controller.recordBufferEvent(epId, 'underrun');
      }
      this.lastUnderrunsByDevice.set(event.deviceId, event.underruns);
    }
    const prevOver = this.lastOverrunsByDevice.get(event.deviceId) ?? 0;
    if (event.overruns > prevOver) {
      for (let i = 0; i < Math.min(8, event.overruns - prevOver); i++) {
        this.controller.recordBufferEvent(epId, 'overrun');
      }
      this.lastOverrunsByDevice.set(event.deviceId, event.overruns);
    }

    if (event.outputLatencyMs !== null)
      this.controller.recordLatency({
        id: `pres:${epId}:buf`,
        endpointId: epId,
        component: event.protocol === 'haus-native' ? 'receiver-prebuffer' : 'jitter-buffer',
        valueMs: Number(event.outputLatencyMs.toFixed(2)),
        uncertaintyMs: event.isHardwareDacTimestamp ? 2.0 : 5.0,
        source: event.source,
        provenance: event.isHardwareDacTimestamp ? 'measured' : 'reported',
        clockDomain: clockDomainForProtocol(event.protocol),
        observedAtMs: event.observedAtMs,
        validityMs: 10_000,
        transport: event.protocol,
      });
    const recomputed = this.controller.recomputeGroupDelays(event.observedAtMs, false, false);
    this.applyActionsToNativePipeline(recomputed);

    if (
      event.source !== 'haus-media-output-synthetic-clock' &&
      event.presentedPtsUs !== undefined &&
      this.routeOriginHubUs !== null
    ) {
      const clockEst = this.lastClockByEndpoint.get(epId);
      const nowHubUs = Math.round(performance.now() * 1000);
      const mappedHubUs =
        event.protocol === 'haus-native' && clockEst && event.receiverTimeUs !== undefined
          ? event.receiverTimeUs - clockEst.offsetUs
          : (event.receiverTimeUs ?? nowHubUs);
      const intendedPtsUs =
        mappedHubUs - this.routeOriginHubUs - this.controller.targetLatencyMs() * 1000;
      const observedErrorMs = (intendedPtsUs - event.presentedPtsUs) / 1000;
      const prevAt = this.lastFeedbackAtByEndpoint.get(epId);
      const dtSec = prevAt
        ? Math.max(0.05, Math.min(2.0, (event.observedAtMs - prevAt) / 1000))
        : 0.2;
      this.lastFeedbackAtByEndpoint.set(epId, event.observedAtMs);
      const actions = this.controller.stepEndpointControl(
        epId,
        observedErrorMs,
        dtSec,
        event.observedAtMs,
      );
      this.applyActionsToNativePipeline(actions);
    }
  }

  getFeedbackStats(): RouteSyncFeedbackStats {
    const byDevice: Record<string, number> = {};
    for (const [devId, count] of this.feedbackCountByDevice) byDevice[devId] = count;
    return {
      totalFeedbackEvents: this.totalFeedbackEvents,
      driverObservationsConsumed: this.driverObservationsConsumed,
      byDevice,
    };
  }

  stepObservedPresentationError(
    deviceOrEndpointId: string,
    observedErrorMs: number,
    dtSec: number,
  ): readonly EndpointControlAction[] {
    const epId = this.endpointByDevice.get(deviceOrEndpointId) ?? deviceOrEndpointId;
    const actions = this.controller.stepEndpointControl(epId, observedErrorMs, dtSec);
    this.applyActionsToNativePipeline(actions);
    return actions;
  }

  snapshot(): GroupSyncTelemetrySnapshot {
    return this.controller.snapshot();
  }
}
