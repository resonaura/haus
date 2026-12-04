/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';
import type { ChannelMatrixCell, DspNodeConfig } from '@haus/core/media';
import { computeBiquadCoefficients } from '../dsp/biquad.js';

export interface NativeDspCommandParams {
  readonly gainDb?: number;
  readonly balance?: number;
  readonly phaseInvert?: boolean;
  readonly delayMs?: number;
  readonly limiterCeilingDb?: number;
  readonly driftPpm?: number;
  readonly bypass?: boolean;
  readonly instant?: boolean;
}

export function encodeNativeVolumeCommand(volume0to1: number, instant = false): Buffer {
  const buf = Buffer.allocUnsafe(5);
  buf[0] = instant ? 6 : 1;
  const clamped = Number.isFinite(volume0to1) ? Math.max(0, Math.min(1, volume0to1)) : 0;
  buf.writeFloatLE(clamped, 1);
  return buf;
}

export function encodeNativeStartCommand(startTimeSec: number): Buffer {
  const buf = Buffer.allocUnsafe(9);
  buf[0] = 2;
  buf.writeDoubleLE(Math.max(0, startTimeSec), 1);
  return buf;
}

export function encodeNativeDspParamsCommand(params: NativeDspCommandParams): Buffer {
  const buf = Buffer.allocUnsafe(22);
  buf[0] = 3;
  buf.writeFloatLE(params.gainDb ?? 0, 1);
  buf.writeFloatLE(params.balance ?? 0, 5);
  buf.writeFloatLE(params.delayMs ?? 0, 9);
  buf.writeFloatLE(params.limiterCeilingDb ?? -0.3, 13);
  buf.writeFloatLE(params.driftPpm ?? 0, 17);
  let flags = 0;
  if (params.phaseInvert) flags |= 1;
  if (params.bypass) flags |= 2;
  if (params.instant) flags |= 4;
  buf[21] = flags;
  return buf;
}

export function encodeNativeBiquadBandCommand(
  bandIdx: number,
  enabled: boolean,
  coeffs: {
    readonly b0: number;
    readonly b1: number;
    readonly b2: number;
    readonly a1: number;
    readonly a2: number;
  },
): Buffer {
  const buf = Buffer.allocUnsafe(23);
  buf[0] = 4;
  buf[1] = Math.max(0, Math.min(7, Math.round(bandIdx)));
  buf[2] = enabled ? 1 : 0;
  buf.writeFloatLE(coeffs.b0, 3);
  buf.writeFloatLE(coeffs.b1, 7);
  buf.writeFloatLE(coeffs.b2, 11);
  buf.writeFloatLE(coeffs.a1, 15);
  buf.writeFloatLE(coeffs.a2, 19);
  return buf;
}

export function encodeNativeChannelMatrixCommand(
  inChannels: number,
  outChannels: number,
  cells: readonly ChannelMatrixCell[],
  enabled = true,
): Buffer {
  const inCh = Math.max(1, Math.min(12, Math.round(inChannels)));
  const outCh = Math.max(1, Math.min(12, Math.round(outChannels)));
  const gains = new Float32Array(inCh * outCh);
  for (const cell of cells) {
    if (
      cell.inputChannel >= 0 &&
      cell.inputChannel < inCh &&
      cell.outputChannel >= 0 &&
      cell.outputChannel < outCh
    ) {
      const sign = cell.invertPolarity ? -1 : 1;
      gains[cell.outputChannel * inCh + cell.inputChannel] = cell.gainLinear * sign;
    }
  }
  const buf = Buffer.allocUnsafe(4 + gains.length * 4);
  buf[0] = 5;
  buf[1] = inCh;
  buf[2] = outCh;
  buf[3] = enabled ? 1 : 0;
  for (let i = 0; i < gains.length; i++) {
    buf.writeFloatLE(gains[i]!, 4 + i * 4);
  }
  return buf;
}

export function encodeNativePcmPacket(ptsSec: number, interleavedFloat32: Float32Array): Buffer {
  const payloadLen = 8 + interleavedFloat32.length * 4;
  const buf = Buffer.allocUnsafe(4 + payloadLen);
  buf.writeUInt32LE(payloadLen, 0);
  buf.writeDoubleLE(ptsSec, 4);
  for (let i = 0; i < interleavedFloat32.length; i++) {
    buf.writeFloatLE(interleavedFloat32[i] ?? 0, 12 + i * 4);
  }
  return buf;
}

export interface NativePlaybackDrainTelemetry {
  readonly renderedFrames: number;
  readonly droppedStale: number;
  readonly underruns: number;
  readonly maxCallbackUs: number;
}

/**
 * Production native real-time DSP & multichannel graph runner controlling `haus-media-output`
 * via binary stdin commands (DSP/EQ/matrix/VBAP) and binary fd 3 PCM packets (zero JSON PCM).
 */
export class NativeRealtimeAudioGraphRunner {
  private readonly child: ChildProcess;
  private readonly fd3: Writable;
  private readonly stdin: Writable;
  private readonly readyPromise: Promise<void>;
  private readonly endedPromise: Promise<NativePlaybackDrainTelemetry>;
  private readonly sampleRate: number;
  private readonly inChannels: number;
  private started = false;
  private framesSubmitted = 0;

