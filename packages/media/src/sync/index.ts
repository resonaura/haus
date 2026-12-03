/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export * from './clock-follower.js';
export * from './latency-model.js';
export * from './timeline.js';
export * from './controller.js';
export * from './calibration-dsp.js';

export interface TimestampedAudioPacket {
  readonly sequence: number;
  readonly ptsUs: number;
  readonly samples: Float32Array;
}

export interface JitterBufferStats {
  readonly bufferedPackets: number;
  readonly targetPackets: number;
  readonly underruns: number;
  readonly overruns: number;
  readonly concealedPackets: number;
  readonly reorderedPackets: number;
  readonly estimatedJitterMs: number;
}

/**
 * Bounded adaptive jitter buffer with sequence reordering, smooth packet-loss concealment (PLC),
 * and automatic target depth adjustment under network jitter bursts.
 */
export class AdaptiveJitterBuffer {
  private readonly packets = new Map<number, TimestampedAudioPacket>();
  private readonly lastGoodFrame: Float32Array;
  private nextExpectedSeq?: number;
  private primed = false;
  private underruns = 0;
  private overruns = 0;
  private concealed = 0;
  private reordered = 0;
  private lastArrivalMs?: number;
  private jitterMs = 0;
  private targetPackets: number;

  constructor(
    private readonly frameSamples: number,
    options?: {
      readonly minTargetPackets?: number;
      readonly maxPackets?: number;
      readonly packetDurationMs?: number;
    },
  ) {
    this.lastGoodFrame = new Float32Array(Math.max(1, frameSamples));
    this.targetPackets = options?.minTargetPackets ?? 3;
    this.minTargetPackets = options?.minTargetPackets ?? 2;
    this.maxPackets = options?.maxPackets ?? 64;
    this.packetDurationMs = options?.packetDurationMs ?? 20;
  }

  private readonly minTargetPackets: number;
  private readonly maxPackets: number;
  private readonly packetDurationMs: number;

  push(packet: TimestampedAudioPacket, arrivalMs = Date.now()): void {
    if (this.lastArrivalMs !== undefined) {
      const transitDelta = Math.abs(arrivalMs - this.lastArrivalMs - this.packetDurationMs);
      this.jitterMs += (transitDelta - this.jitterMs) / 16;
      const desired = Math.ceil((this.jitterMs * 2.5) / this.packetDurationMs);
      this.targetPackets = Math.max(
        this.minTargetPackets,
        Math.min(Math.floor(this.maxPackets / 2), desired),
      );
    }
    this.lastArrivalMs = arrivalMs;

    if (this.nextExpectedSeq !== undefined && packet.sequence < this.nextExpectedSeq) {
      return; // Drop late packet whose playout slot already passed
    }

    if (this.packets.size >= this.maxPackets) {
      // Bounded buffer invariant: evict oldest packet on overrun rather than growing unbounded memory
      const minSeq = Math.min(...this.packets.keys());
      this.packets.delete(minSeq);
      if (this.nextExpectedSeq !== undefined && this.nextExpectedSeq <= minSeq) {
        this.nextExpectedSeq = minSeq + 1;
      }
      this.overruns++;
    }

    if (this.packets.size > 0 && packet.sequence < Math.max(...this.packets.keys())) {
      this.reordered++;
    }

    this.packets.set(packet.sequence, {
      sequence: packet.sequence,
      ptsUs: packet.ptsUs,
      samples: new Float32Array(packet.samples),
    });

    if (!this.primed && this.packets.size >= this.targetPackets) {
      this.primed = true;
      this.nextExpectedSeq = Math.min(...this.packets.keys());
    }
  }

  pop(out: Float32Array): {
    readonly status: 'ok' | 'priming' | 'plc' | 'underrun';
    readonly ptsUs?: number;
  } {
    const len = Math.min(out.length, this.frameSamples);
    if (!this.primed || this.nextExpectedSeq === undefined) {
      out.fill(0, 0, len);
      return { status: 'priming' };
    }

    const exact = this.packets.get(this.nextExpectedSeq);
    if (exact) {
      this.packets.delete(this.nextExpectedSeq);
      this.nextExpectedSeq++;
      const copyLen = Math.min(len, exact.samples.length);
      out.set(exact.samples.subarray(0, copyLen), 0);
      if (copyLen < len) out.fill(0, copyLen, len);
      this.lastGoodFrame.set(out.subarray(0, this.lastGoodFrame.length));
      return { status: 'ok', ptsUs: exact.ptsUs };
    }

    if (this.packets.size > 0) {
      // Gap in sequence numbers while later packets exist -> conceal missing packet smoothly
      this.nextExpectedSeq++;
      this.concealed++;
      for (let i = 0; i < len; i++) {
        const fade = 0.72 * (1 - i / Math.max(1, len));
        out[i] = this.lastGoodFrame[i]! * fade;
        this.lastGoodFrame[i] = out[i]!;
      }
      return { status: 'plc' };
    }

    this.underruns++;
    this.primed = false;
    out.fill(0, 0, len);
    this.lastGoodFrame.fill(0);
    return { status: 'underrun' };
  }

