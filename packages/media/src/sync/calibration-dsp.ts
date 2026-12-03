/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { acousticPropagationDelayMs } from '@haus/core/media';

/**
 * Generates an ear-friendly, Hann-windowed logarithmic sine sweep (`fStartHz -> fEndHz`)
 * capped at `-12 dBFS` (default `-18 dBFS` = 0.125 linear) for acoustic latency calibration.
 */
export function generateCalibrationLogChirp(options: {
  readonly sampleRate: number;
  readonly durationMs?: number;
  readonly startHz?: number;
  readonly endHz?: number;
  readonly amplitudeLinear?: number;
}): Float32Array {
  const sr = Math.max(8000, Math.round(options.sampleRate));
  const durationMs = Math.max(40, Math.min(500, options.durationMs ?? 180));
  const f1 = Math.max(80, options.startHz ?? 250);
  const f2 = Math.min(sr * 0.42, Math.max(f1 * 2, options.endHz ?? 4500));
  const amp = Math.min(0.25, Math.max(0.01, options.amplitudeLinear ?? 0.125));
  const totalSamples = Math.max(64, Math.round((sr * durationMs) / 1000));
  const out = new Float32Array(totalSamples);
  const T = totalSamples / sr;
  const k = Math.log(f2 / f1);

  for (let n = 0; n < totalSamples; n++) {
    const t = n / sr;
    const phase = (2 * Math.PI * f1 * T * (Math.exp((k * t) / T) - 1)) / k;
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, totalSamples - 1)));
    out[n] = Math.sin(phase) * hann * amp;
  }
  return out;
}

/**
 * Generates a deterministic Maximal-Length Sequence (MLS) probe signal for optional impulse calibration.
 */
export function generateCalibrationMls(order = 11, amplitudeLinear = 0.125): Float32Array {
  const safeOrder = Math.max(7, Math.min(14, Math.round(order)));
  const amp = Math.min(0.25, Math.max(0.01, amplitudeLinear));
  const length = (1 << safeOrder) - 1;
  const out = new Float32Array(length);
  // Primitive feedback tap masks per degree 7..14
  const tapMasks: Record<number, number> = {
    7: 0x60,
    8: 0xb8,
    9: 0x110,
    10: 0x240,
    11: 0x500,
    12: 0xe08,
    13: 0x1c80,
    14: 0x3802,
  };
  const mask = tapMasks[safeOrder] ?? 0x500;
  let state = (1 << safeOrder) - 1;
  for (let i = 0; i < length; i++) {
    const bit = state & 1;
    out[i] = bit ? amp : -amp;
    state >>= 1;
    if (bit) state ^= mask;
  }
  return out;
}

/**
 * In-place radix-2 Cooley-Tukey FFT / IFFT (`inverse = true` divides by N).
 */
export function fftRadix2(real: Float64Array, imag: Float64Array, inverse = false): void {
  const n = real.length;
  if (n <= 1 || (n & (n - 1)) !== 0) {
    throw new Error('fft_length_must_be_power_of_two');
  }

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = real[i]!;
      real[i] = real[j]!;
      real[j] = tr;
      const ti = imag[i]!;
      imag[i] = imag[j]!;
      imag[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wLenR = Math.cos(angle);
    const wLenI = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let j = 0; j < half; j++) {
        const uR = real[i + j]!;
        const uI = imag[i + j]!;
        const vR = real[i + j + half]! * wr - imag[i + j + half]! * wi;
        const vI = real[i + j + half]! * wi + imag[i + j + half]! * wr;
        real[i + j] = uR + vR;
        imag[i + j] = uI + vI;
        real[i + j + half] = uR - vR;
        imag[i + j + half] = uI - vI;
        const nextWr = wr * wLenR - wi * wLenI;
        wi = wr * wLenI + wi * wLenR;
        wr = nextWr;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      real[i] = real[i]! / n;
      imag[i] = imag[i]! / n;
    }
  }
}

export interface AmbientNoiseAnalysis {
  readonly rmsDbfs: number;
  readonly peakDbfs: number;
  readonly clippedFraction: number;
  readonly acceptable: boolean;
  readonly reason?: string;
}

