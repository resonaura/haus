/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { SpeakerRole } from './types.js';

/**
 * Spherical speaker coordinate relative to the primary listening position:
 * - `azimuthDeg`: 0° = Front Center, -30° = Front Left, +30° = Front Right, -110° = Surround Left, +110° = Surround Right
 * - `elevationDeg`: 0° = Ear level, +45° = Overhead / Height speaker
 * - `distanceM`: Physical distance from listener in meters (used for acoustic time-of-flight & 1/r gain trim)
 */
export interface SpeakerPosition3D {
  readonly role: SpeakerRole;
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
  readonly distanceM: number;
}

export const STANDARD_SPEAKER_GEOMETRY: Readonly<Record<SpeakerRole, SpeakerPosition3D>> = {
  MONO: { role: 'MONO', azimuthDeg: 0, elevationDeg: 0, distanceM: 2.0 },
  FL: { role: 'FL', azimuthDeg: -30, elevationDeg: 0, distanceM: 2.2 },
  FR: { role: 'FR', azimuthDeg: 30, elevationDeg: 0, distanceM: 2.2 },
  FC: { role: 'FC', azimuthDeg: 0, elevationDeg: 0, distanceM: 2.0 },
  LFE: { role: 'LFE', azimuthDeg: 0, elevationDeg: -15, distanceM: 2.4 },
  SL: { role: 'SL', azimuthDeg: -100, elevationDeg: 0, distanceM: 1.8 },
  SR: { role: 'SR', azimuthDeg: 100, elevationDeg: 0, distanceM: 1.8 },
  BL: { role: 'BL', azimuthDeg: -145, elevationDeg: 0, distanceM: 2.0 },
  BR: { role: 'BR', azimuthDeg: 145, elevationDeg: 0, distanceM: 2.0 },
  TFL: { role: 'TFL', azimuthDeg: -35, elevationDeg: 45, distanceM: 2.3 },
  TFR: { role: 'TFR', azimuthDeg: 35, elevationDeg: 45, distanceM: 2.3 },
  TRL: { role: 'TRL', azimuthDeg: -135, elevationDeg: 45, distanceM: 2.3 },
  TRR: { role: 'TRR', azimuthDeg: 135, elevationDeg: 45, distanceM: 2.3 },
};

export interface SpatialAudioObject {
  readonly id: string;
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
  readonly distanceM: number;
  readonly spread: number; // 0..1 point-source to diffuse
  readonly gainLinear: number;
  readonly lfeSendLinear?: number;
}

export interface HeadOrientation {
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly rollDeg: number;
}

/**
 * Honest format & licensing classification: never labels stereo upmixing, discrete 5.1/7.1.4 PCM,
 * or Haus VBAP/Ambisonics rendering as "Dolby Atmos" unless genuine licensed bitstream passthrough is active.
 */
export type SpatialFormatClassification =
  | 'stereo-pcm'
  | 'multichannel-pcm'
  | 'haus-spatial-vbap'
  | 'ambisonics-foa'
  | 'binaural-hrtf'
  | 'bitstream-passthrough-dolby-licensed';

export interface Cartesian3D {
  readonly x: number; // Right +
  readonly y: number; // Forward +
  readonly z: number; // Up +
}

export function sphericalToCartesian(azimuthDeg: number, elevationDeg: number): Cartesian3D {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  return {
    x: Math.sin(az) * cosEl,
    y: Math.cos(az) * cosEl,
    z: Math.sin(el),
  };
}

export function rotateObjectForHeadTracking(
  obj: Pick<SpatialAudioObject, 'azimuthDeg' | 'elevationDeg'>,
  head?: HeadOrientation,
): { readonly azimuthDeg: number; readonly elevationDeg: number } {
  if (!head) return { azimuthDeg: obj.azimuthDeg, elevationDeg: obj.elevationDeg };
  let relAz = obj.azimuthDeg - head.yawDeg;
  while (relAz > 180) relAz -= 360;
  while (relAz < -180) relAz += 360;
  const relEl = Math.max(-90, Math.min(90, obj.elevationDeg - head.pitchDeg));
  return { azimuthDeg: relAz, elevationDeg: relEl };
}

/**
 * Computes energy-normalized 3D Vector-Aligned / All-Round Panning gains across arbitrary speaker geometries,
 * including overhead height channels (`5.1.2`, `7.1.4`) and asymmetrical room speaker placements.
 */