  stats(): JitterBufferStats {
    return {
      bufferedPackets: this.packets.size,
      targetPackets: this.targetPackets,
      underruns: this.underruns,
      overruns: this.overruns,
      concealedPackets: this.concealed,
      reorderedPackets: this.reordered,
      estimatedJitterMs: this.jitterMs,
    };
  }
}

/**
 * Generates a safe, ear-friendly `-18 dBFS` Hann-windowed logarithmic sine sweep (`200 Hz -> 6 kHz`)
 * purely in memory for speaker identification and microphone-assisted latency measurement.
 * Never opens physical audio hardware on its own.
 */
export function generateSafeCalibrationChirp(
  sampleRate: number,
  durationMs = 180,
  amplitudeLinear = 0.125, // -18 dBFS safety cap
): Float32Array {
  const safeAmp = Math.min(0.25, Math.max(0.01, amplitudeLinear));
  const totalSamples = Math.max(64, Math.round((sampleRate * durationMs) / 1000));
  const out = new Float32Array(totalSamples);
  const f1 = 200;
  const f2 = Math.min(6000, sampleRate * 0.4);
  const T = totalSamples / sampleRate;
  const k = Math.log(f2 / f1);

  for (let n = 0; n < totalSamples; n++) {
    const t = n / sampleRate;
    const phase = (2 * Math.PI * f1 * T * (Math.exp((k * t) / T) - 1)) / k;
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, totalSamples - 1)));
    out[n] = Math.sin(phase) * hann * safeAmp;
  }
  return out;
}

/**
 * Estimates end-to-end playback + acoustic latency and relative speaker gain by normalized
 * cross-correlation between `referenceChirp` and `capturedMicBuffer`.
 */
export function estimateLatencyFromCapturedChirp(
  referenceChirp: Float32Array,
  capturedMicBuffer: Float32Array,
  sampleRate: number,
  maxSearchMs = 1500,
): {
  readonly delayMs: number;
  readonly delaySamples: number;
  readonly correlationConfidence: number;
  readonly relativeGainDb: number;
} {
  const refLen = referenceChirp.length;
  const maxLag = Math.min(
    Math.max(0, capturedMicBuffer.length - refLen),
    Math.round((sampleRate * maxSearchMs) / 1000),
  );
  if (refLen === 0 || capturedMicBuffer.length < refLen) {
    return { delayMs: 0, delaySamples: 0, correlationConfidence: 0, relativeGainDb: 0 };
  }

  let refEnergy = 0;
  for (let i = 0; i < refLen; i++) {
    refEnergy += referenceChirp[i]! * referenceChirp[i]!;
  }
  if (refEnergy < 1e-12) {
    return { delayMs: 0, delaySamples: 0, correlationConfidence: 0, relativeGainDb: 0 };
  }

  let bestLag = 0;
  let bestNormCorr = -1;
  let bestSegmentEnergy = 0;

  // Coarse step (4 samples) followed by exact 1-sample refinement around peak for fast O(N) execution
  const step = refLen > 1024 ? 4 : 1;
  for (let lag = 0; lag <= maxLag; lag += step) {
    let dot = 0;
    let segEnergy = 0;
    for (let i = 0; i < refLen; i++) {
      const y = capturedMicBuffer[lag + i]!;
      dot += referenceChirp[i]! * y;
      segEnergy += y * y;
    }
    const denom = Math.sqrt(refEnergy * Math.max(1e-12, segEnergy));
    const corr = dot / denom;
    if (corr > bestNormCorr) {
      bestNormCorr = corr;
      bestLag = lag;
      bestSegmentEnergy = segEnergy;
    }
  }

  const refineStart = Math.max(0, bestLag - step);
  const refineEnd = Math.min(maxLag, bestLag + step);
  for (let lag = refineStart; lag <= refineEnd; lag++) {
    let dot = 0;
    let segEnergy = 0;
    for (let i = 0; i < refLen; i++) {
      const y = capturedMicBuffer[lag + i]!;
      dot += referenceChirp[i]! * y;
      segEnergy += y * y;
    }
    const denom = Math.sqrt(refEnergy * Math.max(1e-12, segEnergy));
    const corr = dot / denom;
    if (corr > bestNormCorr) {
      bestNormCorr = corr;
      bestLag = lag;
      bestSegmentEnergy = segEnergy;
    }
  }

  const gainRatio = Math.sqrt(Math.max(1e-12, bestSegmentEnergy) / refEnergy);
  const relativeGainDb = 20 * Math.log10(gainRatio);

  return {
    delayMs: (bestLag / sampleRate) * 1000,
    delaySamples: bestLag,
    correlationConfidence: Math.max(0, Math.min(1, bestNormCorr)),
    relativeGainDb,
  };
}
