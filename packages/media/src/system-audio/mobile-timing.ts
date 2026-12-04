/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { CalibrationAudioBackend } from '@haus/core/media';
import type { MobileTimingProbeSnapshot, DriverTimingProbeResult } from './driver-timing.js';

/**
 * Normalizes Android `AudioTrack`/`AudioManager` or iOS `AVAudioSession` output timing snapshots.
 */
export function buildMobileDriverTimingObservations(
  snap: MobileTimingProbeSnapshot,
  endpointId: string,
  nowMs = Date.now(),
): DriverTimingProbeResult {
  const backend: CalibrationAudioBackend =
    snap.platform === 'android' ? 'android-audiotrack' : 'ios-avaudiosession';
  const isBt = Boolean(snap.routePortType?.toLowerCase().includes('bluetooth'));
  const valueMs =
    snap.outputLatencyMs !== null && Number.isFinite(snap.outputLatencyMs)
      ? Number((snap.outputLatencyMs + (snap.ioBufferDurationMs ?? 0)).toFixed(3))
      : null;

  return {
    backend,
    sampleRate: snap.sampleRate,
    transportType: snap.routePortType,
    observations: [
      {
        id: `${backend}:${endpointId}:output`,
        endpointId,
        component: 'os-audio-stack',
        valueMs,
        uncertaintyMs:
          valueMs === null
            ? Number.POSITIVE_INFINITY
            : isBt
              ? 25.0
              : snap.hasHardwareTimestamp
                ? 3.0
                : 12.0,
        source: backend,
        provenance:
          valueMs === null ? 'unknown' : snap.hasHardwareTimestamp ? 'reported' : 'inferred',
        clockDomain: snap.hasHardwareTimestamp ? 'haus-monotonic' : 'protocol-buffered',
        observedAtMs: nowMs,
        validityMs: 10_000,
        sampleRate: snap.sampleRate,
        transport: isBt ? 'bluetooth' : 'physical',
        alreadyIncludesBluetoothDelay: Boolean(snap.includesBluetoothDelay),
      },
    ],
  };
}
