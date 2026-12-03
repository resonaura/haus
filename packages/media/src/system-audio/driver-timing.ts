/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type {
  CalibrationAudioBackend,
  LatencyObservation,
  MediaProtocolId,
} from '@haus/core/media';
import type { LinuxExecRunner } from './linux-runtime.js';

const execFileAsync = promisify(execFile);

function defaultExec(file: string, args: readonly string[]) {
  return execFileAsync(file, [...args], { timeout: 6000 });
}

export interface MacOsCoreAudioTimingProbe {
  readonly present: boolean;
  readonly uid?: string;
  readonly sampleRate?: number;
  readonly transportType?: string;
  readonly deviceLatencyFrames?: number;
  readonly streamLatencyFrames?: number;
  readonly safetyOffsetFrames?: number;
  readonly bufferFrames?: number;
  readonly hasHardwareTiming?: boolean;
  readonly totalReportedLatencyMs?: number;
}

export interface WindowsTimingProbeSnapshot {
  readonly backend: 'wasapi' | 'winmm';
  readonly valid: boolean;
  readonly sampleRate: number;
  readonly streamLatencyMs: number;
  readonly bufferQueueMs: number;
  readonly totalReportedLatencyMs: number;
  readonly hasDevicePosition?: boolean;
  readonly isBluetooth?: boolean;
}

export interface MobileTimingProbeSnapshot {
  readonly platform: 'android' | 'ios';
  readonly sampleRate: number;
  readonly outputLatencyMs: number | null;
  readonly inputLatencyMs?: number | null;
  readonly ioBufferDurationMs?: number;
  readonly routePortType?: string;
  readonly hasHardwareTimestamp: boolean;
  readonly includesBluetoothDelay?: boolean;
}

export interface DriverTimingProbeResult {
  readonly backend: CalibrationAudioBackend;
  readonly observations: readonly LatencyObservation[];
  readonly transportType?: string;
  readonly sampleRate?: number;
}

/**
 * Converts a live macOS CoreAudio HAL probe (`haus-media-output --probe-macos-hal`)
 * into truthful `LatencyObservation` records without claiming universal video synchronization.
 */
