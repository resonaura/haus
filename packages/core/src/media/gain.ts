/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export const SAFE_DEFAULT_STARTUP_VOLUME_PCT = 25;
export const SAFE_MAX_AUTOMATIC_STARTUP_VOLUME_PCT = 35;
export const GAIN_DYNAMIC_RANGE_DB = 50;

export function normalizeVolumePct(
  value: unknown,
  fallback = SAFE_DEFAULT_STARTUP_VOLUME_PCT,
): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.round(Math.max(0, Math.min(100, num)));
}

/**
 * Resolves a safe startup volume percentage. Never initializes uncalibrated or automatic
 * routes at 100% / 0 dBFS; caps automatic/saved startup volumes at `SAFE_MAX_AUTOMATIC_STARTUP_VOLUME_PCT`
 * unless explicitly requested below that or raised interactively after route start.
 */
export function resolveSafeStartupVolumePct(
  requestedPct: unknown,
  fallback = SAFE_DEFAULT_STARTUP_VOLUME_PCT,
): number {
  const normalized = normalizeVolumePct(requestedPct, fallback);
  return Math.min(normalized, SAFE_MAX_AUTOMATIC_STARTUP_VOLUME_PCT);
}

/**
 * Perceptual decibel taper across [0..100]%:
 * - 0% or muted -> -Infinity dB (digital silence)
 * - 25% -> -37.5 dB
 * - 50% -> -25.0 dB
 * - 60% -> -20.0 dB (~0.10x linear amplitude)
 * - 88% -> -6.0 dB (~0.50x linear amplitude)
 * - 100% -> 0.0 dB (1.0x linear amplitude)
 */
export function volumePctToDb(volumePct: number, muted = false): number {
  if (muted) return Number.NEGATIVE_INFINITY;
  const pct = normalizeVolumePct(volumePct, 0);
  if (pct <= 0) return Number.NEGATIVE_INFINITY;
  return -GAIN_DYNAMIC_RANGE_DB * (1 - pct / 100);
}

/**
 * Converts a UI volume percentage [0..100] and mute state to linear PCM sample multiplier [0..1].
 */
export function volumePctToLinearAmplitude(volumePct: number, muted = false): number {
  const db = volumePctToDb(volumePct, muted);
  if (!Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(1, Math.pow(10, db / 20)));
}

export function linearAmplitudeToVolumePct(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return 0;
  const clamped = Math.min(1, linear);
  const db = 20 * Math.log10(clamped);
  if (db <= -GAIN_DYNAMIC_RANGE_DB) return 1;
  return Math.round(Math.max(1, Math.min(100, (1 + db / GAIN_DYNAMIC_RANGE_DB) * 100)));
}

export interface EndpointGainResolution {
  readonly effectiveVolumePct: number;
  readonly effectiveMuted: boolean;
  readonly db: number;
  readonly linearAmplitude: number;
}

/**
 * Combines master route volume, master mute, per-endpoint slider volume, per-endpoint mute,
 * and group per-speaker trim (dB) into one coherent perceptual gain & PCM multiplier.
 */
export function computeEffectiveEndpointGain(input: {
  readonly masterVolumePct: number;
  readonly masterMuted: boolean;
  readonly endpointVolumePct?: number;
  readonly endpointMuted?: boolean;
  readonly endpointTrimDb?: number;
}): EndpointGainResolution {
  const effectiveVolumePct = normalizeVolumePct(
    input.endpointVolumePct ?? input.masterVolumePct,
    SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  );
  const effectiveMuted =
    Boolean(input.masterMuted) || Boolean(input.endpointMuted) || effectiveVolumePct <= 0;
  if (effectiveMuted) {
    return {
      effectiveVolumePct: 0,
      effectiveMuted: true,
      db: Number.NEGATIVE_INFINITY,
      linearAmplitude: 0,
    };
  }
  const baseDb = volumePctToDb(effectiveVolumePct, false);
  const trimDb =
    typeof input.endpointTrimDb === 'number' && Number.isFinite(input.endpointTrimDb)
      ? Math.max(-24, Math.min(12, input.endpointTrimDb))
      : 0;
  const db = Math.min(0, baseDb + trimDb);
  const linearAmplitude = Math.max(0, Math.min(1, Math.pow(10, db / 20)));
  return {
    effectiveVolumePct,
    effectiveMuted: false,
    db,
    linearAmplitude,
  };
}
