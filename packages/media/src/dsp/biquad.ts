/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { DspBiquadBand } from '@haus/core/media';

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const DENORMAL_GUARD = 1e-20;

export function computeBiquadCoefficients(
  band: Pick<DspBiquadBand, 'type' | 'frequencyHz' | 'q' | 'gainDb'>,
  sampleRate: number,
): BiquadCoefficients {
  const fs = Math.max(8000, sampleRate);
  const f0 = Math.max(10, Math.min(fs * 0.495, band.frequencyHz));
  const q = Math.max(0.1, Math.min(24, band.q));
  const w0 = (2 * Math.PI * f0) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const aLin = Math.pow(10, Math.max(-24, Math.min(24, band.gainDb)) / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (band.type) {
    case 'lowpass':
      b0 = (1 - cosW0) / 2;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'highpass':
      b0 = (1 + cosW0) / 2;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'peaking':
      b0 = 1 + alpha * aLin;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * aLin;
      a0 = 1 + alpha / aLin;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / aLin;
      break;
    case 'lowshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(aLin) * alpha;
      b0 = aLin * (aLin + 1 - (aLin - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * aLin * (aLin - 1 - (aLin + 1) * cosW0);
      b2 = aLin * (aLin + 1 - (aLin - 1) * cosW0 - twoSqrtAAlpha);
      a0 = aLin + 1 + (aLin - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (aLin - 1 + (aLin + 1) * cosW0);
      a2 = aLin + 1 + (aLin - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'highshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(aLin) * alpha;
      b0 = aLin * (aLin + 1 + (aLin - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * aLin * (aLin - 1 + (aLin + 1) * cosW0);
      b2 = aLin * (aLin + 1 + (aLin - 1) * cosW0 - twoSqrtAAlpha);
      a0 = aLin + 1 - (aLin - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (aLin - 1 - (aLin + 1) * cosW0);
      a2 = aLin + 1 - (aLin - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'notch':
      b0 = 1;
      b1 = -2 * cosW0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'allpass':
      b0 = 1 - alpha;
      b1 = -2 * cosW0;
      b2 = 1 + alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

/**
 * Transposed Direct Form II real-time biquad filter with smooth coefficient interpolation
 * and denormal/NaN protection (zero heap allocations in `processInterleaved`).
 */
export class BiquadFilter {
  private current: BiquadCoefficients;
  private target: BiquadCoefficients;
  private readonly z1: Float64Array;
  private readonly z2: Float64Array;

  constructor(channels: number, initial?: BiquadCoefficients) {
    const identity: BiquadCoefficients = initial ?? { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.current = { ...identity };
    this.target = { ...identity };
    this.z1 = new Float64Array(Math.max(1, channels));
    this.z2 = new Float64Array(Math.max(1, channels));
  }

  setTarget(next: BiquadCoefficients, instant = false): void {
    this.target = { ...next };
    if (instant) {
      this.current = { ...next };
    }
  }

  reset(): void {
    this.z1.fill(0);
    this.z2.fill(0);
  }

  processInterleaved(buffer: Float32Array, channels: number): void {
    const frames = Math.floor(buffer.length / channels);
    const smooth = 0.05;
    let { b0, b1, b2, a1, a2 } = this.current;
    const tb0 = this.target.b0;
    const tb1 = this.target.b1;
    const tb2 = this.target.b2;
    const ta1 = this.target.a1;
    const ta2 = this.target.a2;

    for (let f = 0; f < frames; f++) {
      b0 += (tb0 - b0) * smooth;
      b1 += (tb1 - b1) * smooth;
      b2 += (tb2 - b2) * smooth;
      a1 += (ta1 - a1) * smooth;
      a2 += (ta2 - a2) * smooth;

      const base = f * channels;
      for (let c = 0; c < channels; c++) {
        const x = buffer[base + c]!;
        let y = b0 * x + this.z1[c]!;
        let nextZ1 = b1 * x - a1 * y + this.z2[c]!;
        let nextZ2 = b2 * x - a2 * y;
        if (!Number.isFinite(y)) {
          y = 0;
          nextZ1 = 0;
          nextZ2 = 0;
        } else {
          if (Math.abs(nextZ1) < DENORMAL_GUARD) nextZ1 = 0;
          if (Math.abs(nextZ2) < DENORMAL_GUARD) nextZ2 = 0;
        }
        this.z1[c] = nextZ1;
        this.z2[c] = nextZ2;
        buffer[base + c] = y;
      }
    }

    this.current.b0 = b0;
    this.current.b1 = b1;
    this.current.b2 = b2;
    this.current.a1 = a1;
    this.current.a2 = a2;
  }
}

/**
 * Phase-coherent Linkwitz-Riley 4th-order (24 dB/oct, two cascaded Q=0.7071 Butterworth stages)
 * bass-management crossover splitting full-range audio into satellite high-pass and subwoofer low-pass sums.
 */
export class LinkwitzRileyCrossover {
  private readonly lp1: BiquadFilter;
  private readonly lp2: BiquadFilter;
  private readonly hp1: BiquadFilter;
  private readonly hp2: BiquadFilter;
  private readonly scratchLow: Float32Array;

  constructor(
    private readonly channels: number,
    frequencyHz: number,
    sampleRate: number,
    maxFrames = 4096,
  ) {
    const lpCoeffs = computeBiquadCoefficients(
      { type: 'lowpass', frequencyHz, q: Math.SQRT1_2, gainDb: 0 },
      sampleRate,
    );
    const hpCoeffs = computeBiquadCoefficients(
      { type: 'highpass', frequencyHz, q: Math.SQRT1_2, gainDb: 0 },
      sampleRate,
    );
    this.lp1 = new BiquadFilter(channels, lpCoeffs);
    this.lp2 = new BiquadFilter(channels, lpCoeffs);
    this.hp1 = new BiquadFilter(channels, hpCoeffs);
    this.hp2 = new BiquadFilter(channels, hpCoeffs);
    this.scratchLow = new Float32Array(maxFrames * channels);
  }

  update(frequencyHz: number, sampleRate: number): void {
    const lpCoeffs = computeBiquadCoefficients(
      { type: 'lowpass', frequencyHz, q: Math.SQRT1_2, gainDb: 0 },
      sampleRate,
    );
    const hpCoeffs = computeBiquadCoefficients(
      { type: 'highpass', frequencyHz, q: Math.SQRT1_2, gainDb: 0 },
      sampleRate,
    );
    this.lp1.setTarget(lpCoeffs);
    this.lp2.setTarget(lpCoeffs);
    this.hp1.setTarget(hpCoeffs);
    this.hp2.setTarget(hpCoeffs);
  }

  /**
   * High-passes `satellites` in place and writes mono summed low-frequency bass into `subwooferMonoOut`.
   */
  split(satellites: Float32Array, subwooferMonoOut: Float32Array): void {
    const frames = Math.min(
      Math.floor(satellites.length / this.channels),
      subwooferMonoOut.length,
      Math.floor(this.scratchLow.length / this.channels),
    );
    const len = frames * this.channels;
    const lowSlice = this.scratchLow.subarray(0, len);
    lowSlice.set(satellites.subarray(0, len));

    this.lp1.processInterleaved(lowSlice, this.channels);
    this.lp2.processInterleaved(lowSlice, this.channels);

    const satSlice = satellites.subarray(0, len);
    this.hp1.processInterleaved(satSlice, this.channels);
    this.hp2.processInterleaved(satSlice, this.channels);

    const scale = 1 / Math.sqrt(this.channels);
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      const base = f * this.channels;
      for (let c = 0; c < this.channels; c++) {
        sum += lowSlice[base + c]!;
      }
      subwooferMonoOut[f] = sum * scale;
    }
  }
}
