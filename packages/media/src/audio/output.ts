/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { MediaRuntime } from '../pipeline/tools.js';
import { NativePcmOutput } from './player/native.js';

export type PlaybackAudioState = 'connecting' | 'available' | 'missing' | 'unavailable';
export interface PlaybackAudioControls {
  readonly muted: boolean;
  readonly volume: number;
}
export interface PcmFrame {
  readonly time: number;
  readonly samples: Uint8Array;
}
export interface AudioOutputClock {
  readonly time: number;
  readonly updatedAt: number;
}
export interface PcmOutput {
  readonly clock: AudioOutputClock | undefined;
  readonly closed: Promise<void>;
  write(frame: PcmFrame): Promise<void>;
  start(time: number): Promise<void>;
  volume(value: number): void;
  end(): Promise<void>;
  close(): Promise<void>;
}
export interface PlaybackAudioOptions {
  readonly controls: () => PlaybackAudioControls;
  readonly onState?: (state: PlaybackAudioState) => void;
  readonly output?: (
    runtime: MediaRuntime,
    signal: AbortSignal,
    mode: { readonly live: boolean },
  ) => Promise<PcmOutput>;
}
export function openAudioOutput(
  runtime: MediaRuntime,
  signal: AbortSignal,
  options: {
    /** Isolated verification: run the native device callback without opening physical speakers. */
    readonly synthetic?: boolean;
    /** Keep the media clock advancing through live source gaps. */
    readonly live?: boolean;
    /** Isolated loopback capture sink file written by `haus-media-output --loopback-sink <path>`. */
    readonly loopbackSinkPath?: string;
    /** Explicit OS audio output device selector passed to `haus-media-output --device <selector>`. */
    readonly deviceSelector?: string;
    readonly channels?: number;
    readonly sampleRate?: number;
    readonly onTelemetry?: (data: Readonly<Record<string, unknown>>) => void;
  } = {},
): Promise<PcmOutput> {
  return NativePcmOutput.open(runtime, signal, {
    testNull: options.synthetic,
    live: options.live,
    loopbackSinkPath: options.loopbackSinkPath,
    deviceSelector: options.deviceSelector,
    channels: options.channels,
    sampleRate: options.sampleRate,
    onTelemetry: options.onTelemetry,
  });
}
