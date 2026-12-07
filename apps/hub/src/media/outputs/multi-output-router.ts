/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { PcmOutput } from '@haus/media';
import {
  CHANNEL_LAYOUT_ROLES,
  type ChannelLayoutId,
  type HubPhysicalOutputSlot,
  type SpeakerRole,
} from '@haus/core/media';

export interface ReceiverOutputTelemetry {
  readonly outputMode: 'physical' | 'loopback' | 'null' | 'test-denied';
  readonly configuredOutputDeviceId?: string;
  readonly activeOutputIds: readonly string[];
  readonly activeOutputCount: number;
  readonly volumePct: number;
  readonly framesByProtocol: Readonly<Record<string, number>>;
  readonly framesByOutputId: Readonly<Record<string, number>>;
  readonly totalFramesDelivered: number;
}

export interface SlotOutputRuntime {
  slot: HubPhysicalOutputSlot;
  readonly channels: number;
  readonly delayLine: SlotDelayLine;
  readonly lfeFilter: SubwooferLowPassFilter;
  output?: PcmOutput;
  opening?: Promise<PcmOutput | undefined>;
  started: boolean;
  ptsSec: number;
}

export interface ReceiverOutputSinkOptions {
  readonly loopbackSinkPath?: string;
  readonly loopbackSinksByOutputId?: Readonly<Record<string, string>>;
  readonly forceNull?: boolean;
  readonly onSlotPcmRendered?: (
    slotId: string,
    pcm: Float32Array,
    frames: number,
    channels: number,
  ) => void;
}

const MAX_DELAY_MS = 1000;

/**
 * Sample-accurate interleaved PCM ring delay line for synchronizing heterogeneous
 * physical Hub audio outputs (e.g., USB DAC #1 + USB DAC #2 assembled into a 4.0 array).
 */
export class SlotDelayLine {
  private buffer: Float32Array;
  private writeFrame = 0;
  private capacityFrames: number;
  private delayFrames: number;
  readonly channels: number;
  readonly sampleRate: number;

  constructor(sampleRate: number, channels: number, initialDelayMs = 0) {
    this.sampleRate = Math.max(8000, Math.round(sampleRate));
    this.channels = Math.max(1, Math.min(8, Math.round(channels)));
    this.capacityFrames = Math.ceil((this.sampleRate * MAX_DELAY_MS) / 1000) + 1024;
    this.buffer = new Float32Array(this.capacityFrames * this.channels);
    this.delayFrames = this.clampDelayFrames(initialDelayMs);
  }

  private clampDelayFrames(delayMs: number): number {
    const safeMs = Number.isFinite(delayMs) ? Math.max(0, Math.min(MAX_DELAY_MS, delayMs)) : 0;
    return Math.min(this.capacityFrames - 1, Math.round((safeMs / 1000) * this.sampleRate));
  }

  get currentDelayMs(): number {
    return (this.delayFrames / this.sampleRate) * 1000;
  }

  setDelayMs(delayMs: number): void {
    this.delayFrames = this.clampDelayFrames(delayMs);
  }

  process(interleaved: Float32Array, frames: number): Float32Array {
    if (frames <= 0) return new Float32Array(0);
    if (this.delayFrames === 0) {
      // Keep ring warm so raising delay live does not play stale audio.
      for (let f = 0; f < frames; f++) {
        const dstBase = this.writeFrame * this.channels;
        const srcBase = f * this.channels;
        for (let c = 0; c < this.channels; c++) {
          this.buffer[dstBase + c] = interleaved[srcBase + c] ?? 0;
        }
        this.writeFrame = (this.writeFrame + 1) % this.capacityFrames;
      }
      return interleaved.subarray(0, frames * this.channels);
    }

    const out = new Float32Array(frames * this.channels);
    for (let f = 0; f < frames; f++) {
      const dstBase = this.writeFrame * this.channels;
      const srcBase = f * this.channels;
      for (let c = 0; c < this.channels; c++) {
        this.buffer[dstBase + c] = interleaved[srcBase + c] ?? 0;
      }
      const readFrame =
        (this.writeFrame - this.delayFrames + this.capacityFrames) % this.capacityFrames;
      const readBase = readFrame * this.channels;
      for (let c = 0; c < this.channels; c++) {
        out[srcBase + c] = this.buffer[readBase + c] ?? 0;
      }
      this.writeFrame = (this.writeFrame + 1) % this.capacityFrames;
    }
    return out;
  }
}

/**
 * Simple stateful 2nd-order Butterworth 80 Hz low-pass filter for synthesized LFE/subwoofer slots
 * when incoming audio is 2.0 stereo without a discrete LFE channel.
 */
