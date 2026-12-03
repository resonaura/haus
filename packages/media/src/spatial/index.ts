/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  CHANNEL_LAYOUT_ROLES,
  computeBinauralCues,
  computeSpatialObjectSpeakerGains,
  encodeFirstOrderAmbisonics,
  STANDARD_SPEAKER_GEOMETRY,
  type ChannelLayoutId,
  type HeadOrientation,
  type SpatialAudioObject,
  type SpatialFormatClassification,
  type SpeakerPosition3D,
  type SpeakerRole,
} from '@haus/core/media';
import { MultiChannelDelayLine } from '../dsp/dynamics.js';

export interface SpatialObjectInputStem {
  readonly object: SpatialAudioObject;
  readonly monoSamples: Float32Array;
}

/**
 * Multi-object 3D spatial audio renderer supporting:
 * 1. Arbitrary multichannel speaker layouts (`2.0` through `7.1.4` + custom room speaker geometry) via energy-preserving 3D panning.
 * 2. First-Order Ambisonics (ACN/SN3D 4-channel B-format) encoding & virtual-speaker decoding.
 * 3. Head-tracked binaural headphone rendering (ITD fractional sample delay + ILD).
 *
 * Explicitly classifies its output (`haus-spatial-vbap`, `ambisonics-foa`, `binaural-hrtf`) and never mislabels
 * non-Dolby processing as Dolby Atmos.
 */
export class SpatialAudioRenderer {
  private readonly speakers: readonly SpeakerPosition3D[];
  private readonly binauralDelayLeft: MultiChannelDelayLine;
  private readonly binauralDelayRight: MultiChannelDelayLine;
  private headOrientation?: HeadOrientation;

  constructor(
    private readonly sampleRate: number,
    layoutOrGeometry: Exclude<ChannelLayoutId, 'custom'> | readonly SpeakerPosition3D[],
  ) {
    this.speakers = Array.isArray(layoutOrGeometry)
      ? layoutOrGeometry
      : CHANNEL_LAYOUT_ROLES[layoutOrGeometry as Exclude<ChannelLayoutId, 'custom'>].map(
          (role) => STANDARD_SPEAKER_GEOMETRY[role],
        );
    this.binauralDelayLeft = new MultiChannelDelayLine(1, sampleRate, 10);
    this.binauralDelayRight = new MultiChannelDelayLine(1, sampleRate, 10);
  }

  setHeadOrientation(orientation?: HeadOrientation): void {
    this.headOrientation = orientation;
  }

  get speakerRoles(): readonly SpeakerRole[] {
    return this.speakers.map((s) => s.role);
  }

  get formatClassification(): SpatialFormatClassification {
    return 'haus-spatial-vbap';
  }

  /**
   * Renders `N` spatial audio object stems into an interleaved speaker bed matching `this.speakers`.
   */
  renderObjectsToSpeakers(
    stems: readonly SpatialObjectInputStem[],
    interleavedOut: Float32Array,
    frames: number,
  ): void {
    const outCh = this.speakers.length;
    interleavedOut.fill(0, 0, frames * outCh);
    if (outCh === 0 || stems.length === 0) return;

    for (const stem of stems) {
      const gainsByRole = computeSpatialObjectSpeakerGains(
        stem.object,
        this.speakers,
        this.headOrientation,
      );
      const count = Math.min(frames, stem.monoSamples.length);
      for (let c = 0; c < outCh; c++) {
        const g = gainsByRole.get(this.speakers[c]!.role) ?? 0;
        if (g < 1e-7) continue;
        for (let f = 0; f < count; f++) {
          interleavedOut[f * outCh + c] = interleavedOut[f * outCh + c]! + stem.monoSamples[f]! * g;
        }
      }
    }
  }

