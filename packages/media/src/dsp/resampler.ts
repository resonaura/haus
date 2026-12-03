/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ChannelMatrixCell } from '@haus/core/media';

/**
 * 4-point Hermite cubic-interpolating fractional resampler supporting both fixed sample-rate
 * conversion (e.g. 44.1 kHz <-> 48 kHz <-> 96 kHz) and smooth continuous clock-drift
 * compensation (`driftPpm` adjustment) without pitch jumps or allocations on the hot path.
 */
export class AdaptiveHermiteResampler {
  private readonly lastSamples: Float32Array;
  private phase = 0;
  private stepRatio: number;

  constructor(
    private readonly channels: number,
    inputRate: number,
    outputRate: number,
  ) {
    this.lastSamples = new Float32Array(4 * Math.max(1, channels));
    this.stepRatio = inputRate / Math.max(1, outputRate);
  }

  setRatio(inputRate: number, outputRate: number, driftPpm = 0): void {
    const driftFactor = 1 + Math.max(-1000, Math.min(1000, driftPpm)) * 1e-6;
    this.stepRatio = (inputRate / Math.max(1, outputRate)) * driftFactor;
  }

  process(
    input: Float32Array,
    output: Float32Array,
  ): {
    readonly inputFramesConsumed: number;
    readonly outputFramesWritten: number;
  } {
    const ch = this.channels;
    const inFrames = Math.floor(input.length / ch);
    const maxOutFrames = Math.floor(output.length / ch);
    if (inFrames === 0 || maxOutFrames === 0) {
      return { inputFramesConsumed: 0, outputFramesWritten: 0 };
    }

    const getSample = (frameIdx: number, c: number): number => {
      if (frameIdx < 0) {
        const histIdx = 4 + frameIdx; // -3..0 -> 1..4
        if (histIdx >= 0 && histIdx < 4) return this.lastSamples[histIdx * ch + c]!;
        return 0;
      }
      const clamped = Math.min(inFrames - 1, frameIdx);
      return input[clamped * ch + c]!;
    };

    let outFrame = 0;
    while (this.phase < inFrames - 1 && outFrame < maxOutFrames) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;

      for (let c = 0; c < ch; c++) {
        const ym1 = getSample(idx - 1, c);
        const y0 = getSample(idx, c);
        const y1 = getSample(idx + 1, c);
        const y2 = getSample(idx + 2, c);

        const c0 = y0;
        const c1 = 0.5 * (y1 - ym1);
        const c2 = ym1 - 2.5 * y0 + 2 * y1 - 0.5 * y2;
        const c3 = 0.5 * (y2 - ym1) + 1.5 * (y0 - y1);
        output[outFrame * ch + c] = ((c3 * frac + c2) * frac + c1) * frac + c0;
      }

      outFrame++;
      this.phase += this.stepRatio;
    }

    const consumed = Math.min(inFrames, Math.max(0, Math.floor(this.phase)));
    if (consumed > 0) {
      for (let h = 0; h < 4; h++) {
        const srcIdx = consumed - 4 + h;
        for (let c = 0; c < ch; c++) {
          this.lastSamples[h * ch + c] = getSample(srcIdx, c);
        }
      }
      this.phase -= consumed;
    }

    return {
      inputFramesConsumed: consumed,
      outputFramesWritten: outFrame,
    };
  }
}

/**
 * Applies an arbitrary `M×N` channel routing matrix (supporting gain, polarity inversion,
 * stereo-pair L/R extraction, surround downmix, and custom studio routing).
 */
export function applyChannelMatrix(
  input: Float32Array,
  inputChannels: number,
  output: Float32Array,
  outputChannels: number,
  cells: readonly ChannelMatrixCell[],
): number {
  const frames = Math.min(
    Math.floor(input.length / Math.max(1, inputChannels)),
    Math.floor(output.length / Math.max(1, outputChannels)),
  );
  output.fill(0, 0, frames * outputChannels);

  for (const cell of cells) {
    if (
      cell.inputChannel < 0 ||
      cell.inputChannel >= inputChannels ||
      cell.outputChannel < 0 ||
      cell.outputChannel >= outputChannels
    ) {
      continue;
    }
    const weight = cell.gainLinear * (cell.invertPolarity ? -1 : 1);
    if (Math.abs(weight) < 1e-9) continue;

    for (let f = 0; f < frames; f++) {
      output[f * outputChannels + cell.outputChannel] =
        output[f * outputChannels + cell.outputChannel]! +
        input[f * inputChannels + cell.inputChannel]! * weight;
    }
  }

  return frames;
}

/**
 * Passive Mid/Side ambient surround upmixer (2.0 -> 5.1) for music/cinema room fill.
 * Explicitly classified as Haus surround upmixing—never labeled Dolby Atmos or Dolby Pro Logic.
 */
export function upmixStereoTo51(stereoIn: Float32Array, surround51Out: Float32Array): number {
  const frames = Math.min(Math.floor(stereoIn.length / 2), Math.floor(surround51Out.length / 6));
  for (let f = 0; f < frames; f++) {
    const l = stereoIn[f * 2]!;
    const r = stereoIn[f * 2 + 1]!;
    const mid = (l + r) * 0.5;
    const side = (l - r) * 0.5;
    const outBase = f * 6;
    surround51Out[outBase + 0] = l * 0.85; // FL
    surround51Out[outBase + 1] = r * 0.85; // FR
    surround51Out[outBase + 2] = mid * 0.7071; // FC
    surround51Out[outBase + 3] = mid * 0.35; // LFE (filtered downstream by LR4 crossover)
    surround51Out[outBase + 4] = side * 0.6; // SL
    surround51Out[outBase + 5] = -side * 0.6; // SR
  }
  return frames;
}

/**
 * ITU-R BS.775 compliant 5.1 -> 2.0 stereo downmixer.
 */
export function downmix51ToStereo(surround51In: Float32Array, stereoOut: Float32Array): number {
  const frames = Math.min(Math.floor(surround51In.length / 6), Math.floor(stereoOut.length / 2));
  const cMix = Math.SQRT1_2;
  const sMix = Math.SQRT1_2;
  for (let f = 0; f < frames; f++) {
    const base = f * 6;
    const fl = surround51In[base + 0]!;
    const fr = surround51In[base + 1]!;
    const fc = surround51In[base + 2]!;
    const sl = surround51In[base + 4]!;
    const sr = surround51In[base + 5]!;
    // Norm factor prevents clipping on full-scale correlated surround stems.
    const norm = 1 / (1 + cMix + sMix);
    stereoOut[f * 2] = (fl + cMix * fc + sMix * sl) * norm;
    stereoOut[f * 2 + 1] = (fr + cMix * fc + sMix * sr) * norm;
  }
  return frames;
}
