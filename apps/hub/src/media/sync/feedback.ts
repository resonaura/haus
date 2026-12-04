/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  ClockSyncSample,
  LatencyComponentKind,
  LatencyProvenance,
  MediaProtocolId,
} from '@haus/core/media';
import {
  CAST_NAMESPACES,
  HausWirePacketKind,
  probeHostDriverTiming,
  type CastWireMessage,
  type DlnaControllerClient,
  type HausMediaTransportClient,
  type HausMediaWireFrame,
} from '@haus/media';
export {
  resolveBluetoothAudioDeviceSelector,
  validateAuthorizedClockSample,
  type ClockSampleValidationResult,
} from './auth.js';

export type SinkTimingFeedbackEvent =
  | {
      readonly kind: 'clock-sample';
      readonly deviceId: string;
      readonly protocol: MediaProtocolId;
      readonly sample: ClockSyncSample;
      readonly observedAtMs: number;
    }
  | {
      readonly kind: 'presentation-telemetry';
      readonly deviceId: string;
      readonly protocol: MediaProtocolId;
      readonly renderedFrames: number;
      readonly queuedFrames: number;
      readonly outputLatencyMs: number | null;
      readonly presentedPtsUs?: number;
      readonly receiverTimeUs?: number;
      readonly underruns: number;
      readonly overruns: number;
      readonly sampleRate: number;
      readonly isHardwareDacTimestamp: boolean;
      readonly source: string;
      readonly observedAtMs: number;
    }
  | {
      readonly kind: 'media-position';
      readonly deviceId: string;
      readonly protocol: MediaProtocolId;
      readonly mediaPositionSec: number;
      readonly expectedMediaPositionSec: number;
      readonly isHardwareDacTimestamp: false;
      readonly source: string;
      readonly observedAtMs: number;
    }
  | {
      readonly kind: 'transport-latency';
      readonly deviceId: string;
      readonly protocol: MediaProtocolId;
      readonly latencyMs: number | null;
      readonly uncertaintyMs: number;
      readonly component: LatencyComponentKind;
      readonly provenance: LatencyProvenance;
      readonly source: string;
      readonly observedAtMs: number;
      readonly alreadyIncludesBluetoothDelay?: boolean;
    };

export type SinkTimingFeedbackListener = (event: SinkTimingFeedbackEvent) => void;

/**
 * Attaches automatic bidirectional timing feedback on an active `HausMediaTransportClient`:
 * - Periodically transmits `ClockProbe` frames and emits 4-timestamp `ClockReply` samples.
 * - Parses receiver-emitted `ControlJson` `presentation-telemetry` frames from live receivers.
 */
