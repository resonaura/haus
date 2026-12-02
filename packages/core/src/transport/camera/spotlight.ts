/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { hsvToRgb, rgbToHsv } from '../device-specialties.js';
import type { CameraControl, CameraControlIntent } from './control.js';

export interface CameraSpotlightState {
  readonly id: string;
  readonly available: boolean;
  readonly on: boolean;
  readonly brightness?: number;
  readonly hue?: number;
  readonly saturation?: number;
  readonly colorTemperature?: number;
  readonly capabilities: {
    readonly brightness: boolean;
    readonly color: boolean;
    readonly colorTemperature?: { readonly minKelvin: number; readonly maxKelvin: number };
  };
}
export interface CameraSpotlightCommand {
  readonly on?: boolean;
  readonly brightness?: number;
  readonly hue?: number;
  readonly saturation?: number;
  readonly colorTemperature?: number;
}

const record = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v));
const bounded = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function parseCameraSpotlight(value: unknown): CameraSpotlightState | undefined {
  if (
    !record(value) ||
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.available !== 'boolean' ||
    typeof value.on !== 'boolean'
  )
    return undefined;
  const caps = value.capabilities;
  if (!record(caps) || typeof caps.brightness !== 'boolean' || typeof caps.color !== 'boolean')
    return undefined;
  const range = caps.colorTemperature;
  if (
    range !== undefined &&
    (!record(range) ||
      !bounded(range.minKelvin, 1000, 20000) ||
      !bounded(range.maxKelvin, 1000, 20000) ||
      range.minKelvin >= range.maxKelvin)
  )
    return undefined;
  return {
    id: value.id,
    available: value.available,
    on: value.on,
    brightness: bounded(value.brightness, 0, 100) ? value.brightness : undefined,
    hue: bounded(value.hue, 0, 360) ? value.hue : undefined,
    saturation: bounded(value.saturation, 0, 100) ? value.saturation : undefined,
    colorTemperature: bounded(value.colorTemperature, 1000, 20000)
      ? value.colorTemperature
      : undefined,
    capabilities: {
      brightness: caps.brightness,
      color: caps.color,
      colorTemperature:
        record(range) && typeof range.minKelvin === 'number' && typeof range.maxKelvin === 'number'
          ? { minKelvin: range.minKelvin, maxKelvin: range.maxKelvin }
          : undefined,
    },
  };
}

export function cameraSpotlightControl(value: CameraSpotlightState): CameraControl {
  return {
    id: value.id,
    label: 'Spotlight',
    role: 'spotlight',
    valueText: value.on ? 'on' : 'off',
    kind: 'light',
    checked: value.on,
    disabled: !value.available,
    canToggle: value.available,
    brightness: value.capabilities.brightness
      ? (value.brightness ?? (value.on ? 100 : 0))
      : undefined,
    rgb: hsvToRgb(value.hue ?? 0, value.saturation ?? 0),
    hue: value.hue ?? 0,
    saturation: value.saturation ?? 0,
    canColor: value.capabilities.color,
    canTemperature: Boolean(value.capabilities.colorTemperature),
    kelvin: value.colorTemperature,
    minKelvin: value.capabilities.colorTemperature?.minKelvin ?? 2000,
    maxKelvin: value.capabilities.colorTemperature?.maxKelvin ?? 6500,
    effects: [],
  };
}

/** Native camera controls use their typed API, never fabricated provider service calls. */
export function cameraSpotlightCommand(
  spotlight: CameraSpotlightState,
  intent: CameraControlIntent,
  value?: unknown,
): CameraSpotlightCommand {
  if (!spotlight.available) throw new Error('The spotlight is unavailable.');
  if (intent === 'toggle') return { on: !spotlight.on };
  if (intent === 'brightness' && spotlight.capabilities.brightness && bounded(value, 0, 100))
    return { brightness: value };
  const range = spotlight.capabilities.colorTemperature;
  if (intent === 'temperature' && range && bounded(value, range.minKelvin, range.maxKelvin))
    return { colorTemperature: value };
  if (
    intent === 'color' &&
    spotlight.capabilities.color &&
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => bounded(v, 0, 255))
  ) {
    const [hue, saturation] = rgbToHsv(value[0], value[1], value[2]);
    return { hue, saturation };
  }
  throw new Error('This spotlight does not support that setting.');
}