export function analyzeAmbientNoise(samples: Float32Array): AmbientNoiseAnalysis {
  if (samples.length === 0) {
    return {
      rmsDbfs: -120,
      peakDbfs: -120,
      clippedFraction: 0,
      acceptable: false,
      reason: 'empty_microphone_buffer',
    };
  }
  let sumSq = 0;
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]!);
    sumSq += v * v;
    if (v > peak) peak = v;
    if (v >= 0.985) clipped += 1;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  const rmsDbfs = 20 * Math.log10(Math.max(1e-6, rms));
  const peakDbfs = 20 * Math.log10(Math.max(1e-6, peak));
  const clippedFraction = clipped / samples.length;

  if (clippedFraction > 0.002) {
    return {
      rmsDbfs: Number(rmsDbfs.toFixed(1)),
      peakDbfs: Number(peakDbfs.toFixed(1)),
      clippedFraction,
      acceptable: false,
      reason: 'microphone_clipping_detected',
    };
  }
  if (rmsDbfs > -22) {
    return {
      rmsDbfs: Number(rmsDbfs.toFixed(1)),
      peakDbfs: Number(peakDbfs.toFixed(1)),
      clippedFraction,
      acceptable: false,
      reason: 'ambient_noise_too_loud',
    };
  }
  return {
    rmsDbfs: Number(rmsDbfs.toFixed(1)),
    peakDbfs: Number(peakDbfs.toFixed(1)),
    clippedFraction,
    acceptable: true,
  };
}

export interface GccPhatMeasurementResult {
  readonly valid: boolean;
  readonly delayMs: number;
  readonly delaySamples: number;
  readonly snrDb: number;
  readonly confidence: number;
  readonly clipped: boolean;
  readonly directPathSelected: boolean;
  readonly captureStartSamplePosition?: number;
  readonly arrivalSamplePosition?: number;
  readonly sampleRate?: number;
  readonly clockDomain?: string;
  readonly rejectionReason?: string;
}

/**
 * High-precision FFT GCC-PHAT acoustic arrival time detector with direct-path precedence
 * (resistant to late room reflections), sub-sample parabolic interpolation, clipping rejection,
 * SNR gating, and honest confidence adjustment when OS/browser mic DSP cannot be disabled.
 */
