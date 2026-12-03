/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { ChannelMatrixCell, DspNodeConfig } from '@haus/core/media';
import { computeBiquadCoefficients } from '../dsp/biquad.js';
import {
  encodeNativeBiquadBandCommand,
  encodeNativeChannelMatrixCommand,
  encodeNativeDspParamsCommand,
  encodeNativePcmPacket,
  encodeNativeVolumeCommand,
} from './native-engine.js';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the bundled native `haus-media-output` executable from explicit override,
 * `HAUS_AUDIO_OUTPUT_BIN`, packaged desktop resources, or monorepo native build caches.
 */
export function resolveNativeAudioBinaryPath(explicitPath?: string): string | undefined {
  const exe = process.platform === 'win32' ? 'haus-media-output.exe' : 'haus-media-output';
  const candidates: string[] = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.env.HAUS_AUDIO_OUTPUT_BIN) candidates.push(process.env.HAUS_AUDIO_OUTPUT_BIN);

  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resPath === 'string' && resPath.length > 0) {
    candidates.push(join(resPath, 'media', exe));
    candidates.push(join(resPath, 'media', `${process.platform}-${process.arch}`, exe));
  }

  let cursor = HERE;
  for (let depth = 0; depth < 7; depth++) {
    candidates.push(
      join(cursor, '.cache', 'media-audio', `${process.platform}-${process.arch}`, exe),
      join(cursor, '.cache', 'media-native', exe),
      join(cursor, '.cache', 'media-tests', exe),
    );
    const parent = resolve(cursor, '..');
    if (parent === cursor) break;
    cursor = parent;
  }

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return undefined;
}

export interface NativeDspPipeTelemetry {
  readonly renderedFrames: number;
  readonly maxBlockUs: number;
  readonly maxDelayMs: number;
  readonly currentDelayMs: number;
  readonly currentDriftPpm: number;
  readonly resamplerGroupDelayFrames: number;
}

interface PendingBlock {
  readonly resolve: (samples: Float32Array) => void;
  readonly reject: (err: Error) => void;
}

/**
 * Real-time production native C++ DSP worker over binary IPC (`haus-media-output --dsp-pipe`).
 * Processes multi-channel M×N routing/VBAP matrices, 8-band biquad EQ, delay lines, adaptive
 * Hermite drift resampling, gain/balance/polarity, and brickwall limiting inside C++ `NativeDspGraph`
 * and streams processed Float32 PCM back to network protocol senders (`MediaSenderSessionPool`).
 */
export class NativeDspPipeProcessor {
  private readonly child: ChildProcess;
  private readonly stdin: Writable;
  private readonly fd3: Writable;
  private readonly readyPromise: Promise<void>;
  private readonly endedPromise: Promise<NativeDspPipeTelemetry>;
  private readonly pendingBlocks: PendingBlock[] = [];
  private stdoutBuf: Buffer = Buffer.alloc(0);
  private closed = false;
  private lastDspCfg?: DspNodeConfig;
  private currentDelayMs = 0;
  private currentDriftPpm = 0;
  private maxDelayMs = 4000;
  private resamplerGroupDelayFrames = 7.5;
  private lastMaxBlockUs = 0;
  private totalRenderedFrames = 0;