export function buildMacOsDriverTimingObservations(
  probe: MacOsCoreAudioTimingProbe,
  endpointId: string,
  nowMs = Date.now(),
): DriverTimingProbeResult {
  const frames = [
    probe.deviceLatencyFrames,
    probe.streamLatencyFrames,
    probe.safetyOffsetFrames,
    probe.bufferFrames,
  ];
  const completeFrames = frames.every(
    (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0,
  );
  const reportedTotal = probe.totalReportedLatencyMs;
  if (
    !probe.present ||
    !probe.hasHardwareTiming ||
    !probe.sampleRate ||
    !Number.isFinite(probe.sampleRate) ||
    probe.sampleRate <= 0 ||
    (!completeFrames &&
      (reportedTotal === undefined || !Number.isFinite(reportedTotal) || reportedTotal < 0))
  ) {
    return {
      backend: 'coreaudio',
      observations: [
        {
          id: `coreaudio:${endpointId}:unknown`,
          endpointId,
          component: 'os-audio-stack',
          valueMs: null,
          uncertaintyMs: Number.POSITIVE_INFINITY,
          source: 'coreaudio-hal',
          provenance: 'unknown',
          clockDomain: 'uncontrolled',
          observedAtMs: nowMs,
          validityMs: 30_000,
          transport: probe.transportType === 'bluetooth' ? 'bluetooth' : 'physical',
        },
      ],
      transportType: probe.transportType,
      sampleRate: probe.sampleRate,
    };
  }

  const isBt = probe.transportType === 'bluetooth' || probe.transportType === 'bluetooth-le';
  const transport: MediaProtocolId = isBt ? 'bluetooth' : 'physical';
  // BufferFrameSize is capacity, not current occupancy. Estimate its midpoint and
  // expose half the capacity as uncertainty; do not present the full buffer as delay.
  const bufferFrames = completeFrames ? (probe.bufferFrames ?? 0) : 0;
  const knownFrames =
    (probe.deviceLatencyFrames ?? 0) +
    (probe.streamLatencyFrames ?? 0) +
    (probe.safetyOffsetFrames ?? 0);
  const totalMs = completeFrames
    ? ((knownFrames + bufferFrames / 2) / probe.sampleRate) * 1000
    : (reportedTotal ?? 0);
  const bufferOccupancyUncertaintyMs = (bufferFrames / probe.sampleRate) * 500;

  // CoreAudio on macOS reports device/stream/safety/buffer frames; for Bluetooth A2DP,
  // CoreAudio may not capture full headphone DAC/codec latency beyond the HAL device frames.
  return {
    backend: 'coreaudio',
    transportType: probe.transportType,
    sampleRate: probe.sampleRate,
    observations: [
      {
        id: `coreaudio:${endpointId}:stack`,
        endpointId,
        component: 'os-audio-stack',
        valueMs: Number(totalMs.toFixed(3)),
        uncertaintyMs: Math.max(isBt ? 35 : 2.0, bufferOccupancyUncertaintyMs),
        source: 'coreaudio-hal',
        provenance: completeFrames && bufferFrames > 0 ? 'inferred' : 'reported',
        clockDomain: 'haus-monotonic',
        observedAtMs: nowMs,
        validityMs: 15_000,
        sampleRate: probe.sampleRate,
        transport,
        alreadyIncludesBluetoothDelay: false,
      },
    ],
  };
}

/**
 * Converts Windows WASAPI (high-confidence) or legacy XP/Vista/7 WaveCyclic WinMM (lower-confidence)
 * timing snapshots into unified `LatencyObservation` records.
 */
export function buildWindowsDriverTimingObservations(
  snap: WindowsTimingProbeSnapshot,
  endpointId: string,
  nowMs = Date.now(),
): DriverTimingProbeResult {
  const isWasapi = snap.backend === 'wasapi';
  if (
    !snap.valid ||
    !Number.isFinite(snap.sampleRate) ||
    snap.sampleRate <= 0 ||
    !Number.isFinite(snap.totalReportedLatencyMs) ||
    snap.totalReportedLatencyMs < 0
  ) {
    return {
      backend: snap.backend,
      observations: [
        {
          id: `${snap.backend}:${endpointId}:unknown`,
          endpointId,
          component: 'os-audio-stack',
          valueMs: null,
          uncertaintyMs: Number.POSITIVE_INFINITY,
          source: isWasapi ? 'wasapi-audioclient' : 'winmm-waveout',
          provenance: 'unknown',
          clockDomain: 'uncontrolled',
          observedAtMs: nowMs,
          validityMs: 15_000,
          transport: snap.isBluetooth ? 'bluetooth' : 'physical',
        },
      ],
    };
  }

  return {
    backend: snap.backend,
    sampleRate: snap.sampleRate,
    observations: [
      {
        id: `${snap.backend}:${endpointId}:stack`,
        endpointId,
        component: 'os-audio-stack',
        valueMs: Number(snap.totalReportedLatencyMs.toFixed(3)),
        uncertaintyMs: isWasapi ? (snap.hasDevicePosition ? 1.5 : 4.0) : 25.0,
        source: isWasapi ? 'wasapi-audioclient' : 'winmm-waveout',
        provenance: isWasapi ? 'reported' : 'inferred',
        clockDomain: isWasapi ? 'haus-monotonic' : 'protocol-buffered',
        observedAtMs: nowMs,
        validityMs: 10_000,
        sampleRate: snap.sampleRate,
        transport: snap.isBluetooth ? 'bluetooth' : 'physical',
        alreadyIncludesBluetoothDelay: false,
      },
    ],
  };
}

/**
 * Parses `pw-dump` JSON output for a specific PipeWire sink/node to extract
 * `SPA_PARAM_Latency` / `ProcessLatency` / quantum timing and Bluetooth inclusion flags.
 */
export function parsePipeWireDumpLatency(
  pwDumpJson: string,
  sinkNameOrId: string,
  endpointId: string,
  nowMs = Date.now(),
): DriverTimingProbeResult | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(pwDumpJson);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;

  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const info = rec.info as Record<string, unknown> | undefined;
    const props = (info?.props ?? {}) as Record<string, unknown>;
    const nodeName = String(props['node.name'] ?? '');
    const nodeId = String(rec.id ?? '');
    if (sinkNameOrId && nodeName !== sinkNameOrId && nodeId !== sinkNameOrId) continue;
    if (!sinkNameOrId && props['media.class'] !== 'Audio/Sink') continue;

    const rate = Number(props['audio.rate'] ?? props['clock.rate'] ?? 48000) || 48000;
    const isBluez =
      String(props['device.api'] ?? '').includes('bluez') || nodeName.includes('bluez');
    const params = (info?.params ?? {}) as Record<string, unknown>;

    let latencyMs: number | null = null;

    const procLatency = params.ProcessLatency;
    if (Array.isArray(procLatency) && procLatency.length > 0) {
      const first = procLatency[0] as Record<string, unknown>;
      const ns = Number(first.ns ?? 0);
      const frames = Number(first.rate ?? 0);
      if (ns > 0) {
        latencyMs = ns / 1_000_000;
      } else if (frames > 0) {
        latencyMs = (frames / rate) * 1000;
      }
    }

    if (latencyMs === null && typeof props['node.latency'] === 'string') {
      const parts = props['node.latency'].split('/');
      const num = Number(parts[0]);
      const den = Number(parts[1]);
      if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
        latencyMs = (num / den) * 1000;
      }
    }

    return {
      backend: 'pipewire',
      sampleRate: rate,
      transportType: isBluez ? 'bluetooth' : 'physical',
      observations: [
        {
          id: `pipewire:${endpointId}:node`,
          endpointId,
          component: 'os-audio-stack',
          valueMs: latencyMs !== null ? Number(latencyMs.toFixed(3)) : null,
          uncertaintyMs: latencyMs !== null ? (isBluez ? 8.0 : 2.0) : Number.POSITIVE_INFINITY,
          source: 'pipewire-pw-dump',
          provenance: latencyMs !== null ? 'reported' : 'unknown',
          clockDomain: 'haus-monotonic',
          observedAtMs: nowMs,
          validityMs: 10_000,
          sampleRate: rate,
          transport: isBluez ? 'bluetooth' : 'physical',
          // Node identity/codec metadata does not prove transport-delay inclusion.
          alreadyIncludesBluetoothDelay: false,
        },
      ],
    };
  }
  return undefined;
}

