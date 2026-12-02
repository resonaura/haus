/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { quantizeKelvin, type KelvinBounds } from './color.js';

export type AdaptiveLightingOwner = 'native' | 'haus';

export type AdaptiveLightingConfig = {
  readonly enabled: boolean;
  readonly managedBy: AdaptiveLightingOwner;
  readonly minKelvin?: number;
  readonly maxKelvin?: number;
  readonly sunriseMinutes?: number;
  readonly sunsetMinutes?: number;
  readonly timeZone?: string;
  readonly adaptBrightness?: boolean;
  readonly minBrightnessPct?: number;
  readonly maxBrightnessPct?: number;
  readonly manualOverride?: boolean;
  readonly manualOverrideAt?: number;
  readonly updatedAt?: number;
};

export type AdaptiveLightingConfigMap = Record<string, AdaptiveLightingConfig>;

export type AdaptiveLightingPhase = 'night' | 'sunrise' | 'day' | 'sunset';

export type AdaptiveLightingTarget = {
  readonly kelvin: number;
  readonly brightnessPct?: number;
  readonly phase: AdaptiveLightingPhase;
  readonly localMinutes: number;
};

export const HAUS_ADAPTIVE_COMMAND_TAG = 'haus.adaptive_lighting';
export const DEFAULT_SUNRISE_MINUTES = 6 * 60 + 30;
export const DEFAULT_SUNSET_MINUTES = 19 * 60;

/** Extracts DST-safe wall-clock minutes `[0..1439]` in the target IANA timezone. */
export function localMinutesInTimeZone(
  date: Date,
  timeZone?: string,
): { readonly minutes: number; readonly dateKey: string } {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      ...(timeZone ? { timeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const partValue = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((item) => item.type === type)?.value ?? '0');
    const year = partValue('year');
    const month = String(partValue('month')).padStart(2, '0');
    const day = String(partValue('day')).padStart(2, '0');
    const rawHour = partValue('hour');
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = partValue('minute');
    return {
      minutes: hour * 60 + minute,
      dateKey: `${year}-${month}-${day}`,
    };
  } catch {
    return {
      minutes: date.getHours() * 60 + date.getMinutes(),
      dateKey: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    };
  }
}

function cosineEase(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 0.5 - 0.5 * Math.cos(Math.PI * clamped);
}

/**
 * Computes the quantized circadian target color temperature (and optional brightness)
 * for a given timestamp, solar schedule, and light hardware bounds.
 */
export function computeCircadianTarget(
  date: Date,
  config: AdaptiveLightingConfig,
  bounds: KelvinBounds,
): AdaptiveLightingTarget {
  const { minutes } = localMinutesInTimeZone(date, config.timeZone);
  const sunrise = Math.max(120, Math.min(600, config.sunriseMinutes ?? DEFAULT_SUNRISE_MINUTES));
  const sunset = Math.max(
    sunrise + 240,
    Math.min(1320, config.sunsetMinutes ?? DEFAULT_SUNSET_MINUTES),
  );
  const minK = Math.max(bounds.minKelvin, config.minKelvin ?? bounds.minKelvin);
  const maxK = Math.max(minK, Math.min(bounds.maxKelvin, config.maxKelvin ?? bounds.maxKelvin));

  const morningStart = sunrise - 45;
  const morningEnd = sunrise + 150;
  const eveningStart = sunset - 150;
  const eveningEnd = sunset + 75;

  let factor = 0;
  let phase: AdaptiveLightingPhase = 'night';

  if (minutes >= morningStart && minutes < morningEnd) {
    phase = 'sunrise';
    factor = cosineEase((minutes - morningStart) / Math.max(1, morningEnd - morningStart));
  } else if (minutes >= morningEnd && minutes < eveningStart) {
    phase = 'day';
    const noon = (morningEnd + eveningStart) / 2;
    const halfSpan = Math.max(1, (eveningStart - morningEnd) / 2);
    const solarBump = Math.cos(((minutes - noon) / halfSpan) * (Math.PI / 2));
    factor = 0.72 + 0.28 * Math.max(0, solarBump);
  } else if (minutes >= eveningStart && minutes <= eveningEnd) {
    phase = 'sunset';
    factor = 1 - cosineEase((minutes - eveningStart) / Math.max(1, eveningEnd - eveningStart));
  }

  const rawKelvin = minK + factor * (maxK - minK);
  const kelvin = quantizeKelvin(rawKelvin, bounds);

  if (config.adaptBrightness) {
    const minB = Math.max(5, Math.min(100, config.minBrightnessPct ?? 35));
    const maxB = Math.max(minB, Math.min(100, config.maxBrightnessPct ?? 100));
    return {
      kelvin,
      brightnessPct: Math.round(minB + factor * (maxB - minB)),
      phase,
      localMinutes: minutes,
    };
  }

  return { kelvin, phase, localMinutes: minutes };
}

export type AdaptiveLightingEntityLike = {
  readonly entity_id: string;
  readonly state: string;
  readonly attributes: Record<string, unknown>;
};

