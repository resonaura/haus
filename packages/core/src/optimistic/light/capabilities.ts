/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { miredsToKelvin } from '../../device/capability.js';
import {
  lightActiveEffect,
  lightEffects,
  lightProfile,
  lightTemperature,
} from '../light-profile.js';
import {
  resolveAdaptiveOwnership,
  type AdaptiveLightingConfig,
  type AdaptiveLightingEntityLike,
  type AdaptiveLightingOwner,
} from './adaptive-lighting.js';
import {
  clampBrightnessPct,
  hsvToRgbTriplet,
  kelvinToPreviewRgb,
  kelvinToWarmthLabel,
  quantizeKelvin,
  rgbToHex,
  rgbTripletToHs,
  xyToRgbTriplet,
  type KelvinBounds,
  type RgbTriplet,
} from './color.js';

export type LightAppearanceMode = 'white' | 'color';

export type LightAdaptiveState = {
  readonly supported: boolean;
  readonly enabled: boolean;
  readonly managedBy: AdaptiveLightingOwner | null;
  readonly manualOverride: boolean;
  readonly nativeEntityId?: string;
};

export type LightCapabilities = {
  readonly entityId: string;
  readonly isOn: boolean;
  readonly availability: 'available' | 'unavailable' | 'unknown';
  readonly readOnly: boolean;
  readonly commandReady: boolean;
  readonly canToggle: boolean;
  readonly canDim: boolean;
  readonly canColorTemp: boolean;
  readonly canColor: boolean;
  readonly canEffect: boolean;
  readonly canAdaptiveLighting: boolean;
  readonly supportsWhiteAndColor: boolean;
  readonly supportedModes: readonly string[];
  readonly colorMode?: string;
  readonly activeMode: LightAppearanceMode | null;
  readonly brightnessPct: number;
  readonly kelvin: number | null;
  readonly minKelvin: number;
  readonly maxKelvin: number;
  readonly kelvinStep?: number;
  readonly discreteKelvinValues?: readonly number[];
  readonly kelvinBounds: KelvinBounds;
  readonly hue: number;
  readonly saturation: number;
  readonly rgb: RgbTriplet;
  readonly hex: string;
  readonly effects: readonly string[];
  readonly activeEffect?: string;
  readonly appearanceRgb: RgbTriplet;
  readonly appearanceLabel: string;
  readonly adaptive: LightAdaptiveState;
};

export interface ResolveLightCapabilitiesOptions {
  readonly services?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly allEntities?: readonly AdaptiveLightingEntityLike[];
  readonly declaredCapabilities?: readonly string[];
  readonly adaptiveConfig?: AdaptiveLightingConfig;
  readonly fallbackBrightnessPct?: number;
  readonly fallbackKelvin?: number;
  readonly fallbackRgb?: RgbTriplet;
  readonly readOnly?: boolean;
}

const COLOR_MODE_SET = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);
const DEFAULT_MIN_KELVIN = 2000;
const DEFAULT_MAX_KELVIN = 6500;
const DEFAULT_AMBER_RGB: RgbTriplet = [245, 206, 138];

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function resolveKelvinBounds(attrs: Record<string, unknown>): KelvinBounds {
  const discreteRaw = Array.isArray(attrs.color_temp_values)
    ? attrs.color_temp_values
    : Array.isArray(attrs.kelvin_steps)
      ? attrs.kelvin_steps
      : undefined;
  const discreteValues = discreteRaw
    ?.map(Number)
    .filter((val) => Number.isFinite(val) && val >= 1000 && val <= 10000)
    .map((val) => Math.round(val))
    .sort((a, b) => a - b);

  const minFromAttr =
    finiteNumber(attrs.min_color_temp_kelvin) ??
    (finiteNumber(attrs.max_mireds)
      ? miredsToKelvin(finiteNumber(attrs.max_mireds)!)
      : undefined) ??
    discreteValues?.[0] ??
    DEFAULT_MIN_KELVIN;
  const maxFromAttr =
    finiteNumber(attrs.max_color_temp_kelvin) ??
    (finiteNumber(attrs.min_mireds)
      ? miredsToKelvin(finiteNumber(attrs.min_mireds)!)
      : undefined) ??
    discreteValues?.[discreteValues.length - 1] ??
    DEFAULT_MAX_KELVIN;

  const minKelvin = Math.max(1000, Math.round(Math.min(minFromAttr, maxFromAttr)));
  const maxKelvin = Math.max(minKelvin, Math.round(Math.max(minFromAttr, maxFromAttr)));
  const step = finiteNumber(attrs.color_temp_step);
  return {
    minKelvin,
    maxKelvin,
    ...(step && step > 1 ? { step: Math.round(step) } : {}),
    ...(discreteValues && discreteValues.length > 0 ? { discreteValues } : {}),
  };
}