/**
 * Parses `pactl list sinks` output for current/configured sink latency (microseconds).
 */
export function parsePulseAudioSinkLatency(
  pactlOut: string,
  sinkName: string,
  endpointId: string,
  nowMs = Date.now(),
): DriverTimingProbeResult | undefined {
  const blocks = pactlOut.split(/^Sink #\d+/m).slice(1);
  for (const block of blocks) {
    const nameMatch = /Name:\s*(\S+)/.exec(block);
    const name = nameMatch?.[1] ?? '';
    if (sinkName && name !== sinkName) continue;
    const latMatch = /Latency:\s*(\d+)\s*usec(?:,\s*configured\s*(\d+)\s*usec)?/i.exec(block);
    const rateMatch = /Sample Specification:.*?(\d+)Hz/i.exec(block);
    const isBluez = /device\.bus\s*=\s*"bluetooth"/i.test(block) || name.includes('bluez');
    const rate = rateMatch ? Number(rateMatch[1]) : 48000;
    const usec = latMatch ? Number(latMatch[1]) : Number.NaN;
    const valueMs = Number.isFinite(usec) ? usec / 1000 : null;

    return {
      backend: 'pulseaudio',
      sampleRate: rate,
      transportType: isBluez ? 'bluetooth' : 'physical',
      observations: [
        {
          id: `pulseaudio:${endpointId}:sink`,
          endpointId,
          component: 'os-audio-stack',
          valueMs: valueMs !== null ? Number(valueMs.toFixed(3)) : null,
          uncertaintyMs: valueMs !== null ? (isBluez ? 12.0 : 4.0) : Number.POSITIVE_INFINITY,
          source: 'pulseaudio-pactl',
          provenance: valueMs !== null ? 'reported' : 'unknown',
          clockDomain: 'haus-monotonic',
          observedAtMs: nowMs,
          validityMs: 10_000,
          sampleRate: rate,
          transport: isBluez ? 'bluetooth' : 'physical',
          alreadyIncludesBluetoothDelay: false,
        },
      ],
    };
  }
  return undefined;
}

/**
 * Probes live Linux PipeWire, PulseAudio, JACK, or ALSA driver presentation latency.
 */
export async function probeLinuxDriverTiming(
  options: {
    readonly endpointId: string;
    readonly sinkName?: string;
    readonly preferredBackend?: 'pipewire' | 'pulseaudio' | 'alsa' | 'jack';
  },
  runExec: LinuxExecRunner = defaultExec,
  nowMs = Date.now(),
): Promise<DriverTimingProbeResult> {
  if (!options.preferredBackend || options.preferredBackend === 'pipewire') {
    const dump = await runExec('pw-dump', []).catch(() => ({ stdout: '', stderr: '' }));
    if (dump.stdout) {
      const parsed = parsePipeWireDumpLatency(
        dump.stdout,
        options.sinkName ?? '',
        options.endpointId,
        nowMs,
      );
      if (parsed) return parsed;
    }
  }

  if (!options.preferredBackend || options.preferredBackend === 'pulseaudio') {
    const sinks = await runExec('pactl', ['list', 'sinks']).catch(() => ({
      stdout: '',
      stderr: '',
    }));
    if (sinks.stdout) {
      const parsed = parsePulseAudioSinkLatency(
        sinks.stdout,
        options.sinkName ?? '',
        options.endpointId,
        nowMs,
      );
      if (parsed) return parsed;
    }
  }

  if (options.preferredBackend === 'jack') {
    const [bufRes, srRes] = await Promise.all([
      runExec('jack_bufsize', []).catch(() => ({ stdout: '', stderr: '' })),
      runExec('jack_samplerate', []).catch(() => ({ stdout: '', stderr: '' })),
    ]);
    const buf = Number(bufRes.stdout.trim());
    const sr = Number(srRes.stdout.trim());
    if (Number.isFinite(buf) && buf > 0 && Number.isFinite(sr) && sr > 0) {
      return {
        backend: 'jack',
        sampleRate: sr,
        observations: [
          {
            id: `jack:${options.endpointId}:buf`,
            endpointId: options.endpointId,
            component: 'os-audio-stack',
            valueMs: Number((((buf * 2) / sr) * 1000).toFixed(3)),
            uncertaintyMs: 1.0,
            source: 'jack-server',
            provenance: 'reported',
            clockDomain: 'haus-monotonic',
            observedAtMs: nowMs,
            validityMs: 10_000,
            sampleRate: sr,
            transport: 'physical',
          },
        ],
      };
    }
  }

  // Fallback ALSA `/proc/asound` probe for active playback substreams
  try {
    const cards = (await readdir('/proc/asound')).filter((entry) => entry.startsWith('card'));
    for (const card of cards) {
      const hwParams = await readFile(`/proc/asound/${card}/pcm0p/sub0/hw_params`, 'utf8').catch(
        () => '',
      );
      const status = await readFile(`/proc/asound/${card}/pcm0p/sub0/status`, 'utf8').catch(
        () => '',
      );
      const rateMatch = /rate:\s*(\d+)/.exec(hwParams);
      const delayMatch = /delay\s*:\s*(\d+)/.exec(status);
      const bufMatch = /buffer_size:\s*(\d+)/.exec(hwParams);
      if (rateMatch && (delayMatch || bufMatch)) {
        const sr = Number(rateMatch[1]);
        const frames = Number(delayMatch?.[1] ?? bufMatch?.[1]);
        if (sr > 0 && Number.isFinite(frames)) {
          return {
            backend: 'alsa',
            sampleRate: sr,
            observations: [
              {
                id: `alsa:${options.endpointId}:pcm`,
                endpointId: options.endpointId,
                component: 'os-audio-stack',
                valueMs: Number(((frames / sr) * 1000).toFixed(3)),
                uncertaintyMs: delayMatch ? 2.5 : 8.0,
                source: 'alsa-proc-status',
                provenance: delayMatch ? 'measured' : 'reported',
                clockDomain: 'haus-monotonic',
                observedAtMs: nowMs,
                validityMs: 10_000,
                sampleRate: sr,
                transport: 'physical',
              },
            ],
          };
        }
      }
    }
  } catch {
    // ALSA procfs unavailable on non-Linux hosts
  }

  return {
    backend: options.preferredBackend ?? 'unknown',
    observations: [
      {
        id: `linux:${options.endpointId}:unknown`,
        endpointId: options.endpointId,
        component: 'os-audio-stack',
        valueMs: null,
        uncertaintyMs: Number.POSITIVE_INFINITY,
        source: 'linux-audio-probe',
        provenance: 'unknown',
        clockDomain: 'uncontrolled',
        observedAtMs: nowMs,
        validityMs: 15_000,
      },
    ],
  };
}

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
