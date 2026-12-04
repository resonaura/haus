/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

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