function extractColorFromAttributes(attrs: Record<string, unknown>): RgbTriplet | undefined {
  if (Array.isArray(attrs.rgb_color) && attrs.rgb_color.length >= 3) {
    const channels = attrs.rgb_color.slice(0, 3).map(Number);
    if (channels.every(Number.isFinite)) {
      return [
        Math.max(0, Math.min(255, Math.round(channels[0]!))),
        Math.max(0, Math.min(255, Math.round(channels[1]!))),
        Math.max(0, Math.min(255, Math.round(channels[2]!))),
      ];
    }
  }
  if (Array.isArray(attrs.hs_color) && attrs.hs_color.length >= 2) {
    const h = Number(attrs.hs_color[0]);
    const s = Number(attrs.hs_color[1]);
    if (Number.isFinite(h) && Number.isFinite(s)) return hsvToRgbTriplet(h, s);
  }
  if (Array.isArray(attrs.xy_color) && attrs.xy_color.length >= 2) {
    const x = Number(attrs.xy_color[0]);
    const y = Number(attrs.xy_color[1]);
    return xyToRgbTriplet(x, y) ?? undefined;
  }
  for (const key of ['rgbw_color', 'rgbww_color'] as const) {
    const raw = attrs[key];
    if (Array.isArray(raw) && raw.length >= 4) {
      const nums = raw.map(Number);
      if (nums.every(Number.isFinite)) {
        const white = Math.max(...nums.slice(3));
        return [
          Math.max(0, Math.min(255, Math.round(nums[0]! + white))),
          Math.max(0, Math.min(255, Math.round(nums[1]! + white))),
          Math.max(0, Math.min(255, Math.round(nums[2]! + white))),
        ];
      }
    }
  }
  return undefined;
}