export function findNativeAdaptiveLightingSwitch(
  lightEntityId: string,
  allEntities: readonly AdaptiveLightingEntityLike[] | undefined,
): { readonly entityId: string; readonly isOn: boolean } | undefined {
  if (!allEntities?.length || !lightEntityId.startsWith('light.')) return undefined;
  const lightSuffix = lightEntityId.slice('light.'.length);
  for (const candidate of allEntities) {
    if (!candidate.entity_id.startsWith('switch.adaptive_lighting')) continue;
    const attrs = candidate.attributes;
    const config =
      attrs.configuration &&
      typeof attrs.configuration === 'object' &&
      !Array.isArray(attrs.configuration)
        ? (attrs.configuration as Record<string, unknown>)
        : undefined;
    const lightsList = Array.isArray(config?.lights)
      ? config.lights
      : Array.isArray(attrs.lights)
        ? attrs.lights
        : undefined;
    if (
      lightsList?.some((entry) => typeof entry === 'string' && entry === lightEntityId) ||
      candidate.entity_id === `switch.adaptive_lighting_${lightSuffix}`
    ) {
      return {
        entityId: candidate.entity_id,
        isOn: candidate.state === 'on',
      };
    }
  }
  return undefined;
}

export function resolveAdaptiveOwnership(
  lightEntityId: string,
  allEntities?: readonly AdaptiveLightingEntityLike[],
): {
  readonly managedBy: AdaptiveLightingOwner;
  readonly nativeEntityId?: string;
  readonly nativeIsOn?: boolean;
} {
  const nativeSwitch = findNativeAdaptiveLightingSwitch(lightEntityId, allEntities);
  if (nativeSwitch) {
    return {
      managedBy: 'native',
      nativeEntityId: nativeSwitch.entityId,
      nativeIsOn: nativeSwitch.isOn,
    };
  }
  return { managedBy: 'haus' };
}

export function shouldTriggerManualOverride(input: {
  readonly sourceTag?: string;
  readonly intent?: 'toggle' | 'brightness' | 'temperature' | 'color' | 'effect';
  readonly previousIsOn?: boolean;
  readonly nextIsOn?: boolean;
}): 'override' | 'clear' | 'keep' {
  if (input.sourceTag === HAUS_ADAPTIVE_COMMAND_TAG) return 'keep';
  if (input.previousIsOn === false && input.nextIsOn === true) return 'clear';
  if (input.intent === 'temperature' || input.intent === 'color' || input.intent === 'effect') {
    return 'override';
  }
  return 'keep';
}

export function sanitizeAdaptiveLightingConfig(value: unknown): AdaptiveLightingConfig | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const enabled = Boolean(raw.enabled);
  const managedBy: AdaptiveLightingOwner = raw.managedBy === 'native' ? 'native' : 'haus';
  const num = (v: unknown, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.max(min, Math.min(max, Math.round(v)))
      : undefined;
  const minKelvin = num(raw.minKelvin, 1500, 9000);
  const maxKelvin = num(raw.maxKelvin, minKelvin ?? 1500, 9000);
  const sunriseMinutes = num(raw.sunriseMinutes, 0, 1439);
  const sunsetMinutes = num(raw.sunsetMinutes, 0, 1439);
  const timeZone =
    typeof raw.timeZone === 'string' && raw.timeZone.trim()
      ? raw.timeZone.trim().slice(0, 64)
      : undefined;
  return {
    enabled,
    managedBy,
    ...(minKelvin !== undefined ? { minKelvin } : {}),
    ...(maxKelvin !== undefined ? { maxKelvin } : {}),
    ...(sunriseMinutes !== undefined ? { sunriseMinutes } : {}),
    ...(sunsetMinutes !== undefined ? { sunsetMinutes } : {}),
    ...(timeZone ? { timeZone } : {}),
    ...(raw.adaptBrightness === true ? { adaptBrightness: true } : {}),
    ...(num(raw.minBrightnessPct, 1, 100) !== undefined
      ? { minBrightnessPct: num(raw.minBrightnessPct, 1, 100) }
      : {}),
    ...(num(raw.maxBrightnessPct, 1, 100) !== undefined
      ? { maxBrightnessPct: num(raw.maxBrightnessPct, 1, 100) }
      : {}),
    ...(raw.manualOverride === true ? { manualOverride: true } : {}),
    ...(typeof raw.manualOverrideAt === 'number' && Number.isFinite(raw.manualOverrideAt)
      ? { manualOverrideAt: Math.round(raw.manualOverrideAt) }
      : {}),
    ...(typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? { updatedAt: Math.round(raw.updatedAt) }
      : {}),
  };
}

export function sanitizeAdaptiveLightingMap(value: unknown): AdaptiveLightingConfigMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: AdaptiveLightingConfigMap = {};
  for (const [key, rawConfig] of Object.entries(value)) {
    if (!key.trim() || ['__proto__', 'constructor', 'prototype'].includes(key)) continue;
    const config = sanitizeAdaptiveLightingConfig(rawConfig);
    if (config) out[key.slice(0, 160)] = config;
  }
  return out;
}