export function measureAcousticArrivalGccPhat(options: {
  readonly reference: Float32Array;
  readonly captured: Float32Array;
  readonly sampleRate: number;
  readonly maxSearchMs?: number;
  readonly minSnrDb?: number;
  readonly micProcessingControlled?: boolean;
}): GccPhatMeasurementResult {
  const { reference, captured, sampleRate } = options;
  const maxSearchMs = options.maxSearchMs ?? 3000;
  const minSnrDb = options.minSnrDb ?? 12;

  if (reference.length < 64 || captured.length < reference.length || sampleRate < 8000) {
    return { valid: false, delayMs: 0, delaySamples: 0, snrDb: 0, confidence: 0, clipped: false, directPathSelected: false, rejectionReason: 'insufficient_capture_samples' };
  }
  let clippedCount = 0;
  let capturedEnergy = 0;
  for (let i = 0; i < captured.length; i++) {
    const v = Math.abs(captured[i]!);
    capturedEnergy += v * v;
    if (v >= 0.985) clippedCount += 1;
  }
  if (clippedCount / captured.length > 0.002) {
    return { valid: false, delayMs: 0, delaySamples: 0, snrDb: 0, confidence: 0, clipped: true, directPathSelected: false, rejectionReason: 'microphone_clipping' };
  }
  if (capturedEnergy < 1e-10) {
    return { valid: false, delayMs: 0, delaySamples: 0, snrDb: 0, confidence: 0, clipped: false, directPathSelected: false, rejectionReason: 'silent_microphone_capture' };
  }

  // Zero-padded power-of-2 FFT size for linear cross-correlation without circular wrap-around
  const linearLen = captured.length + reference.length;
  let fftSize = 1;
  while (fftSize < linearLen) fftSize <<= 1;

  const capR = new Float64Array(fftSize);
  const capI = new Float64Array(fftSize);
  const refR = new Float64Array(fftSize);
  const refI = new Float64Array(fftSize);

  for (let i = 0; i < captured.length; i++) capR[i] = captured[i]!;
  for (let i = 0; i < reference.length; i++) refR[i] = reference[i]!;

  fftRadix2(capR, capI, false);
  fftRadix2(refR, refI, false);

  // Regularized GCC-PHAT cross-spectrum: P(f) = Cap(f) * conj(Ref(f)) / (|Cap*conj(Ref)| + reg)
  const crossR = new Float64Array(fftSize);
  const crossI = new Float64Array(fftSize);
  let maxMag = 0;
  for (let k = 0; k < fftSize; k++) {
    const re = capR[k]! * refR[k]! + capI[k]! * refI[k]!;
    const im = capI[k]! * refR[k]! - capR[k]! * refI[k]!;
    crossR[k] = re;
    crossI[k] = im;
    const mag = Math.hypot(re, im);
    if (mag > maxMag) maxMag = mag;
  }

  const reg = Math.max(1e-12, maxMag * 1e-4);
  for (let k = 0; k < fftSize; k++) {
    const mag = Math.hypot(crossR[k]!, crossI[k]!) + reg;
    crossR[k] = crossR[k]! / mag;
    crossI[k] = crossI[k]! / mag;
  }

  fftRadix2(crossR, crossI, true);

  const maxLag = Math.min(
    captured.length - reference.length,
    Math.round((sampleRate * maxSearchMs) / 1000),
  );
  if (maxLag <= 0) {
    return {
      valid: false,
      delayMs: 0,
      delaySamples: 0,
      snrDb: 0,
      confidence: 0,
      clipped: false,
      directPathSelected: false,
      rejectionReason: 'search_window_too_small',
    };
  }

  let globalPeakIdx = 0;
  let globalPeakVal = -1;
  let energyAll = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    const v = crossR[lag]!;
    energyAll += v * v;
    if (v > globalPeakVal) {
      globalPeakVal = v;
      globalPeakIdx = lag;
    }
  }

  // First-arrival direct-path preference: check up to 30 ms before global peak for an earlier
  // direct arrival exceeding 60% of global peak (handles strong early room reflections).
  let chosenIdx = globalPeakIdx;
  let chosenVal = globalPeakVal;
  let directPathSelected = false;
  const earlyWindowSamples = Math.round(sampleRate * 0.03);
  const earlyStart = Math.max(0, globalPeakIdx - earlyWindowSamples);
  const guardBeforeGlobal = Math.max(8, Math.round(sampleRate * 0.001));
  for (let lag = earlyStart; lag < globalPeakIdx - guardBeforeGlobal; lag++) {
    const v = crossR[lag]!;
    if (v >= globalPeakVal * 0.6) {
      // Find local maximum of that earlier direct-path lobe
      let localBest = lag;
      while (localBest + 1 < globalPeakIdx - guardBeforeGlobal && crossR[localBest + 1]! > crossR[localBest]!) {
        localBest++;
      }
      chosenIdx = localBest;
      chosenVal = crossR[localBest]!;
      directPathSelected = true;
      break;
    }
  }

  // Reject ambiguous multi-peak comb captures: if another uncorrelated lobe outside the ±30 ms
  // early-reflection neighborhood exceeds 80% of the global peak, refuse to guess.
  for (let lag = 0; lag <= maxLag; lag++) {
    if (Math.abs(lag - globalPeakIdx) <= earlyWindowSamples) continue;
    if (crossR[lag]! >= globalPeakVal * 0.8) {
      return {
        valid: false, delayMs: 0, delaySamples: 0, snrDb: 0, confidence: 0,
        clipped: false, directPathSelected: false, rejectionReason: 'ambiguous_multipath_peaks',
      };
    }
  }

  // Compute noise RMS excluding a ±2 ms window around the chosen peak
  const exclRadius = Math.max(16, Math.round(sampleRate * 0.002));
  let noiseSqSum = 0;
  let noiseCount = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    if (Math.abs(lag - chosenIdx) <= exclRadius) continue;
    const v = crossR[lag]!;
    noiseSqSum += v * v;
    noiseCount += 1;
  }
  const noiseRms = Math.sqrt(noiseSqSum / Math.max(1, noiseCount));
  const snrRatio = chosenVal / Math.max(1e-9, noiseRms);
  const snrDb = 20 * Math.log10(Math.max(1e-6, snrRatio));

  // Sub-sample parabolic interpolation around chosenIdx
  let fracOffset = 0;
  if (chosenIdx > 0 && chosenIdx < maxLag) {
    const y0 = crossR[chosenIdx - 1]!;
    const y1 = crossR[chosenIdx]!;
    const y2 = crossR[chosenIdx + 1]!;
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      fracOffset = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
    }
  }

  const exactSamples = Math.max(0, chosenIdx + fracOffset);
  const delayMs = (exactSamples / sampleRate) * 1000;
  const valid = snrDb >= minSnrDb && energyAll > 0;

  let confidence = valid ? Math.min(0.98, Math.max(0.25, (snrDb - 6) / 28)) : 0;
  if (options.micProcessingControlled === false) {
    // Honest cap when smartphone/browser AGC/NS/AEC cannot be disabled.
    confidence = Math.min(confidence, 0.72);
  }

  return {
    valid,
    delayMs: Number(delayMs.toFixed(3)),
    delaySamples: Number(exactSamples.toFixed(2)),
    snrDb: Number(snrDb.toFixed(2)),
    confidence: Number(confidence.toFixed(3)),
    clipped: false,
    directPathSelected,
    ...(valid ? {} : { rejectionReason: `low_snr:${snrDb.toFixed(1)}dB` }),
  };
}

export interface AggregatedCalibrationTrials {
  readonly valid: boolean;
  readonly medianDelayMs: number;
  readonly residualJitterMs: number;
  readonly meanSnrDb: number;
  readonly confidence: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly reason?: string;
}

