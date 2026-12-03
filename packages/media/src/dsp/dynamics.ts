/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { BiquadFilter, computeBiquadCoefficients } from './biquad.js';

/**
 * Click-free exponential gain & stereo balance ramper (`tauMs = 15 ms` default).
 */
export class SmoothGainRamper {
  private currentGain: number;
  private targetGain: number;
  private currentBal: number;
  private targetBal: number;
  private polaritySign = 1;
  private readonly alpha: number;

  constructor(sampleRate: number, initialGainDb = 0, initialBalance = 0, tauMs = 15) {
    const lin = Math.pow(10, Math.max(-96, Math.min(24, initialGainDb)) / 20);
    this.currentGain = lin;
    this.targetGain = lin;
    this.currentBal = Math.max(-1, Math.min(1, initialBalance));
    this.targetBal = this.currentBal;
    const tauSamples = Math.max(1, (sampleRate * tauMs) / 1000);
    this.alpha = 1 - Math.exp(-1 / tauSamples);
  }

  setParameters(gainDb: number, balance = 0, phaseInvert = false, instant = false): void {
    this.targetGain = gainDb <= -95 ? 0 : Math.pow(10, Math.max(-96, Math.min(24, gainDb)) / 20);
    this.targetBal = Math.max(-1, Math.min(1, balance));
    this.polaritySign = phaseInvert ? -1 : 1;
    if (instant) {
      this.currentGain = this.targetGain;
      this.currentBal = this.targetBal;
    }
  }

  processInterleaved(buffer: Float32Array, channels: number): void {
    const frames = Math.floor(buffer.length / channels);
    const a = this.alpha;
    const sign = this.polaritySign;
    let g = this.currentGain;
    let bal = this.currentBal;
    const tg = this.targetGain;
    const tbal = this.targetBal;

    for (let f = 0; f < frames; f++) {
      g += (tg - g) * a;
      bal += (tbal - bal) * a;
      const base = f * channels;
      const leftScale = bal > 0 ? 1 - bal : 1;
      const rightScale = bal < 0 ? 1 + bal : 1;

      for (let c = 0; c < channels; c++) {
        const chScale = channels >= 2 ? (c % 2 === 0 ? leftScale : rightScale) : 1;
        buffer[base + c] = buffer[base + c]! * g * chScale * sign;
      }
    }

    this.currentGain = g;
    this.currentBal = bal;
  }
}

/**
 * Preallocated multi-channel fractional sample delay line (Lagrange/linear interpolation)
 * for per-output synchronization & acoustic speaker distance alignment.
 */
export class MultiChannelDelayLine {
  private readonly ring: Float32Array;
  private readonly maxFrames: number;
  private writeFrame = 0;
  private currentDelaySamples = 0;
  private targetDelaySamples = 0;

  constructor(
    private readonly channels: number,
    private readonly sampleRate: number,
    maxDelayMs = 2500,
  ) {
    this.maxFrames = Math.max(64, Math.ceil((sampleRate * maxDelayMs) / 1000) + 4);
    this.ring = new Float32Array(this.maxFrames * channels);
  }

  setDelayMs(delayMs: number, instant = false): void {
    const clampedSamples = Math.max(
      0,
      Math.min(this.maxFrames - 3, (delayMs * this.sampleRate) / 1000),
    );
    this.targetDelaySamples = clampedSamples;
    if (instant) this.currentDelaySamples = clampedSamples;
  }

  processInterleaved(buffer: Float32Array): void {
    if (this.targetDelaySamples === 0 && this.currentDelaySamples < 1e-3) {
      return;
    }
    const ch = this.channels;
    const frames = Math.floor(buffer.length / ch);
    const cap = this.maxFrames;

    for (let f = 0; f < frames; f++) {
      this.currentDelaySamples += (this.targetDelaySamples - this.currentDelaySamples) * 0.002;
      const base = f * ch;
      const wBase = this.writeFrame * ch;
      for (let c = 0; c < ch; c++) {
        this.ring[wBase + c] = buffer[base + c]!;
      }

      const readExact = this.writeFrame - this.currentDelaySamples;
      const r0 = ((Math.floor(readExact) % cap) + cap) % cap;
      const r1 = (r0 + 1) % cap;
      const frac = readExact - Math.floor(readExact);

      for (let c = 0; c < ch; c++) {
        const s0 = this.ring[r0 * ch + c]!;
        const s1 = this.ring[r1 * ch + c]!;
        buffer[base + c] = s0 + (s1 - s0) * frac;
      }

      this.writeFrame = (this.writeFrame + 1) % cap;
    }
  }
}

/**
 * Brickwall peak limiter with instantaneous attack and smooth exponential release,
 * preventing digital clipping (`> ceilingDb`) and protecting speakers from extreme transients.
 */
export class BrickwallLimiter {
  private ceilingLinear: number;
  private envelopeGain = 1.0;
  private readonly releaseCoeff: number;

  constructor(sampleRate: number, ceilingDb = -0.3, releaseMs = 80) {
    this.ceilingLinear = Math.pow(10, Math.max(-24, Math.min(0, ceilingDb)) / 20);
    const releaseSamples = Math.max(1, (sampleRate * releaseMs) / 1000);
    this.releaseCoeff = Math.exp(-1 / releaseSamples);
  }