  private constructor(child: ChildProcess, sampleRate: number, inChannels: number) {
    this.child = child;
    this.sampleRate = sampleRate;
    this.inChannels = inChannels;
    const pcm = child.stdio[3] as Writable | null;
    if (!pcm || !child.stdin || !child.stdout) {
      child.kill('SIGKILL');
      throw new Error('native_audio_runner_missing_pipes');
    }
    this.fd3 = pcm;
    this.stdin = child.stdin;

    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    this.readyPromise = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    let resolveEnded!: (t: NativePlaybackDrainTelemetry) => void;
    let rejectEnded!: (err: Error) => void;
    this.endedPromise = new Promise((res, rej) => {
      resolveEnded = res;
      rejectEnded = rej;
    });
    void this.endedPromise.catch(() => undefined);

    let lineBuf = '';
    child.stdout.on('data', (chunk: Buffer) => {
      lineBuf += chunk.toString('utf8');
      for (;;) {
        const nl = lineBuf.indexOf('\n');
        if (nl < 0) break;
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.type === 'ready') resolveReady();
          else if (msg.type === 'unavailable') {
            const err = new Error(String(msg.reason ?? 'native_audio_unavailable'));
            rejectReady(err);
            rejectEnded(err);
          } else if (msg.type === 'ended') {
            resolveEnded({
              renderedFrames: Number(msg.renderedFrames ?? 0),
              droppedStale: Number(msg.droppedStale ?? 0),
              underruns: Number(msg.underruns ?? 0),
              maxCallbackUs: Number(msg.maxCallbackUs ?? 0),
            });
          }
        } catch {
          // Ignore non-JSON diagnostic lines
        }
      }
    });
    child.once('error', (err) => {
      rejectReady(err);
      rejectEnded(err);
    });
  }

  static async start(options: {
    readonly binaryPath: string;
    readonly sampleRate?: number;
    readonly inChannels?: number;
    readonly outChannels?: number;
    readonly loopbackSinkPath?: string;
    readonly testNull?: boolean;
  }): Promise<NativeRealtimeAudioGraphRunner> {
    const sampleRate = options.sampleRate ?? 48000;
    const outChannels = options.outChannels ?? 2;
    const inChannels = options.inChannels ?? outChannels;
    const args: string[] = [
      '--sample-rate',
      String(sampleRate),
      '--in-channels',
      String(inChannels),
      '--channels',
      String(outChannels),
    ];
    if (options.loopbackSinkPath) args.push('--loopback-sink', options.loopbackSinkPath);
    if (options.testNull || !options.loopbackSinkPath) args.push('--test-null');

    const child = spawn(options.binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      shell: false,
    });
    const runner = new NativeRealtimeAudioGraphRunner(child, sampleRate, inChannels);
    await runner.readyPromise;
    runner.setVolume(1.0);
    return runner;
  }

  setVolume(volume0to1: number): void {
    this.stdin.write(encodeNativeVolumeCommand(volume0to1));
  }

  applyDspConfig(cfg: DspNodeConfig, instant = true): void {
    this.stdin.write(
      encodeNativeDspParamsCommand({
        gainDb: cfg.gainDb,
        balance: cfg.balance,
        phaseInvert: Boolean(cfg.phaseInvert),
        delayMs: cfg.delayMs,
        limiterCeilingDb: cfg.limiterCeilingDb ?? -0.3,
        bypass: Boolean(cfg.bitPerfectBypass),
        instant,
      }),
    );
    for (let i = 0; i < Math.min(8, cfg.eqBands.length); i++) {
      const band = cfg.eqBands[i]!;
      const coeffs = computeBiquadCoefficients(band, this.sampleRate);
      this.stdin.write(encodeNativeBiquadBandCommand(i, band.enabled, coeffs));
    }
  }

  applyChannelMatrix(
    inChannels: number,
    outChannels: number,
    cells: readonly ChannelMatrixCell[],
    enabled = true,
  ): void {
    this.stdin.write(encodeNativeChannelMatrixCommand(inChannels, outChannels, cells, enabled));
  }

  async writePcm(interleavedFloat32: Float32Array, ptsSec?: number): Promise<void> {
    const frames = Math.floor(interleavedFloat32.length / this.inChannels);
    const t = ptsSec ?? this.framesSubmitted / this.sampleRate;
    const maxSamplesPerPkt = Math.floor(64000 / (this.inChannels * 4)) * this.inChannels;
    for (let off = 0; off < interleavedFloat32.length; off += maxSamplesPerPkt) {
      const slice = interleavedFloat32.subarray(
        off,
        Math.min(interleavedFloat32.length, off + maxSamplesPerPkt),
      );
      const pktPts = t + off / (this.inChannels * this.sampleRate);
      const pkt = encodeNativePcmPacket(pktPts, slice);
      await new Promise<void>((resolve, reject) =>
        this.fd3.write(pkt, (err) => (err ? reject(err) : resolve())),
      );
    }
    this.framesSubmitted += frames;
    if (!this.started) {
      this.started = true;
      this.stdin.write(encodeNativeStartCommand(0));
    }
  }

  async drainAndClose(): Promise<NativePlaybackDrainTelemetry> {
    if (!this.started) {
      this.started = true;
      this.stdin.write(encodeNativeStartCommand(0));
    }
    this.fd3.end();
    const telemetry = await this.endedPromise;
    this.stdin.end();
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null) resolve();
      else this.child.once('exit', () => resolve());
    });
    return telemetry;
  }

  kill(): void {
    if (this.child.exitCode === null) this.child.kill('SIGKILL');
  }
}