/**
 * Aggregates repeated acoustic measurement trials using median + MAD outlier rejection.
 */
export function aggregateCalibrationTrials(
  trials: readonly GccPhatMeasurementResult[],
): AggregatedCalibrationTrials {
  const validTrials = trials.filter((t) => t.valid);
  if (validTrials.length === 0) {
    return {
      valid: false,
      medianDelayMs: 0,
      residualJitterMs: Number.POSITIVE_INFINITY,
      meanSnrDb: 0,
      confidence: 0,
      acceptedCount: 0,
      rejectedCount: trials.length,
      reason: trials[0]?.rejectionReason ?? 'all_trials_rejected',
    };
  }

  const sortedDelays = validTrials.map((t) => t.delayMs).sort((a, b) => a - b);
  const mid = Math.floor(sortedDelays.length / 2);
  const rawMedian =
    sortedDelays.length % 2 === 1
      ? sortedDelays[mid]!
      : (sortedDelays[mid - 1]! + sortedDelays[mid]!) / 2;

  const absDevs = sortedDelays.map((d) => Math.abs(d - rawMedian)).sort((a, b) => a - b);
  const mad = absDevs[Math.floor(absDevs.length / 2)] ?? 0;
  const outlierRadius = Math.max(4.0, mad * 3.5);

  const inliers = validTrials.filter((t) => Math.abs(t.delayMs - rawMedian) <= outlierRadius);
  const accepted = inliers.length > 0 ? inliers : validTrials;
  const finalSorted = accepted.map((t) => t.delayMs).sort((a, b) => a - b);
  const fMid = Math.floor(finalSorted.length / 2);
  const medianDelayMs =
    finalSorted.length % 2 === 1
      ? finalSorted[fMid]!
      : (finalSorted[fMid - 1]! + finalSorted[fMid]!) / 2;

  const variance =
    accepted.reduce((acc, t) => acc + (t.delayMs - medianDelayMs) ** 2, 0) / accepted.length;
  const residualJitterMs = Math.sqrt(variance);
  const meanSnrDb = accepted.reduce((acc, t) => acc + t.snrDb, 0) / accepted.length;
  const meanConf = accepted.reduce((acc, t) => acc + t.confidence, 0) / accepted.length;
  const jitterPenalty = 1 / (1 + residualJitterMs / 4);

  return {
    valid: accepted.length >= 1 && residualJitterMs <= 12,
    medianDelayMs: Number(medianDelayMs.toFixed(3)),
    residualJitterMs: Number(residualJitterMs.toFixed(3)),
    meanSnrDb: Number(meanSnrDb.toFixed(2)),
    confidence: Number((meanConf * jitterPenalty).toFixed(3)),
    acceptedCount: accepted.length,
    rejectedCount: trials.length - accepted.length,
    ...(residualJitterMs > 12 ? { reason: 'excessive_inter_trial_jitter' } : {}),
  };
}

export interface RelativeSpeakerCalibrationInput {
  readonly endpointId: string;
  readonly measuredArrivalMs: number;
  readonly distanceMeters?: number;
  readonly includesAcousticDistance?: boolean;
}

export interface RelativeSpeakerCalibrationOutput {
  readonly endpointId: string;
  readonly relativeArrivalMs: number;
  readonly compensationDelayMs: number;
  readonly distanceComponentMs: number;
}

/**
 * Solves relative per-speaker compensation delays from continuous-stream acoustic arrival times.
 * Automatically eliminates unknown microphone capture latency AND prevents double-counting
 * physical speaker distance when acoustic arrivals were measured at the listening position.
 */
export function computeRelativeAcousticCompensation(
  speakers: readonly RelativeSpeakerCalibrationInput[],
  temperatureCelsius = 20,
): readonly RelativeSpeakerCalibrationOutput[] {
  if (speakers.length === 0) return [];
  const effective = speakers.map((s) => {
    const distMs =
      s.distanceMeters !== undefined && !s.includesAcousticDistance
        ? acousticPropagationDelayMs(s.distanceMeters, temperatureCelsius)
        : 0;
    return {
      endpointId: s.endpointId,
      effectiveArrivalMs: s.measuredArrivalMs + distMs,
      distanceComponentMs: distMs,
    };
  });

  const minArrival = Math.min(...effective.map((e) => e.effectiveArrivalMs));
  const maxArrival = Math.max(...effective.map((e) => e.effectiveArrivalMs));

  return effective.map((e) => ({
    endpointId: e.endpointId,
    relativeArrivalMs: Number((e.effectiveArrivalMs - minArrival).toFixed(3)),
    compensationDelayMs: Number(Math.max(0, maxArrival - e.effectiveArrivalMs).toFixed(3)),
    distanceComponentMs: Number(e.distanceComponentMs.toFixed(3)),
  }));
}