export function resolveLightCapabilities(
  entity: {
    readonly entity_id: string;
    readonly state: string;
    readonly attributes: Record<string, unknown>;
  },
  options: ResolveLightCapabilitiesOptions = {},
): LightCapabilities {
  const attrs = entity.attributes;
  const profile = lightProfile(entity);
  const declared = options.declaredCapabilities ? new Set(options.declaredCapabilities) : undefined;
  const lightServices = options.services?.light;
  const hasTurnOn = lightServices ? Boolean(lightServices.turn_on) : true;
  const hasTurnOff = lightServices ? Boolean(lightServices.turn_off) : true;

  const availability: LightCapabilities['availability'] =
    entity.state === 'unavailable'
      ? 'unavailable'
      : entity.state === 'unknown'
        ? 'unknown'
        : 'available';
  const readOnly = Boolean(options.readOnly || attrs.read_only === true);
  const isOn = entity.state === 'on';

  const supportsDimAttr = attrs.supports_brightness !== false;
  const canToggle = declared
    ? declared.has('toggle') || (hasTurnOn && hasTurnOff)
    : hasTurnOn && hasTurnOff;
  const canDim =
    hasTurnOn && supportsDimAttr && (declared ? declared.has('brightness') : profile.brightness);
  const canColorTemp = hasTurnOn && (declared ? declared.has('temperature') : profile.temperature);
  const canColor = hasTurnOn && (declared ? declared.has('color') : profile.color);
  const effects = lightEffects(entity);
  const canEffect =
    hasTurnOn && effects.length > 0 && (declared ? declared.has('effect') : profile.effect);
  const supportsWhiteAndColor = canColorTemp && canColor;

  const supportedModes = Array.isArray(attrs.supported_color_modes)
    ? attrs.supported_color_modes.filter((mode): mode is string => typeof mode === 'string')
    : [];
  const colorMode = typeof attrs.color_mode === 'string' ? attrs.color_mode : undefined;
  const activeMode: LightAppearanceMode | null =
    canColor && canColorTemp
      ? colorMode && COLOR_MODE_SET.has(colorMode)
        ? 'color'
        : 'white'
      : canColorTemp
        ? 'white'
        : canColor
          ? 'color'
          : null;

  const rawBrightness = finiteNumber(attrs.brightness);
  const brightnessPct = !isOn
    ? clampBrightnessPct(
        options.fallbackBrightnessPct ?? (rawBrightness ? rawBrightness / 2.55 : 0),
      )
    : rawBrightness !== undefined
      ? clampBrightnessPct(rawBrightness / 2.55)
      : canDim
        ? clampBrightnessPct(options.fallbackBrightnessPct ?? 100)
        : 100;

  const kelvinBounds = resolveKelvinBounds(attrs);
  const reportedKelvin = lightTemperature(entity);
  const kelvin = canColorTemp
    ? quantizeKelvin(reportedKelvin ?? options.fallbackKelvin ?? 3000, kelvinBounds)
    : null;

  const attrRgb = extractColorFromAttributes(attrs);
  const rgb: RgbTriplet = attrRgb ?? options.fallbackRgb ?? [165, 138, 250];
  const hsFromAttr =
    Array.isArray(attrs.hs_color) &&
    attrs.hs_color.length >= 2 &&
    Number.isFinite(Number(attrs.hs_color[0])) &&
    Number.isFinite(Number(attrs.hs_color[1]))
      ? {
          hue: ((Math.round(Number(attrs.hs_color[0])) % 360) + 360) % 360,
          saturation: Math.max(0, Math.min(100, Math.round(Number(attrs.hs_color[1])))),
        }
      : rgbTripletToHs(rgb);
  const hex = rgbToHex(rgb);

  const activeEffect = lightActiveEffect(entity);
  const appearanceRgb: RgbTriplet = !isOn
    ? [120, 120, 128]
    : activeMode === 'color'
      ? rgb
      : activeMode === 'white' && kelvin !== null
        ? kelvinToPreviewRgb(kelvin)
        : DEFAULT_AMBER_RGB;

  const ownership = resolveAdaptiveOwnership(entity.entity_id, options.allEntities);
  const canAdaptiveLighting = canColorTemp && availability === 'available' && !readOnly;
  const adaptiveEnabled =
    ownership.managedBy === 'native'
      ? Boolean(ownership.nativeIsOn)
      : Boolean(options.adaptiveConfig?.enabled);
  const manualOverride =
    ownership.managedBy === 'haus' && Boolean(options.adaptiveConfig?.manualOverride);

  const appearanceLabel =
    availability === 'unavailable'
      ? 'Unavailable'
      : availability === 'unknown'
        ? 'Unknown state'
        : !isOn
          ? 'Off'
          : activeEffect
            ? activeEffect
            : activeMode === 'white' && kelvin !== null
              ? `${kelvinToWarmthLabel(kelvin)} · ${kelvin} K`
              : activeMode === 'color'
                ? `Color · ${hex}`
                : canDim
                  ? `${brightnessPct}%`
                  : 'On';

  return {
    entityId: entity.entity_id,
    isOn,
    availability,
    readOnly,
    commandReady: availability === 'available' && !readOnly,
    canToggle,
    canDim,
    canColorTemp,
    canColor,
    canEffect,
    canAdaptiveLighting,
    supportsWhiteAndColor,
    supportedModes,
    ...(colorMode ? { colorMode } : {}),
    activeMode,
    brightnessPct,
    kelvin,
    minKelvin: kelvinBounds.minKelvin,
    maxKelvin: kelvinBounds.maxKelvin,
    ...(kelvinBounds.step !== undefined ? { kelvinStep: kelvinBounds.step } : {}),
    ...(kelvinBounds.discreteValues ? { discreteKelvinValues: kelvinBounds.discreteValues } : {}),
    kelvinBounds,
    hue: hsFromAttr.hue,
    saturation: hsFromAttr.saturation,
    rgb,
    hex,
    effects,
    ...(activeEffect ? { activeEffect } : {}),
    appearanceRgb,
    appearanceLabel,
    adaptive: {
      supported: canAdaptiveLighting,
      enabled: canAdaptiveLighting && adaptiveEnabled,
      managedBy: canAdaptiveLighting ? ownership.managedBy : null,
      manualOverride,
      ...(ownership.nativeEntityId ? { nativeEntityId: ownership.nativeEntityId } : {}),
    },
  };
}