  setCeilingDb(ceilingDb: number): void {
    this.ceilingLinear = Math.pow(10, Math.max(-24, Math.min(0, ceilingDb)) / 20);
  }

  processInterleaved(buffer: Float32Array, channels: number): void {
    const frames = Math.floor(buffer.length / channels);
    const ceiling = this.ceilingLinear;
    const rel = this.releaseCoeff;
    let gain = this.envelopeGain;

    for (let f = 0; f < frames; f++) {
      const base = f * channels;
      let peak = 0;
      for (let c = 0; c < channels; c++) {
        const s = buffer[base + c]!;
        if (!Number.isFinite(s)) {
          buffer[base + c] = 0;
        } else {
          const abs = Math.abs(s);
          if (abs > peak) peak = abs;
        }
      }

      const neededGain = peak * gain > ceiling && peak > 1e-9 ? ceiling / peak : 1.0;
      if (neededGain < gain) {
        gain = neededGain; // Instantaneous attack prevents overshoot
      } else {
        gain = rel * gain + (1 - rel) * 1.0;
      }

      for (let c = 0; c < channels; c++) {
        const clamped = Math.max(-ceiling, Math.min(ceiling, buffer[base + c]! * gain));
        buffer[base + c] = clamped;
      }
    }

    this.envelopeGain = gain;
  }
}

/**
 * ITU-R BS.1770-4 K-weighted loudness estimator (LUFS) & gentle loudness normalizer.
 */
export class LoudnessNormalizer {
  private readonly preFilter: BiquadFilter;
  private readonly rlbFilter: BiquadFilter;
  private readonly scratch: Float32Array;
  private meanSquare = 1e-6;
  private currentMakeup = 1.0;

  constructor(
    private readonly channels: number,
    sampleRate: number,
    private targetLufs = -16,
    maxFrames = 4096,
  ) {
    this.preFilter = new BiquadFilter(
      channels,
      computeBiquadCoefficients(
        { type: 'highshelf', frequencyHz: 1681.97, q: 0.7071, gainDb: 4.0 },
        sampleRate,
      ),
    );
    this.rlbFilter = new BiquadFilter(
      channels,
      computeBiquadCoefficients(
        { type: 'highpass', frequencyHz: 38.13, q: 0.5, gainDb: 0 },
        sampleRate,
      ),
    );
    this.scratch = new Float32Array(maxFrames * channels);
  }

  setTargetLufs(targetLufs: number): void {
    this.targetLufs = Math.max(-36, Math.min(-6, targetLufs));
  }

  getEstimatedLufs(): number {
    return -0.691 + 10 * Math.log10(Math.max(1e-10, this.meanSquare));
  }

  processInterleaved(buffer: Float32Array): void {
    const len = Math.min(buffer.length, this.scratch.length);
    const kBuf = this.scratch.subarray(0, len);
    kBuf.set(buffer.subarray(0, len));
    this.preFilter.processInterleaved(kBuf, this.channels);
    this.rlbFilter.processInterleaved(kBuf, this.channels);

    const frames = Math.floor(len / this.channels);
    if (frames === 0) return;
    let blockEnergy = 0;
    for (let i = 0; i < len; i++) {
      const s = kBuf[i]!;
      blockEnergy += s * s;
    }
    const blockMeanSq = blockEnergy / len;
    if (blockMeanSq > 1e-7) {
      this.meanSquare = this.meanSquare * 0.96 + blockMeanSq * 0.04;
    }

    const currentLufs = this.getEstimatedLufs();
    // Cap automatic boost at +9 dB so quiet room noise is never aggressively amplified.
    const deltaDb = Math.max(-18, Math.min(9, this.targetLufs - currentLufs));
    const desiredMakeup = Math.pow(10, deltaDb / 20);

    for (let f = 0; f < frames; f++) {
      this.currentMakeup += (desiredMakeup - this.currentMakeup) * 0.0005;
      const base = f * this.channels;
      for (let c = 0; c < this.channels; c++) {
        buffer[base + c] = buffer[base + c]! * this.currentMakeup;
      }
    }
  }
}

/**
 * Real-time time-domain FIR convolver for room-correction / speaker impulse responses
 * (zero heap allocations during processing).
 */
export class DirectFirConvolver {
  private readonly history: Float32Array;
  private readonly taps: Float32Array;
  private writeIndex = 0;

  constructor(
    private readonly channels: number,
    impulseTaps: Float32Array,
  ) {
    this.taps = new Float32Array(impulseTaps.length > 0 ? impulseTaps : [1]);
    this.history = new Float32Array(this.taps.length * channels);
  }

  processInterleaved(buffer: Float32Array): void {
    const ch = this.channels;
    const tapLen = this.taps.length;
    const frames = Math.floor(buffer.length / ch);

    for (let f = 0; f < frames; f++) {
      const base = f * ch;
      const wBase = this.writeIndex * ch;
      for (let c = 0; c < ch; c++) {
        this.history[wBase + c] = buffer[base + c]!;
      }

      for (let c = 0; c < ch; c++) {
        let acc = 0;
        let idx = this.writeIndex;
        for (let t = 0; t < tapLen; t++) {
          acc += this.history[idx * ch + c]! * this.taps[t]!;
          idx = idx === 0 ? tapLen - 1 : idx - 1;
        }
        buffer[base + c] = acc;
      }

      this.writeIndex = (this.writeIndex + 1) % tapLen;
    }
  }
}
