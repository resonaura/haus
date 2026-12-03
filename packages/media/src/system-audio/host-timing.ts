/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CalibrationAudioBackend } from '@haus/core/media';
import { resolveNativeAudioBinaryPath } from '../graph/native-pipe.js';
import {
  buildMacOsDriverTimingObservations,
  probeLinuxDriverTiming,
  type MacOsCoreAudioTimingProbe,
} from './driver-timing.js';
import type { LinuxExecRunner } from './linux-runtime.js';

const execFileAsync = promisify(execFile);

function defaultExec(file: string, args: readonly string[]) {
  return execFileAsync(file, [...args], { timeout: 4000 });
}

export interface HostDriverTimingSummary {
  readonly backend: CalibrationAudioBackend;
  readonly totalReportedLatencyMs: number | null;
  readonly confidence: number;
  readonly includesBluetoothDelay: boolean;
  readonly sampleRate?: number;
  readonly transportType?: string;
  readonly rawProbe?: MacOsCoreAudioTimingProbe;
}

/**
 * Probes the active host audio backend (macOS CoreAudio HAL via `haus-media-output --probe-macos-hal`
 * or Linux PipeWire/PulseAudio/ALSA/JACK) so live production routes consume real OS driver timing
 * without spawning shell loops or conflating configured buffer capacity with current occupancy.
 */
export async function probeHostDriverTiming(
  options: {
    readonly deviceUid?: string;
    readonly bluetoothTarget?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly nativeAudioBin?: string;
    readonly runExec?: LinuxExecRunner;
  } = {},
): Promise<HostDriverTimingSummary> {
  const platform = options.platform ?? process.platform;
  const runExec = options.runExec ?? defaultExec;

  if (platform === 'darwin') {
    const bin = options.nativeAudioBin ?? resolveNativeAudioBinaryPath();
    if (!bin) {
      return {
        backend: 'coreaudio',
        totalReportedLatencyMs: null,
        confidence: 0,
        includesBluetoothDelay: false,
      };
    }
    const uid = options.deviceUid?.trim() || 'com.haus.audio.device.default';
    try {
      const res = await runExec(bin, ['--probe-macos-hal', uid]);
      const parsed = JSON.parse(res.stdout.trim()) as MacOsCoreAudioTimingProbe;
      const built = buildMacOsDriverTimingObservations(parsed, `host:${uid}`);
      const obs = built.observations[0];
      return {
        backend: 'coreaudio',
        totalReportedLatencyMs: obs?.valueMs ?? null,
        confidence: obs?.valueMs !== null ? (options.bluetoothTarget ? 0.55 : 0.85) : 0,
        includesBluetoothDelay: Boolean(obs?.alreadyIncludesBluetoothDelay),
        sampleRate: built.sampleRate,
        transportType: built.transportType,
        rawProbe: parsed,
      };
    } catch {
      return {
        backend: 'coreaudio',
        totalReportedLatencyMs: null,
        confidence: 0,
        includesBluetoothDelay: false,
      };
    }
  }

  if (platform === 'linux') {
    const res = await probeLinuxDriverTiming(
      { endpointId: options.deviceUid ?? 'host:default', sinkName: options.deviceUid },
      runExec,
    );
    const obs = res.observations[0];
    return {
      backend: res.backend,
      totalReportedLatencyMs: obs?.valueMs ?? null,
      confidence:
        obs?.valueMs !== null
          ? obs.provenance === 'measured'
            ? 0.9
            : obs.provenance === 'reported'
              ? 0.8
              : 0.5
          : 0,
      includesBluetoothDelay: Boolean(obs?.alreadyIncludesBluetoothDelay),
      sampleRate: res.sampleRate,
      transportType: res.transportType,
    };
  }

  return {
    backend: platform === 'win32' ? 'wasapi' : 'unknown',
    totalReportedLatencyMs: null,
    confidence: 0,
    includesBluetoothDelay: false,
  };
}
