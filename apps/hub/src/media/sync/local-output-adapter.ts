/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  volumePctToLinearAmplitude,
  type MediaRouteExecutionStatus,
  type PhysicalMediaDevice,
} from '@haus/core/media';
import { openAudioOutput, type MediaRuntime, type PcmOutput } from '@haus/media';
import {
  createNativeOutputFeedbackBridge,
  resolveBluetoothAudioDeviceSelector,
  type SinkTimingFeedbackEvent,
} from './feedback.js';

function isPhysicalDeviceAllowed(deviceId: string): boolean {
  const allowlist = (process.env.HAUS_ALLOW_PHYSICAL_AUDIO_DEVICES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return allowlist.includes(deviceId);
}

function resolvePhysicalDeviceSelector(device: PhysicalMediaDevice): string | undefined {
  const ep =
    device.endpoints.find((e) => e.protocol === 'physical' && e.reachable) ??
    device.endpoints.find((e) => e.protocol === 'physical');
  const raw =
    ep?.audioSinkSelector ??
    ep?.metadata?.deviceSelector ??
    ep?.metadata?.coreAudioUid ??
    ep?.metadata?.audioSinkName ??
    ep?.metadata?.pipewireNodeName;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface LocalOutputSessionTarget {
  status: MediaRouteExecutionStatus;
  confirmedPlaying: boolean;
  writeImpl: (samples: Float32Array, frames: number, ptsUs: number) => Promise<void>;
  volumeImpl: (volumePct: number, muted?: boolean) => Promise<void>;
  flushImpl: () => Promise<void>;
  closeImpl: () => Promise<void>;
}

/**
 * Configures a pooled `physical` or `bluetooth` OS audio output session.
 * For Bluetooth targets, enforces explicit OS audio endpoint resolution: never passes a raw
 * Bluetooth MAC address to `openAudioOutput` and never silently falls back to the system default.
 */
export async function attachLocalOrBluetoothOutput(input: {
  readonly device: PhysicalMediaDevice;
  readonly protocol: 'physical' | 'bluetooth';
  readonly sampleRate: number;
  readonly channels: number;
  readonly runtime: MediaRuntime;
  readonly loopbackSinkPath?: string;
  readonly softwareVolumeUpstream?: boolean;
  readonly session: LocalOutputSessionTarget;
  readonly emitFeedback: (event: SinkTimingFeedbackEvent) => void;
}): Promise<void> {
  const allowPhysical = isPhysicalDeviceAllowed(input.device.id);
  const useNullOutput = process.env.HAUS_MEDIA_USE_NULL_OUTPUT === '1';

  let deviceSelector: string | undefined;
  if (input.protocol === 'bluetooth') {
    deviceSelector = resolveBluetoothAudioDeviceSelector(input.device);
    if (!deviceSelector && !input.loopbackSinkPath && !useNullOutput) {
      throw new Error(`bluetooth_audio_endpoint_unresolved:${input.device.id}`);
    }
  } else {
    deviceSelector = resolvePhysicalDeviceSelector(input.device);
  }

  const abort = new AbortController();
  let output: PcmOutput | undefined;
  let started = false;
  let totalFrames = 0;

  const feedbackBridge = createNativeOutputFeedbackBridge({
    deviceId: input.device.id,
    protocol: input.protocol,
    sampleRate: input.sampleRate,
    isPhysicalHardware: allowPhysical && !input.loopbackSinkPath,
    deviceSelector,
    emit: input.emitFeedback,
    getWrittenFrames: () => totalFrames,
  });

  if (input.loopbackSinkPath || allowPhysical || useNullOutput) {
    output = await openAudioOutput(input.runtime, abort.signal, {
      synthetic: !allowPhysical,
      loopbackSinkPath: input.loopbackSinkPath,
      deviceSelector: allowPhysical ? deviceSelector : undefined,
      channels: input.channels,
      sampleRate: input.sampleRate,
      onTelemetry: feedbackBridge.onOutputTelemetry,
    });
    output.volume(input.softwareVolumeUpstream ? 1.0 : volumePctToLinearAmplitude(25, false));
    feedbackBridge.startDriverProbe();
  }

  input.session.status = output ? 'buffering' : 'transmitting';
  input.session.writeImpl = async (samples, frames, _ptsUs) => {
    if (!output) {
      input.session.status = 'transmitting';
      return;
    }
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    // C++ SmoothDelayLine + PolyphaseFirResampler already time-shifted & rate-matched `samples`;
    // feed the OS/loopback FrameRing strictly monotonically so compensation never triggers stale-frame drops.
    const timeSec = totalFrames / input.sampleRate;
    await output.write({ time: timeSec, samples: bytes });
    totalFrames += frames;
    if (!started) {
      started = true;
      await output.start(0);
    }
    input.session.status = 'playing';
    input.session.confirmedPlaying = true;
  };
  input.session.volumeImpl = async (volumePct, muted = false) => {
    if (input.softwareVolumeUpstream) {
      output?.volume(1.0);
      return;
    }
    output?.volume(volumePctToLinearAmplitude(volumePct, muted));
  };
  input.session.flushImpl = async () => {
    if (output) {
      await output.end().catch(() => undefined);
      output = undefined;
    }
  };
  input.session.closeImpl = async () => {
    feedbackBridge.stop();
    if (output) {
      await output.end().catch(async () => output?.close().catch(() => undefined));
      output = undefined;
    }
    abort.abort();
  };
}