export class SubwooferLowPassFilter {
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(sampleRate: number, cutoffHz = 80) {
    const w0 = (2 * Math.PI * cutoffHz) / Math.max(8000, sampleRate);
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    const alpha = sinW / Math.SQRT2;
    const a0 = 1 + alpha;
    this.b0 = (1 - cosW) / 2 / a0;
    this.b1 = (1 - cosW) / a0;
    this.b2 = (1 - cosW) / 2 / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  processSample(x: number): number {
    const y =
      this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

export function resolveInputChannelRoles(
  inputChannels: number,
  preferredLayout?: ChannelLayoutId,
): readonly SpeakerRole[] {
  if (
    preferredLayout &&
    preferredLayout !== 'custom' &&
    CHANNEL_LAYOUT_ROLES[preferredLayout].length === inputChannels
  ) {
    return CHANNEL_LAYOUT_ROLES[preferredLayout];
  }
  switch (inputChannels) {
    case 1:
      return ['MONO'];
    case 2:
      return ['FL', 'FR'];
    case 3:
      return ['FL', 'FR', 'LFE'];
    case 4:
      return ['FL', 'FR', 'SL', 'SR'];
    case 6:
      return ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'];
    case 8:
      return ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', 'BL', 'BR'];
    default:
      return ['FL', 'FR'];
  }
}

export function resolveSlotOutputChannelCount(slot: HubPhysicalOutputSlot): number {
  if (slot.channelMode === 'mono') return 1;
  if (slot.channelMode === 'multichannel')
    return Math.max(4, Math.min(8, slot.assignedRoles.length));
  if (slot.channelMode === 'stereo') return 2;
  if (slot.assignedRoles.length >= 4) return Math.min(8, slot.assignedRoles.length);
  return 2;
}

function softLimit(sample: number): number {
  if (sample > 0.96 || sample < -0.96) return Math.tanh(sample);
  return sample;
}

/**
 * Extracts and mixes the exact speaker roles assigned to `slot` from an arbitrary
 * 1..8 channel interleaved PCM block, applying per-slot gain trim, mono summing,
 * stereo-to-rear fill when a 2.0 stream feeds a 4.0+ multi-DAC system, and optional
 * 80 Hz Butterworth low-pass filtering for LFE-only slots.
 */
export function extractSlotPcmFromStream(input: {
  readonly interleaved: Float32Array;
  readonly frames: number;
  readonly inputChannels: number;
  readonly inputRoles: readonly SpeakerRole[];
  readonly slot: HubPhysicalOutputSlot;
  readonly lfeFilter?: SubwooferLowPassFilter;
}): { readonly pcm: Float32Array; readonly outputChannels: number } {
  const outCh = resolveSlotOutputChannelCount(input.slot);
  const out = new Float32Array(input.frames * outCh);
  const trimLinear = 10 ** (Math.max(-24, Math.min(12, input.slot.gainTrimDb)) / 20);
  const inCh = Math.max(1, input.inputChannels);
  const roleIdx = (role: SpeakerRole) => input.inputRoles.indexOf(role);
  const idxFL = roleIdx('FL');
  const idxFR = roleIdx('FR');
  const idxMONO = roleIdx('MONO');

  const sampleForRole = (frameBase: number, role: SpeakerRole): number => {
    const exact = roleIdx(role);
    if (exact >= 0) return input.interleaved[frameBase + exact] ?? 0;

    if (role === 'MONO') {
      if (idxFL >= 0 && idxFR >= 0) {
        return (
          ((input.interleaved[frameBase + idxFL] ?? 0) +
            (input.interleaved[frameBase + idxFR] ?? 0)) *
          0.7071
        );
      }
      return input.interleaved[frameBase] ?? 0;
    }
    if (role === 'LFE') {
      const mono =
        idxFL >= 0 && idxFR >= 0
          ? ((input.interleaved[frameBase + idxFL] ?? 0) +
              (input.interleaved[frameBase + idxFR] ?? 0)) *
            0.5
          : (input.interleaved[frameBase] ?? 0);
      return input.lfeFilter ? input.lfeFilter.processSample(mono) : mono;
    }
    if (role === 'FC') {
      if (idxFL >= 0 && idxFR >= 0) {
        return (
          ((input.interleaved[frameBase + idxFL] ?? 0) +
            (input.interleaved[frameBase + idxFR] ?? 0)) *
          0.7071
        );
      }
      return input.interleaved[frameBase] ?? 0;
    }
    // Stereo input feeding a 4.0/5.1/7.1 multi-DAC rear slot: map FL->SL/BL and FR->SR/BR cleanly.
    if (role === 'SL' || role === 'BL' || role === 'TFL' || role === 'TRL') {
      if (idxFL >= 0) return (input.interleaved[frameBase + idxFL] ?? 0) * 0.78;
      if (idxMONO >= 0) return (input.interleaved[frameBase + idxMONO] ?? 0) * 0.78;
    }
    if (role === 'SR' || role === 'BR' || role === 'TFR' || role === 'TRR') {
      if (idxFR >= 0) return (input.interleaved[frameBase + idxFR] ?? 0) * 0.78;
      if (idxMONO >= 0) return (input.interleaved[frameBase + idxMONO] ?? 0) * 0.78;
    }
    if ((role === 'FL' || role === 'FR') && idxMONO >= 0) {
      return (input.interleaved[frameBase + idxMONO] ?? 0) * 0.7071;
    }
    return input.interleaved[frameBase] ?? 0;
  };

  const roles =
    input.slot.assignedRoles.length > 0 ? input.slot.assignedRoles : (['FL', 'FR'] as const);
  for (let f = 0; f < input.frames; f++) {
    const inBase = f * inCh;
    const outBase = f * outCh;
    if (outCh === 1) {
      // Mono slot: average all assigned roles with equal-power scaling.
      let sum = 0;
      for (const r of roles) sum += sampleForRole(inBase, r);
      const scale = roles.length > 1 ? 1 / Math.sqrt(roles.length) : 1;
      out[outBase] = softLimit(sum * scale * trimLinear);
    } else if (roles.length === 1 && outCh === 2) {
      const s = softLimit(sampleForRole(inBase, roles[0]!) * trimLinear);
      out[outBase] = s;
      out[outBase + 1] = s;
    } else {
      for (let c = 0; c < outCh; c++) {
        const r = roles[c % roles.length]!;
        out[outBase + c] = softLimit(sampleForRole(inBase, r) * trimLinear);
      }
    }
  }
  return { pcm: out, outputChannels: outCh };
}

/**
 * Generates a gentle, warm two-note harmonic identification chime (default 420 ms @ 48 kHz,
 * strictly bounded <= -18 dBFS) with smooth cosine attack, velvety decay, and optional
 * trailing silence padding so wireless receiver buffers drain cleanly without clicks.
 */
export function generateSafeRoleChimePcm(input: {
  readonly role: string;
  readonly levelDbfs: number;
  readonly sampleRate?: number;
  readonly durationMs?: number;
  readonly tailSilenceMs?: number;
  readonly channels?: number;
}): { readonly pcm: Float32Array; readonly frames: number; readonly peakDbfs: number } {
  const sr = input.sampleRate ?? 48_000;
  const durationMs = Math.max(80, Math.min(900, input.durationMs ?? 420));
  const tailSilenceMs = Math.max(0, Math.min(400, input.tailSilenceMs ?? 0));
  const channels = Math.max(1, Math.min(2, input.channels ?? 2));
  const safeLevel = Math.min(-18, Math.max(-48, input.levelDbfs));
  const amp = 10 ** (safeLevel / 20);
  const chimeFrames = Math.round((sr * durationMs) / 1000);
  const tailFrames = Math.round((sr * tailSilenceMs) / 1000);
  const totalFrames = chimeFrames + tailFrames;
  const freqByRole: Record<string, number> = {
    LFE: 78,
    FL: 440,
    FR: 554.37,
    FC: 493.88,
    SL: 392,
    SR: 659.25,
    BL: 349.23,
    BR: 739.99,
    TFL: 880,
    TFR: 987.77,
    TRL: 830.61,
    TRR: 1046.5,
    MONO: 523.25,
  };
  const rootHz = freqByRole[input.role] ?? 523.25;
  const secondHz = input.role === 'LFE' ? rootHz * 1.25 : rootHz * 1.4983;
  const note2Start = Math.round(chimeFrames * 0.36);
  const attackFrames = Math.max(1, Math.round(sr * 0.016));
  const pcm = new Float32Array(totalFrames * channels);
  for (let i = 0; i < chimeFrames; i++) {
    const t = i / sr;
    const attack1 = i < attackFrames ? 0.5 * (1 - Math.cos((Math.PI * i) / attackFrames)) : 1;
    const decay1 = Math.exp(-t * 8.5);
    const fadeOut =
      i > chimeFrames - attackFrames
        ? 0.5 * (1 + Math.cos((Math.PI * (i - (chimeFrames - attackFrames))) / attackFrames))
        : 1;
    let s =
      (Math.sin(2 * Math.PI * rootHz * t) * 0.72 + Math.sin(2 * Math.PI * rootHz * 2 * t) * 0.14) *
      attack1 *
      decay1;
    if (i >= note2Start) {
      const i2 = i - note2Start;
      const t2 = i2 / sr;
      const attack2 = i2 < attackFrames ? 0.5 * (1 - Math.cos((Math.PI * i2) / attackFrames)) : 1;
      const decay2 = Math.exp(-t2 * 9.5);
      s += Math.sin(2 * Math.PI * secondHz * t2) * 0.42 * attack2 * decay2;
    }
    const sample = Math.max(-amp, Math.min(amp, s * amp * fadeOut));
    if (channels === 1) {
      pcm[i] = sample;
    } else {
      pcm[i * 2] = input.role === 'FR' || input.role === 'SR' || input.role === 'BR' ? 0 : sample;
      pcm[i * 2 + 1] =
        input.role === 'FL' || input.role === 'SL' || input.role === 'BL' ? 0 : sample;
    }
  }
  return { pcm, frames: totalFrames, peakDbfs: safeLevel };
}

/** Encodes interleaved Float32 PCM (`-1..1`) into a standard 16-bit RIFF/PCM WAV buffer. */
export function encodePcmFloat32ToWavBuffer(
  pcm: Float32Array,
  sampleRate = 48_000,
  channels = 2,
): Buffer {
  const dataBytes = pcm.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < pcm.length; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i] ?? 0));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buf;
}