export function attachHausNativeTimingFeedback(input: {
  readonly deviceId: string;
  readonly sampleRate: number;
  readonly client: HausMediaTransportClient;
  readonly emit: SinkTimingFeedbackListener;
  readonly probeIntervalMs?: number;
}): { readonly stop: () => void } {
  const sendProbe = () => {
    try {
      const t1Us = BigInt(Math.round(performance.now() * 1000));
      input.client.sendClockProbe(t1Us);
    } catch {
      // Socket closed or disconnected
    }
  };

  input.client.setOnFrame((frame: HausMediaWireFrame) => {
    const nowMs = Date.now();
    if (frame.kind === HausWirePacketKind.ClockReply && frame.payload.byteLength >= 24) {
      const buf = Buffer.from(
        frame.payload.buffer,
        frame.payload.byteOffset,
        frame.payload.byteLength,
      );
      const t1Us = Number(buf.readBigInt64BE(0));
      const t2Us = Number(buf.readBigInt64BE(8));
      const t3Us = Number(buf.readBigInt64BE(16));
      const t4Us = Math.round(performance.now() * 1000);
      if (
        Number.isFinite(t1Us) &&
        Number.isFinite(t2Us) &&
        Number.isFinite(t3Us) &&
        Number.isFinite(t4Us) &&
        t4Us >= t1Us &&
        t3Us >= t2Us
      ) {
        input.emit({
          kind: 'clock-sample',
          deviceId: input.deviceId,
          protocol: 'haus-native',
          sample: {
            t1ClientSendUs: t1Us,
            t2ServerRecvUs: t2Us,
            t3ServerSendUs: t3Us,
            t4ClientRecvUs: t4Us,
          },
          observedAtMs: nowMs,
        });
      }
      return;
    }

    if (frame.kind === HausWirePacketKind.ControlJson && frame.payload.byteLength > 0) {
      try {
        const msg = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<
          string,
          unknown
        >;
        if (msg.type === 'presentation-telemetry') {
          const renderedFrames =
            typeof msg.renderedFrames === 'number' && Number.isFinite(msg.renderedFrames)
              ? Math.max(0, msg.renderedFrames)
              : 0;
          const queuedFrames =
            typeof msg.queuedFrames === 'number' && Number.isFinite(msg.queuedFrames)
              ? Math.max(0, msg.queuedFrames)
              : 0;
          const outputLatencyMs =
            typeof msg.outputLatencyMs === 'number' && Number.isFinite(msg.outputLatencyMs)
              ? Math.max(0, msg.outputLatencyMs)
              : 0;
          const presentedPtsUs =
            typeof msg.presentedPtsUs === 'number' && Number.isFinite(msg.presentedPtsUs)
              ? msg.presentedPtsUs
              : undefined;
          const receiverTimeUs =
            typeof msg.receiverTimeUs === 'number' && Number.isFinite(msg.receiverTimeUs)
              ? msg.receiverTimeUs
              : undefined;
          const underruns =
            typeof msg.underruns === 'number' && Number.isFinite(msg.underruns)
              ? Math.max(0, msg.underruns)
              : 0;
          const overruns =
            typeof msg.overruns === 'number' && Number.isFinite(msg.overruns)
              ? Math.max(0, msg.overruns)
              : 0;
          const sampleRate =
            typeof msg.sampleRate === 'number' && msg.sampleRate > 0
              ? msg.sampleRate
              : input.sampleRate;
          input.emit({
            kind: 'presentation-telemetry',
            deviceId: input.deviceId,
            protocol: 'haus-native',
            renderedFrames,
            queuedFrames,
            outputLatencyMs,
            ...(presentedPtsUs !== undefined ? { presentedPtsUs } : {}),
            ...(receiverTimeUs !== undefined ? { receiverTimeUs } : {}),
            underruns,
            overruns,
            sampleRate,
            isHardwareDacTimestamp: msg.isHardwareDacTimestamp === true,
            source: 'haus-native-receiver-telemetry',
            observedAtMs: nowMs,
          });
        }
      } catch {
        // Ignore malformed telemetry payload
      }
    }
  });

  // Trigger initial clock probe immediately, then periodically while route is active
  sendProbe();
  const intervalMs = Math.max(50, Math.min(2000, input.probeIntervalMs ?? 200));
  const timer = setInterval(sendProbe, intervalMs);
  timer.unref();
  return {
    stop: () => {
      clearInterval(timer);
      input.client.setOnFrame(undefined);
    },
  };
}

/**
 * Translates native `haus-media-output` stdout JSON clock events into live presentation telemetry
 * and triggers a one-shot OS driver timing probe (`probeHostDriverTiming`) without spawning shells
 * in a loop.
 */
export function createNativeOutputFeedbackBridge(input: {
  readonly deviceId: string;
  readonly protocol: 'physical' | 'bluetooth';
  readonly sampleRate: number;
  readonly isPhysicalHardware: boolean;
  readonly deviceSelector?: string;
  readonly emit: SinkTimingFeedbackListener;
  readonly getWrittenFrames: () => number;
}): {
  readonly onOutputTelemetry: (data: Readonly<Record<string, unknown>>) => void;
  readonly startDriverProbe: () => void;
  readonly stop: () => void;
} {
  let stopped = false;
  let lastEmitAtMs = 0;
  let lastDriverLatencyMs: number | null = null;

  return {
    onOutputTelemetry: (data) => {
      if (stopped || data.type !== 'clock') return;
      const nowMs = Date.now();
      if (nowMs - lastEmitAtMs < 150) return;
      lastEmitAtMs = nowMs;

      const timeSec = typeof data.time === 'number' && Number.isFinite(data.time) ? data.time : 0;
      const queuedFrames =
        typeof data.queued === 'number' && Number.isFinite(data.queued)
          ? Math.max(0, data.queued)
          : 0;
      const renderedFrames =
        typeof data.renderedFrames === 'number' && Number.isFinite(data.renderedFrames)
          ? Math.max(0, data.renderedFrames)
          : Math.round(timeSec * input.sampleRate);
      const underruns =
        typeof data.underruns === 'number' && Number.isFinite(data.underruns)
          ? Math.max(0, data.underruns)
          : 0;
      const droppedStale =
        typeof data.droppedStale === 'number' && Number.isFinite(data.droppedStale)
          ? Math.max(0, data.droppedStale)
          : 0;

      const queueMs = (queuedFrames / Math.max(1, input.sampleRate)) * 1000;
      input.emit({
        kind: 'presentation-telemetry',
        deviceId: input.deviceId,
        protocol: input.protocol,
        renderedFrames,
        queuedFrames,
        outputLatencyMs: lastDriverLatencyMs === null ? null : lastDriverLatencyMs + queueMs,
        presentedPtsUs: Math.round(timeSec * 1_000_000),
        receiverTimeUs: Math.round(performance.now() * 1000),
        underruns,
        overruns: droppedStale,
        sampleRate: input.sampleRate,
        // This counter measures callback progress, not a timestamp at the DAC.
        isHardwareDacTimestamp: false,
        source: input.isPhysicalHardware
          ? 'haus-media-output-callback-clock'
          : 'haus-media-output-synthetic-clock',
        observedAtMs: nowMs,
      });

      input.emit({
        kind: 'transport-latency',
        deviceId: input.deviceId,
        protocol: input.protocol,
        latencyMs: Number(queueMs.toFixed(2)),
        uncertaintyMs: 2.5,
        component: 'jitter-buffer',
        provenance: 'measured',
        source: 'haus-media-output-queue-occupancy',
        observedAtMs: nowMs,
      });
    },
    startDriverProbe: () => {
      if (stopped || !input.isPhysicalHardware) return;
      void probeHostDriverTiming({
        deviceUid: input.deviceSelector,
        bluetoothTarget: input.protocol === 'bluetooth',
      })
        .then((probe) => {
          if (stopped || probe.totalReportedLatencyMs === null) return;
          lastDriverLatencyMs = probe.totalReportedLatencyMs;
          input.emit({
            kind: 'transport-latency',
            deviceId: input.deviceId,
            protocol: input.protocol,
            latencyMs: probe.totalReportedLatencyMs,
            uncertaintyMs: probe.confidence >= 0.8 ? 2.5 : 8.0,
            component: 'os-audio-stack',
            provenance: 'reported',
            source: `driver-timing-probe:${probe.backend}`,
            observedAtMs: Date.now(),
            alreadyIncludesBluetoothDelay: probe.includesBluetoothDelay,
          });
        })
        .catch(() => undefined);
    },
    stop: () => {
      stopped = true;
    },
  };
}