  private constructor(
    child: ChildProcess,
    readonly sampleRate: number,
    readonly inChannels: number,
    readonly outChannels: number,
  ) {
    this.child = child;
    const fd3 = child.stdio[3] as Writable | null;
    if (!fd3 || !child.stdin || !child.stdout || !child.stderr) {
      child.kill('SIGKILL');
      throw new Error('native_dsp_pipe_missing_streams');
    }
    this.stdin = child.stdin;
    this.fd3 = fd3;

    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    this.readyPromise = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    let resolveEnded!: (t: NativeDspPipeTelemetry) => void;
    this.endedPromise = new Promise((res) => {
      resolveEnded = res;
    });

    let errLineBuf = '';
    child.stderr.on('data', (chunk: Buffer) => {
      errLineBuf += chunk.toString('utf8');
      for (;;) {
        const nl = errLineBuf.indexOf('\n');
        if (nl < 0) break;
        const line = errLineBuf.slice(0, nl).trim();
        errLineBuf = errLineBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.type === 'ready') {
            if (typeof msg.maxDelayMs === 'number' && Number.isFinite(msg.maxDelayMs)) {
              this.maxDelayMs = msg.maxDelayMs;
            }
            if (
              typeof msg.resamplerGroupDelayFrames === 'number' &&
              Number.isFinite(msg.resamplerGroupDelayFrames)
            ) {
              this.resamplerGroupDelayFrames = msg.resamplerGroupDelayFrames;
            }
            resolveReady();
          } else if (msg.type === 'ended') {
            this.totalRenderedFrames = Number(msg.renderedFrames ?? this.totalRenderedFrames);
            this.lastMaxBlockUs = Number(msg.maxBlockUs ?? this.lastMaxBlockUs);
            resolveEnded(this.telemetry());
          }
        } catch {
          // Ignore non-JSON stderr diagnostics
        }
      }
    });

    child.stdout.on('data', (chunk: Buffer) => {
      this.stdoutBuf = this.stdoutBuf.length === 0 ? chunk : Buffer.concat([this.stdoutBuf, chunk]);
      while (this.stdoutBuf.length >= 4) {
        const payloadLen = this.stdoutBuf.readUInt32LE(0);
        if (payloadLen < 8 || payloadLen > 81920) {
          this.failAll(new Error('native_dsp_pipe_invalid_packet'));
          return;
        }
        if (this.stdoutBuf.length < 4 + payloadLen) break;
        const pcmBytes = this.stdoutBuf.subarray(12, 4 + payloadLen);
        this.stdoutBuf = this.stdoutBuf.subarray(4 + payloadLen);
        const floatCount = Math.floor(pcmBytes.byteLength / 4);
        const out = new Float32Array(floatCount);
        for (let i = 0; i < floatCount; i++) out[i] = pcmBytes.readFloatLE(i * 4);
        this.totalRenderedFrames += Math.floor(floatCount / Math.max(1, this.outChannels));
        this.pendingBlocks.shift()?.resolve(out);
      }
    });

    child.once('error', (err) => {
      rejectReady(err);
      this.failAll(err);
    });
    child.once('exit', () => {
      resolveEnded(this.telemetry());
      this.failAll(new Error('native_dsp_pipe_exited'));
    });
  }

  private failAll(err: Error): void {
    this.closed = true;
    while (this.pendingBlocks.length > 0) {
      this.pendingBlocks.shift()?.reject(err);
    }
  }

  static async start(options: {
    readonly binaryPath?: string;
    readonly sampleRate?: number;
    readonly inChannels?: number;
    readonly outChannels?: number;
  }): Promise<NativeDspPipeProcessor> {
    const bin = resolveNativeAudioBinaryPath(options.binaryPath);
    if (!bin) throw new Error('native_audio_binary_not_found');
    const sampleRate = options.sampleRate ?? 48000;
    const inChannels = Math.max(1, Math.min(12, Math.round(options.inChannels ?? 2)));
    const outChannels = Math.max(1, Math.min(12, Math.round(options.outChannels ?? inChannels)));
    const child = spawn(
      bin,
      [
        '--dsp-pipe',
        '--sample-rate',
        String(sampleRate),
        '--in-channels',
        String(inChannels),
        '--channels',
        String(outChannels),
      ],
      { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], shell: false },
    );
    const proc = new NativeDspPipeProcessor(child, sampleRate, inChannels, outChannels);
    await proc.readyPromise;
    return proc;
  }

  setVolume(volume0to1: number, instant = false): void {
    if (this.closed) return;
    this.stdin.write(encodeNativeVolumeCommand(volume0to1, instant));
  }

  applyDspConfig(cfg: DspNodeConfig, instant = true): void {
    if (this.closed) return;
    this.lastDspCfg = cfg;
    this.currentDelayMs = Math.max(0, Math.min(this.maxDelayMs, cfg.delayMs));
    this.stdin.write(
      encodeNativeDspParamsCommand({
        gainDb: cfg.gainDb,
        balance: cfg.balance,
        phaseInvert: Boolean(cfg.phaseInvert),
        delayMs: this.currentDelayMs,
        limiterCeilingDb: cfg.limiterCeilingDb ?? -0.3,
        driftPpm: this.currentDriftPpm,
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

  /**
   * Smoothly adjusts per-sink compensation delay inside native C++ `SmoothDelayLine`
   * (up to `maxDelayMs`, default 4000 ms). Non-instant updates trigger click-free
   * Hann-windowed dual-tap crossfading on the native RT audio path.
   */
  setDelayMs(delayMs: number, instant = false): void {
    if (this.closed) return;
    const clamped = Math.max(0, Math.min(this.maxDelayMs, Number.isFinite(delayMs) ? delayMs : 0));
    this.currentDelayMs = clamped;
    const cfg = this.lastDspCfg;
    this.stdin.write(
      encodeNativeDspParamsCommand({
        gainDb: cfg?.gainDb ?? 0,
        balance: cfg?.balance ?? 0,
        phaseInvert: Boolean(cfg?.phaseInvert),
        delayMs: this.currentDelayMs,
        limiterCeilingDb: cfg?.limiterCeilingDb ?? -0.3,
        driftPpm: this.currentDriftPpm,
        bypass: Boolean(cfg?.bitPerfectBypass),
        instant,
      }),
    );
  }

  setDriftPpm(driftPpm: number): void {
    if (this.closed) return;
    this.currentDriftPpm = Math.max(-500, Math.min(500, driftPpm));
    const cfg = this.lastDspCfg;
    this.stdin.write(
      encodeNativeDspParamsCommand({
        gainDb: cfg?.gainDb ?? 0,
        balance: cfg?.balance ?? 0,
        phaseInvert: Boolean(cfg?.phaseInvert),
        delayMs: this.currentDelayMs,
        limiterCeilingDb: cfg?.limiterCeilingDb ?? -0.3,
        driftPpm: this.currentDriftPpm,
        bypass: Boolean(cfg?.bitPerfectBypass),
        instant: false,
      }),
    );
  }

  applyChannelMatrix(
    inChannels: number,
    outChannels: number,
    cells: readonly ChannelMatrixCell[],
    enabled = true,
  ): void {
    if (this.closed) return;
    this.stdin.write(encodeNativeChannelMatrixCommand(inChannels, outChannels, cells, enabled));
  }

  async processBlock(interleavedFloat32: Float32Array, ptsSec: number): Promise<Float32Array> {
    if (this.closed) throw new Error('native_dsp_pipe_closed');
    const maxSamples = Math.floor(64000 / (this.inChannels * 4)) * this.inChannels;
    if (interleavedFloat32.length <= maxSamples) {
      return this.sendSinglePacket(interleavedFloat32, ptsSec);
    }
    const parts: Float32Array[] = [];
    let total = 0;
    for (let off = 0; off < interleavedFloat32.length; off += maxSamples) {
      const slice = interleavedFloat32.subarray(
        off,
        Math.min(interleavedFloat32.length, off + maxSamples),
      );
      const part = await this.sendSinglePacket(
        slice,
        ptsSec + off / (this.inChannels * this.sampleRate),
      );
      parts.push(part);
      total += part.length;
    }
    const merged = new Float32Array(total);
    let cursor = 0;
    for (const p of parts) {
      merged.set(p, cursor);
      cursor += p.length;
    }
    return merged;
  }

  private sendSinglePacket(slice: Float32Array, ptsSec: number): Promise<Float32Array> {
    return new Promise<Float32Array>((resolve, reject) => {
      this.pendingBlocks.push({ resolve, reject });
      const pkt = encodeNativePcmPacket(ptsSec, slice);
      this.fd3.write(pkt, (err) => {
        if (err) this.failAll(err);
      });
    });
  }

  telemetry(): NativeDspPipeTelemetry {
    return {
      renderedFrames: this.totalRenderedFrames,
      maxBlockUs: this.lastMaxBlockUs,
      maxDelayMs: this.maxDelayMs,
      currentDelayMs: this.currentDelayMs,
      currentDriftPpm: this.currentDriftPpm,
      resamplerGroupDelayFrames: this.resamplerGroupDelayFrames,
    };
  }

  async close(): Promise<NativeDspPipeTelemetry> {
    if (this.closed) return this.telemetry();
    this.closed = true;
    this.stdin.end();
    this.fd3.end();
    const res = await Promise.race([
      this.endedPromise,
      new Promise<NativeDspPipeTelemetry>((r) =>
        setTimeout(() => r(this.telemetry()), 1200),
      ),
    ]);
    if (this.child.exitCode === null) this.child.kill('SIGKILL');
    return res;
  }
}