export function computeSpatialObjectSpeakerGains(
  object: SpatialAudioObject,
  speakers: readonly SpeakerPosition3D[],
  head?: HeadOrientation,
): ReadonlyMap<SpeakerRole, number> {
  const gains = new Map<SpeakerRole, number>();
  if (speakers.length === 0) return gains;

  const oriented = rotateObjectForHeadTracking(object, head);
  const srcVec = sphericalToCartesian(oriented.azimuthDeg, oriented.elevationDeg);
  const spread = Math.max(0, Math.min(1, object.spread));
  const sharpness = 1 + (1 - spread) * 5; // sharp exponent 6 for point source, 1 for wide spread

  const nonLfe = speakers.filter((s) => s.role !== 'LFE');
  const lfeSpeaker = speakers.find((s) => s.role === 'LFE');
  if (lfeSpeaker && object.lfeSendLinear && object.lfeSendLinear > 0) {
    gains.set('LFE', object.lfeSendLinear * object.gainLinear);
  }
  if (nonLfe.length === 0) return gains;

  const rawWeights: number[] = [];
  let energySum = 0;

  for (const spk of nonLfe) {
    const spkVec = sphericalToCartesian(spk.azimuthDeg, spk.elevationDeg);
    const dot = srcVec.x * spkVec.x + srcVec.y * spkVec.y + srcVec.z * spkVec.z;
    const positive = Math.max(0, (dot + 1) * 0.5);
    const w = Math.pow(positive, sharpness);
    rawWeights.push(w);
    energySum += w * w;
  }

  const norm = energySum > 1e-8 ? 1 / Math.sqrt(energySum) : 1 / Math.sqrt(nonLfe.length);
  nonLfe.forEach((spk, i) => {
    const w = energySum > 1e-8 ? rawWeights[i]! * norm : norm;
    gains.set(spk.role, w * object.gainLinear);
  });

  return gains;
}

/**
 * First-Order Ambisonics (ACN channel order [W=0, Y=1, Z=2, X=3], SN3D normalization) encoder weights.
 */
export function encodeFirstOrderAmbisonics(
  azimuthDeg: number,
  elevationDeg: number,
): readonly [number, number, number, number] {
  // Note: Ambisonics convention uses counter-clockwise azimuth (+left), whereas cinema uses +right.
  const ccwAzRad = (-azimuthDeg * Math.PI) / 180;
  const elRad = (elevationDeg * Math.PI) / 180;
  const w = 1.0;
  const y = Math.sin(ccwAzRad) * Math.cos(elRad);
  const z = Math.sin(elRad);
  const x = Math.cos(ccwAzRad) * Math.cos(elRad);
  return [w, y, z, x];
}

/**
 * Binaural stereo panning coefficients (ITD delay in samples + ILD left/right amplitude)
 * using Woodworth spherical-head interaural time difference (`r = 0.0875 m`, `c = 343.2 m/s`).
 */
export function computeBinauralCues(
  azimuthDeg: number,
  elevationDeg: number,
  sampleRate: number,
  head?: HeadOrientation,
): {
  readonly leftGain: number;
  readonly rightGain: number;
  readonly leftDelaySamples: number;
  readonly rightDelaySamples: number;
} {
  const oriented = rotateObjectForHeadTracking({ azimuthDeg, elevationDeg }, head);
  const azRad = (oriented.azimuthDeg * Math.PI) / 180;
  const sinAz = Math.sin(azRad); // -1 full left, +1 full right
  const headRadiusM = 0.0875;
  const speedOfSound = 343.2;
  const absTheta = Math.abs(azRad);
  const cappedTheta = Math.min(Math.PI / 2, absTheta);
  const itdSeconds = (headRadiusM / speedOfSound) * (cappedTheta + Math.sin(cappedTheta));
  const itdSamples = itdSeconds * sampleRate;

  const panAngle = ((sinAz + 1) * Math.PI) / 4; // 0..pi/2 constant-power panner + head shadow
  const leftGain = Math.cos(panAngle);
  const rightGain = Math.sin(panAngle);

  return {
    leftGain,
    rightGain,
    leftDelaySamples: sinAz > 0 ? itdSamples : 0,
    rightDelaySamples: sinAz < 0 ? itdSamples : 0,
  };
}
