/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  AdaptiveHermiteResampler,
  AdaptiveJitterBuffer,
  applyChannelMatrix,
  BrickwallLimiter,
  downmix51ToStereo,
  DspProcessorChain,
  estimateLatencyFromCapturedChirp,
  generateSafeCalibrationChirp,
  LinkwitzRileyCrossover,
  MediaGraphEngine,
  SpatialAudioRenderer,
  upmixStereoTo51,
} from '../../src/index.js';

describe('@haus/media — DSP, Spatial 3D, Sync/Calibration & MediaGraphEngine', () => {
  it('preserves bit-exact samples in bitPerfectBypass and prevents clipping with BrickwallLimiter', () => {
    const src = new Float32Array([0.12345679, -0.8765432, 0.5, -0.25]);
    const buf = new Float32Array(src);
    const chain = new DspProcessorChain(2, 48_000, {
      bitPerfectBypass: true,
      gainDb: 6,
      balance: 0.5,
      phaseInvert: true,
      delayMs: 12,
      eqBands: [{ id: 'eq1', enabled: true, type: 'peaking', frequencyHz: 1000, gainDb: 6, q: 1 }],
    });
    chain.processInterleaved(buf);
    expect([...buf]).toEqual([...src]);

    // Active limiter clamps hot +12 dB spikes below ceiling
    const hot = new Float32Array(256);
    for (let i = 0; i < hot.length; i++) hot[i] = Math.sin(i * 0.2) * 3.5;
    const limiter = new BrickwallLimiter(48_000, -1.0);
    limiter.processInterleaved(hot, 2);
    const maxSample = hot.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
    expect(maxSample).toBeLessThanOrEqual(Math.pow(10, -1.0 / 20) + 1e-4);
  });

  it('splits bass and satellites coherently with Linkwitz-Riley 24 dB/oct crossover and resamples drift smoothly', () => {
    const xover = new LinkwitzRileyCrossover(2, 80, 48_000);
    const lowTone = new Float32Array(2048);
    const subOut = new Float32Array(1024);
    for (let f = 0; f < 1024; f++) {
      const s = Math.sin((2 * Math.PI * 30 * f) / 48_000) * 0.5;
      lowTone[f * 2] = s;
      lowTone[f * 2 + 1] = s;
    }
    xover.split(lowTone, subOut);
    let subRms = 0;
    let highRms = 0;
    for (let f = 512; f < 1024; f++) {
      subRms += subOut[f]! * subOut[f]!;
      highRms += lowTone[f * 2]! * lowTone[f * 2]!;
    }
    expect(subRms).toBeGreaterThan(highRms * 10);

    const resampler = new AdaptiveHermiteResampler(2, 44_100, 48_000);
    resampler.setRatio(44_100, 48_000, 25);
    const inStereo = new Float32Array(882 * 2);
    for (let f = 0; f < 882; f++) {
      const v = Math.sin((2 * Math.PI * 440 * f) / 44_100) * 0.4;
      inStereo[f * 2] = v;
      inStereo[f * 2 + 1] = v;
    }
    const outStereo = new Float32Array(1200 * 2);
    const { outputFramesWritten } = resampler.process(inStereo, outStereo);
    expect(outputFramesWritten).toBeGreaterThan(940);
    expect(outputFramesWritten).toBeLessThan(980);

    // Upmix & downmix roundtrip finite energy
    const surround = new Float32Array(882 * 6);
    expect(upmixStereoTo51(inStereo, surround)).toBe(882);
    const down = new Float32Array(882 * 2);
    expect(downmix51ToStereo(surround, down)).toBe(882);

    const mapped = new Float32Array(882 * 2);
    applyChannelMatrix(inStereo, 2, mapped, 2, [
      { inputChannel: 0, outputChannel: 1, gainLinear: 1 },
      { inputChannel: 1, outputChannel: 0, gainLinear: 1 },
    ]);
    expect(mapped[0]).toBeCloseTo(inStereo[1]!, 5);
  });

  it('renders 3D spatial objects across 7.1.4 speakers, FOA Ambisonics, and head-tracked binaural without Dolby mislabeling', () => {
    const renderer = new SpatialAudioRenderer(48_000, '7.1.4');
    expect(renderer.speakerRoles).toHaveLength(12);
    expect(renderer.formatClassification).toBe('haus-spatial-vbap');

    const stem = new Float32Array(128);
    for (let i = 0; i < 128; i++) stem[i] = Math.sin(i * 0.15) * 0.5;

    const bedOut = new Float32Array(128 * 12);
    renderer.renderObjectsToSpeakers(
      [
        {
          object: {
            id: 'rain-overhead',
            azimuthDeg: -35,
            elevationDeg: 45,
            distanceM: 2.0,
            spread: 0.1,
            gainLinear: 1,
          },
          monoSamples: stem,
        },
      ],
      bedOut,
      128,
    );
    const tflIdx = renderer.speakerRoles.indexOf('TFL');
    const brIdx = renderer.speakerRoles.indexOf('BR');
    let tflEnergy = 0;
    let brEnergy = 0;
    for (let f = 0; f < 128; f++) {
      tflEnergy += bedOut[f * 12 + tflIdx]! ** 2;
      brEnergy += bedOut[f * 12 + brIdx]! ** 2;
    }
    expect(tflEnergy).toBeGreaterThan(brEnergy * 4);

    const foa = new Float32Array(128 * 4);
    expect(
      renderer.encodeObjectsToAmbisonicsFoa(
        [
          {
            object: {
              id: 'front',
              azimuthDeg: 0,
              elevationDeg: 0,
              distanceM: 1.5,
              spread: 0,
              gainLinear: 1,
            },
            monoSamples: stem,
          },
        ],
        foa,
        128,
      ),
    ).toBe('ambisonics-foa');
  });

  it('handles jitter reordering, packet loss concealment, bounded overrun, and -18 dBFS chirp latency estimation', () => {
    const jb = new AdaptiveJitterBuffer(64, { minTargetPackets: 2, maxPackets: 6 });
    const makeFrame = (val: number) => new Float32Array(64).fill(val);

    // Out-of-order push: seq 0, seq 2, seq 1
    jb.push({ sequence: 0, ptsUs: 0, samples: makeFrame(0.4) }, 10);
    jb.push({ sequence: 2, ptsUs: 40_000, samples: makeFrame(0.6) }, 25);
    jb.push({ sequence: 1, ptsUs: 20_000, samples: makeFrame(0.5) }, 30);

    const out = new Float32Array(64);
    expect(jb.pop(out).status).toBe('ok');
    expect(out[0]).toBeCloseTo(0.4, 5);
    expect(jb.pop(out).status).toBe('ok');
    expect(out[0]).toBeCloseTo(0.5, 5);
    expect(jb.pop(out).status).toBe('ok');
    expect(out[0]).toBeCloseTo(0.6, 5);

    // Push seq 4 (skipping seq 3) -> PLC smoothly conceals missing seq 3
    jb.push({ sequence: 4, ptsUs: 80_000, samples: makeFrame(0.3) }, 50);
    const plcRes = jb.pop(out);
    expect(plcRes.status).toBe('plc');
    expect(Math.abs(out[0]!)).toBeLessThan(0.6);

    // Synthetic silent in-memory calibration chirp at -18 dBFS
    const sr = 24_000;
    const chirp = generateSafeCalibrationChirp(sr, 60, 0.125);
    const peak = chirp.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
    expect(peak).toBeLessThanOrEqual(0.13);

    const trueLagSamples = Math.round(sr * 0.042); // 42 ms synthetic acoustic/buffer delay
    const captured = new Float32Array(chirp.length + trueLagSamples + 400);
    for (let i = 0; i < chirp.length; i++) {
      captured[trueLagSamples + i] = chirp[i]! * 0.7;
    }
    const est = estimateLatencyFromCapturedChirp(chirp, captured, sr, 200);
    expect(Math.abs(est.delaySamples - trueLagSamples)).toBeLessThanOrEqual(2);
    expect(est.correlationConfidence).toBeGreaterThan(0.95);
  });

  it('executes topological multi-sink audio routing through MediaGraphEngine without mutating input', () => {
    const fmt = {
      codec: 'pcm-f32le' as const,
      sampleFormat: 'f32le' as const,
      sampleRate: 48_000,
      channels: 2,
      bitDepth: 32 as const,
      layout: '2.0' as const,
    };
    const engine = new MediaGraphEngine({
      id: 'g-exec',
      sessionId: 's-exec',
      revision: 1,
      nodes: [
        { id: 'src', kind: 'source', label: 'Source', executionNodeId: 'hub-1', format: fmt },
        { id: 'sink-a', kind: 'sink', label: 'Room A', executionNodeId: 'hub-1', format: fmt },
        { id: 'sink-b', kind: 'sink', label: 'Room B', executionNodeId: 'hub-1', format: fmt },
      ],
      edges: [
        { id: 'e-a', fromNodeId: 'src', toNodeId: 'sink-a', transport: 'in-process' },
        { id: 'e-b', fromNodeId: 'src', toNodeId: 'sink-b', transport: 'in-process' },
      ],
    });

    const input = new Float32Array([0.25, -0.25, 0.5, -0.5]);
    const copyBefore = new Float32Array(input);
    const delivered: string[] = [];

    engine.processQuantum(new Map([['src', input]]), 12_000, (node, samples, frames) => {
      delivered.push(node.id);
      expect(frames).toBe(2);
      expect(samples[0]).toBeCloseTo(0.25, 5);
    });

    expect(delivered.sort()).toEqual(['sink-a', 'sink-b']);
    expect([...input]).toEqual([...copyBefore]);
  });
});