  /**
   * Encodes `N` spatial object stems into 4-channel First-Order Ambisonics B-format (`[W, Y, Z, X]`, SN3D).
   */
  encodeObjectsToAmbisonicsFoa(
    stems: readonly SpatialObjectInputStem[],
    foaInterleavedOut: Float32Array,
    frames: number,
  ): SpatialFormatClassification {
    foaInterleavedOut.fill(0, 0, frames * 4);
    for (const stem of stems) {
      const [w, y, z, x] = encodeFirstOrderAmbisonics(
        stem.object.azimuthDeg,
        stem.object.elevationDeg,
      );
      const g = stem.object.gainLinear;
      const count = Math.min(frames, stem.monoSamples.length);
      for (let f = 0; f < count; f++) {
        const s = stem.monoSamples[f]! * g;
        const base = f * 4;
        foaInterleavedOut[base + 0] = foaInterleavedOut[base + 0]! + s * w;
        foaInterleavedOut[base + 1] = foaInterleavedOut[base + 1]! + s * y;
        foaInterleavedOut[base + 2] = foaInterleavedOut[base + 2]! + s * z;
        foaInterleavedOut[base + 3] = foaInterleavedOut[base + 3]! + s * x;
      }
    }
    return 'ambisonics-foa';
  }

  /**
   * Decodes 4-channel ACN/SN3D First-Order Ambisonics B-format onto `this.speakers` via virtual hypercardioid sampling.
   */
  decodeAmbisonicsFoaToSpeakers(
    foaInterleavedIn: Float32Array,
    interleavedOut: Float32Array,
    frames: number,
  ): void {
    const outCh = this.speakers.length;
    interleavedOut.fill(0, 0, frames * outCh);
    if (outCh === 0) return;
    const scale = 1 / outCh;

    for (let c = 0; c < outCh; c++) {
      const spk = this.speakers[c]!;
      if (spk.role === 'LFE') {
        for (let f = 0; f < frames; f++) {
          interleavedOut[f * outCh + c] = foaInterleavedIn[f * 4]! * 0.5;
        }
        continue;
      }
      const [w, y, z, x] = encodeFirstOrderAmbisonics(spk.azimuthDeg, spk.elevationDeg);
      for (let f = 0; f < frames; f++) {
        const base = f * 4;
        const decoded =
          (foaInterleavedIn[base + 0]! * w +
            foaInterleavedIn[base + 1]! * y +
            foaInterleavedIn[base + 2]! * z +
            foaInterleavedIn[base + 3]! * x) *
          scale *
          2.0;
        interleavedOut[f * outCh + c] = decoded;
      }
    }
  }

  /**
   * Renders spatial object stems into a head-tracked stereo binaural headphone stream.
   */
  renderObjectsBinaural(
    stems: readonly SpatialObjectInputStem[],
    stereoInterleavedOut: Float32Array,
    frames: number,
  ): SpatialFormatClassification {
    stereoInterleavedOut.fill(0, 0, frames * 2);
    const leftScratch = new Float32Array(frames);
    const rightScratch = new Float32Array(frames);

    for (const stem of stems) {
      const cues = computeBinauralCues(
        stem.object.azimuthDeg,
        stem.object.elevationDeg,
        this.sampleRate,
        this.headOrientation,
      );
      const count = Math.min(frames, stem.monoSamples.length);
      for (let f = 0; f < count; f++) {
        leftScratch[f] = stem.monoSamples[f]! * cues.leftGain * stem.object.gainLinear;
        rightScratch[f] = stem.monoSamples[f]! * cues.rightGain * stem.object.gainLinear;
      }
      this.binauralDelayLeft.setDelayMs((cues.leftDelaySamples / this.sampleRate) * 1000, true);
      this.binauralDelayRight.setDelayMs((cues.rightDelaySamples / this.sampleRate) * 1000, true);
      this.binauralDelayLeft.processInterleaved(leftScratch);
      this.binauralDelayRight.processInterleaved(rightScratch);

      for (let f = 0; f < count; f++) {
        stereoInterleavedOut[f * 2] = stereoInterleavedOut[f * 2]! + leftScratch[f]!;
        stereoInterleavedOut[f * 2 + 1] = stereoInterleavedOut[f * 2 + 1]! + rightScratch[f]!;
      }
    }

    return 'binaural-hrtf';
  }
}
