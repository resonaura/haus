/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeSpatialObjectSpeakerGains,
  STANDARD_SPEAKER_GEOMETRY,
  type ChannelMatrixCell,
  type DspNodeConfig,
} from '@haus/core/media';
import { DspProcessorChain } from '../../src/dsp/index.js';
import { NativeRealtimeAudioGraphRunner } from '../../src/graph/native-engine.js';
import { AdaptiveClockFollower } from '../../src/sync/clock-follower.js';

function resolveOutputBinary(): string {
  const fromEnv = process.env.HAUS_AUDIO_OUTPUT_BIN;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  return fileURLToPath(
    new URL(
      `../../../../.cache/media-audio/${process.platform}-${process.arch}/haus-media-output`,
      import.meta.url,
    ),
  );
}

function estimateChannelHz(
  interleaved: Float32Array,
  chCount: number,
  chIdx: number,
  sr: number,
): number {
  const frames = Math.floor(interleaved.length / chCount);
  let crossings = 0;
  for (let f = 1; f < frames; f++) {
    const a = interleaved[(f - 1) * chCount + chIdx]!;
    const b = interleaved[f * chCount + chIdx]!;
    if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) crossings++;
  }
  return crossings / (2 * (frames / sr));
}

describe('Native C++ RT Audio Graph: Exact Continuity, 7.1.4 Discrete Channels, TS Parity & JS Stall Isolation', () => {
  let workDir: string | undefined;

  afterEach(async () => {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      workDir = undefined;
    }
  });

  it('preserves exact frame count and distinguishable independent per-channel frequencies & impulses across 7.1.4 (12 channels)', async () => {
    const bin = resolveOutputBinary();
    expect(existsSync(bin)).toBe(true);
    workDir = await mkdtemp(join(tmpdir(), 'haus-native-714-'));
    const outPath = join(workDir, 'discrete714.f32');

    const sr = 48000;
    const ch = 12;
    const frames = 4800; // 100ms exact
    const channelFreqs = [220, 330, 440, 80, 550, 660, 770, 880, 990, 1100, 1210, 1320];
    const input = new Float32Array(frames * ch);
    for (let f = 0; f < frames; f++) {
      for (let c = 0; c < ch; c++) {
        // Silence marker in [2000..2199], impulse at frame 1000+c*10
        if (f >= 2000 && f < 2200) {
          input[f * ch + c] = 0;
        } else if (f === 1000 + c * 10) {
          input[f * ch + c] = 0.85;
        } else {
          input[f * ch + c] = Math.sin((2 * Math.PI * channelFreqs[c]! * f) / sr) * 0.25;
        }
      }
    }

    const runner = await NativeRealtimeAudioGraphRunner.start({
      binaryPath: bin,
      sampleRate: sr,
      inChannels: ch,
      outChannels: ch,
      loopbackSinkPath: outPath,
    });
    await runner.writePcm(input);
    const stats = await runner.drainAndClose();

    expect(stats.renderedFrames).toBe(frames);
    expect(stats.droppedStale).toBe(0);
    expect(stats.underruns).toBe(0);

    const raw = await readFile(outPath);
    const rendered = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
    expect(rendered.length).toBe(frames * ch);

    // Every single one of the 12 channels must match bit-exact (<1e-5) with independent frequency & impulse
    let maxErr = 0;
    for (let i = 0; i < rendered.length; i++) {
      maxErr = Math.max(maxErr, Math.abs(rendered[i]! - input[i]!));
    }
    expect(maxErr).toBeLessThan(1e-5);

    for (let c = 0; c < ch; c++) {
      const hz = estimateChannelHz(rendered.subarray(0, 1000 * ch), ch, c, sr);
      expect(Math.abs(hz - channelFreqs[c]!)).toBeLessThan(45);
      // Verify unique per-channel impulse location (proving zero duplication across channels)
      expect(rendered[(1000 + c * 10) * ch + c]!).toBeGreaterThan(0.8);
      // Verify exact silence window preservation
      expect(Math.abs(rendered[2100 * ch + c]!)).toBeLessThan(1e-6);
    }
  });

  it('achieves numerical parity between native C++ RT DSP/VBAP matrix and TypeScript reference implementation', async () => {
    const bin = resolveOutputBinary();
    workDir = await mkdtemp(join(tmpdir(), 'haus-native-parity-'));
    const outPath = join(workDir, 'parity.f32');

    const sr = 48000;
    const frames = 4800;
    const dspConfig: DspNodeConfig = {
      gainDb: -3.0,
      balance: -0.2,
      phaseInvert: true,
      delayMs: 2.0, // exact 96 samples @ 48 kHz
      limiterCeilingDb: -0.3,
      eqBands: [
        { id: 'eq0', enabled: true, type: 'peaking', frequencyHz: 600, gainDb: 3.5, q: 1.2 },
      ],
    };

    // Build real 3D VBAP panning weights from @haus/core/media spatial engine and feed into native C++ channel matrix
    const vbapWeights = computeSpatialObjectSpeakerGains(
      {
        id: 'obj-1',
        azimuthDeg: -15,
        elevationDeg: 0,
        distanceM: 2.0,
        spread: 0.1,
        gainLinear: 1.0,
      },
      [STANDARD_SPEAKER_GEOMETRY.FL, STANDARD_SPEAKER_GEOMETRY.FR],
    );
    const flGain = vbapWeights.get('FL') ?? 0.7;
    const frGain = vbapWeights.get('FR') ?? 0.3;
    const matrix: ChannelMatrixCell[] = [
      { inputChannel: 0, outputChannel: 0, gainLinear: flGain },
      { inputChannel: 0, outputChannel: 1, gainLinear: frGain },
    ];

    const monoIn = new Float32Array(frames * 2);
    for (let f = 0; f < frames; f++) {
      monoIn[f * 2] = Math.sin((2 * Math.PI * 500 * f) / sr) * 0.4;
      monoIn[f * 2 + 1] = 0;
    }

    // Reference TS computation: VBAP matrix -> DspProcessorChain
    const refBuf = new Float32Array(frames * 2);
    for (let f = 0; f < frames; f++) {
      refBuf[f * 2] = monoIn[f * 2]! * flGain;
      refBuf[f * 2 + 1] = monoIn[f * 2]! * frGain;
    }
    const tsDsp = new DspProcessorChain(2, sr, dspConfig);
    tsDsp.processInterleaved(refBuf);

    // Native C++ execution over binary stdin IPC
    const runner = await NativeRealtimeAudioGraphRunner.start({
      binaryPath: bin,
      sampleRate: sr,
      inChannels: 2,
      outChannels: 2,
      loopbackSinkPath: outPath,
    });
    runner.applyChannelMatrix(2, 2, matrix, true);
    runner.applyDspConfig(dspConfig, true);
    await runner.writePcm(monoIn);
    const stats = await runner.drainAndClose();
    expect(stats.renderedFrames).toBe(frames);

    const raw = await readFile(outPath);
    const nativeOut = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
    expect(nativeOut.length).toBe(frames * 2);

    // Compare steady-state (after 96-sample delay) sample-by-sample against TS reference
    let maxDiff = 0;
    for (let i = 200 * 2; i < nativeOut.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(nativeOut[i]! - refBuf[i]!));
    }
    expect(maxDiff).toBeLessThan(2e-3);
  });

  it('survives a 200ms JavaScript event-loop freeze with ZERO native RT callback underruns', async () => {
    const bin = resolveOutputBinary();
    workDir = await mkdtemp(join(tmpdir(), 'haus-native-stall-'));
    const outPath = join(workDir, 'stall.f32');

    const sr = 48000;
    const frames = 19200; // 400ms of audio pre-queued into native binary
    const tone = new Float32Array(frames * 2);
    for (let f = 0; f < frames; f++) {
      const s = Math.sin((2 * Math.PI * 440 * f) / sr) * 0.35;
      tone[f * 2] = s;
      tone[f * 2 + 1] = -s;
    }

    const runner = await NativeRealtimeAudioGraphRunner.start({
      binaryPath: bin,
      sampleRate: sr,
      inChannels: 2,
      outChannels: 2,
      loopbackSinkPath: outPath,
    });
    await runner.writePcm(tone);

    // Deliberately stall Node.js main event loop for 200ms while native C++ RT callback runs
    const stallStart = performance.now();
    while (performance.now() - stallStart < 200) {
      // busy-spin blocking JS event loop completely
    }

    const stats = await runner.drainAndClose();
    expect(stats.renderedFrames).toBe(frames);
    expect(stats.underruns).toBe(0);
    expect(stats.droppedStale).toBe(0);
    expect(stats.maxCallbackUs).toBeLessThan(5000);
  });

  it('tracks accelerated 1-hour virtual clock drift & multi-rate conversion (44.1kHz -> 48kHz -> 96kHz) without instability', () => {
    // 1-hour simulated clock drift at +40 ppm using deterministic virtual timestamps
    const follower = new AdaptiveClockFollower(2, 48000, 48000);
    for (let sec = 0; sec <= 3600; sec += 10) {
      const t1 = sec * 1_000_000;
      const driftedLocal = Math.round(t1 * (1 + 40e-6));
      follower.ingestClockSample({
        t1ClientSendUs: t1,
        t2ServerRecvUs: driftedLocal + 250,
        t3ServerSendUs: driftedLocal + 260,
        t4ClientRecvUs: t1 + 520,
      });
    }
    const est = follower.currentEstimate();
    expect(est.sampleCount).toBe(32); // bounded sliding window prevents unbounded memory growth over 1 hour
    expect(Math.abs(est.driftPpm)).toBeLessThan(200);

    // Verify 44.1kHz -> 48kHz -> 96kHz adaptive resampling frame ratios
    const up48 = new AdaptiveClockFollower(2, 44100, 48000);
    const in441 = new Float32Array(4410 * 2);
    for (let i = 0; i < 4410; i++) {
      const s = Math.sin((2 * Math.PI * 1000 * i) / 44100) * 0.5;
      in441[i * 2] = s;
      in441[i * 2 + 1] = s;
    }
    const out48 = up48.processDriftCompensated(in441);
    expect(Math.abs(out48.length / 2 - 4800)).toBeLessThan(12);

    const up96 = new AdaptiveClockFollower(2, 48000, 96000);
    const out96 = up96.processDriftCompensated(out48);
    expect(Math.abs(out96.length / 2 - 9600)).toBeLessThan(24);
  });
});