export function parseCastMediaStatusFeedback(input: {
  readonly deviceId: string;
  readonly msg: CastWireMessage;
  readonly expectedMediaPositionSec: number;
  readonly emit: SinkTimingFeedbackListener;
}): void {
  if (input.msg.namespace !== CAST_NAMESPACES.Media || !input.msg.payloadUtf8) return;
  try {
    const parsed = JSON.parse(input.msg.payloadUtf8) as {
      type?: string;
      status?: Array<{ currentTime?: number; playerState?: string }>;
    };
    if (parsed.type !== 'MEDIA_STATUS' || !Array.isArray(parsed.status)) return;
    const entry = parsed.status[0];
    if (!entry || typeof entry.currentTime !== 'number' || !Number.isFinite(entry.currentTime)) {
      return;
    }
    input.emit({
      kind: 'media-position',
      deviceId: input.deviceId,
      protocol: 'cast',
      mediaPositionSec: Math.max(0, entry.currentTime),
      expectedMediaPositionSec: Math.max(0, input.expectedMediaPositionSec),
      isHardwareDacTimestamp: false,
      source: 'cast-media-status-position',
      observedAtMs: Date.now(),
    });
  } catch {
    // Ignore non-JSON Cast payload
  }
}

export function startDlnaPositionPoller(input: {
  readonly deviceId: string;
  readonly ctrl: DlnaControllerClient;
  readonly getExpectedMediaPositionSec: () => number;
  readonly emit: SinkTimingFeedbackListener;
  readonly intervalMs?: number;
}): { readonly stop: () => void } {
  let stopped = false;
  let inFlight = false;
  const timer = setInterval(
    () => {
      if (stopped || inFlight) return;
      inFlight = true;
      void input.ctrl
        .getPositionInfo()
        .then((pos) => {
          if (stopped || pos.relTimeSec === undefined) return;
          input.emit({
            kind: 'media-position',
            deviceId: input.deviceId,
            protocol: 'dlna',
            mediaPositionSec: pos.relTimeSec,
            expectedMediaPositionSec: Math.max(0, input.getExpectedMediaPositionSec()),
            isHardwareDacTimestamp: false,
            source: 'dlna-upnp-get-position-info',
            observedAtMs: Date.now(),
          });
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    },
    Math.max(500, input.intervalMs ?? 2000),
  );
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

export function parseFCastPlaybackFeedback(input: {
  readonly deviceId: string;
  readonly body: unknown;
  readonly expectedMediaPositionSec: number;
  readonly emit: SinkTimingFeedbackListener;
}): void {
  const b = input.body as { state?: number; time?: number } | undefined;
  if (!b || b.state !== 1 || typeof b.time !== 'number' || !Number.isFinite(b.time)) return;
  input.emit({
    kind: 'media-position',
    deviceId: input.deviceId,
    protocol: 'fcast',
    mediaPositionSec: Math.max(0, b.time),
    expectedMediaPositionSec: Math.max(0, input.expectedMediaPositionSec),
    isHardwareDacTimestamp: false,
    source: 'fcast-playback-update-position',
    observedAtMs: Date.now(),
  });
}
