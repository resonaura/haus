/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type {
  ChartColorInput,
  ChartCurveType,
  ChartDecimationMode,
  ChartThresholdStop,
} from '../core/types.js';

export type HaChartPresentation =
  'area' | 'line' | 'bar' | 'timeline' | 'climate' | 'humidifier' | 'water-heater' | 'radial';

export interface HaEntityChartDescriptor {
  readonly entityId: string;
  readonly domain?: string;
  readonly name?: string;
  readonly deviceClass?: string;
  readonly stateClass?: string;
  readonly unit?: string;
  readonly precision?: number;
  readonly hasMean?: boolean;
  readonly hasSum?: boolean;
}

export interface HaChartProfile {
  readonly domain: string;
  readonly presentation: HaChartPresentation;
  readonly curve: ChartCurveType;
  readonly smoothing: number;
  readonly decimation: ChartDecimationMode;
  readonly accentColor?: ChartColorInput;
  readonly yMin?: number;
  readonly yMax?: number;
  readonly precision: number;
  readonly needsAttributes: boolean;
  readonly thresholds?: readonly ChartThresholdStop[];
}

/** Domains where Home Assistant preserves state attributes to chart target setpoints & active modes. */
export const HA_ATTRIBUTE_HISTORY_DOMAINS: ReadonlySet<string> = new Set([
  'climate',
  'water_heater',
  'humidifier',
  'light',
  'cover',
]);

const DISCRETE_DOMAINS = new Set([
  'binary_sensor',
  'switch',
  'input_boolean',
  'lock',
  'alarm_control_panel',
  'media_player',
  'person',
  'device_tracker',
  'sun',
  'weather',
  'vacuum',
  'lawn_mower',
  'select',
  'input_select',
  'valve',
  'siren',
  'update',
  'calendar',
]);

const COUNTER_DEVICE_CLASSES = new Set([
  'energy',
  'energy_storage',
  'gas',
  'water',
  'monetary',
  'precipitation',
  'volume',
]);

const BINARY_STATE_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  battery: ['Low', 'Normal'],
  battery_charging: ['Charging', 'Not charging'],
  carbon_monoxide: ['Detected', 'Clear'],
  cold: ['Cold', 'Normal'],
  connectivity: ['Connected', 'Disconnected'],
  door: ['Open', 'Closed'],
  garage_door: ['Open', 'Closed'],
  gas: ['Detected', 'Clear'],
  heat: ['Hot', 'Normal'],
  light: ['Light detected', 'No light'],
  lock: ['Unlocked', 'Locked'],
  moisture: ['Wet', 'Dry'],
  motion: ['Detected', 'Clear'],
  moving: ['Moving', 'Stopped'],
  occupancy: ['Detected', 'Clear'],
  opening: ['Open', 'Closed'],
  plug: ['Plugged in', 'Unplugged'],
  power: ['Detected', 'No power'],
  presence: ['Home', 'Away'],
  problem: ['Problem', 'OK'],
  running: ['Running', 'Idle'],
  safety: ['Unsafe', 'Safe'],
  smoke: ['Detected', 'Clear'],
  sound: ['Detected', 'Clear'],
  tamper: ['Tampering', 'Clear'],
  update: ['Update available', 'Up to date'],
  vibration: ['Detected', 'Clear'],
  window: ['Open', 'Closed'],
};

export function entityDomain(descriptor: HaEntityChartDescriptor): string {
  if (descriptor.domain) return descriptor.domain.toLowerCase();
  const dot = descriptor.entityId.indexOf('.');
  return dot > 0 ? descriptor.entityId.slice(0, dot).toLowerCase() : 'sensor';
}

/** Formats discrete Home Assistant state strings into human-friendly labels per domain/device_class. */
export function formatHaStateLabel(rawState: string, domain: string, deviceClass?: string): string {
  const s = rawState.trim().toLowerCase();
  if (!s || s === 'unknown') return 'Unknown';
  if (s === 'unavailable') return 'Unavailable';
  if (domain === 'binary_sensor' && (s === 'on' || s === 'off')) {
    const pair = deviceClass ? BINARY_STATE_LABELS[deviceClass] : undefined;
    if (pair) return s === 'on' ? pair[0] : pair[1];
    return s === 'on' ? 'Detected' : 'Clear';
  }
  if (domain === 'sun') {
    if (s === 'above_horizon') return 'Daylight';
    if (s === 'below_horizon') return 'Night';
  }
  if (domain === 'person' || domain === 'device_tracker') {
    if (s === 'home') return 'Home';
    if (s === 'not_home') return 'Away';
  }
  const spaced = rawState.replaceAll('_', ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Resolves the canonical Home Assistant visualization profile for any device/entity type
 * (mirroring HA's `computeHistory`, `state-history-chart-*`, and Energy/Statistics conventions).
 */
export function resolveHaEntityChartProfile(
  descriptor: HaEntityChartDescriptor,
  hasNumericSamples = true,
): HaChartProfile {
  const domain = entityDomain(descriptor);
  const dc = descriptor.deviceClass?.toLowerCase();
  const sc = descriptor.stateClass?.toLowerCase();
  const unit = descriptor.unit?.trim() ?? '';

  if (domain === 'climate') {
    return {
      domain,
      presentation: 'climate',
      curve: 'smooth',
      smoothing: 0.42,
      decimation: 'smart',
      accentColor: 'hueOrange',
      precision: descriptor.precision ?? 1,
      needsAttributes: true,
    };
  }

  if (domain === 'water_heater') {
    return {
      domain,
      presentation: 'water-heater',
      curve: 'smooth',
      smoothing: 0.42,
      decimation: 'smart',
      accentColor: 'hueRed',
      precision: descriptor.precision ?? 1,
      needsAttributes: true,
    };
  }

  if (domain === 'humidifier') {
    return {
      domain,
      presentation: 'humidifier',
      curve: 'smooth',
      smoothing: 0.42,
      decimation: 'smart',
      accentColor: 'hueCyan',
      yMin: 0,
      yMax: 100,
      precision: descriptor.precision ?? 0,
      needsAttributes: true,
    };
  }

  if (domain === 'light' || domain === 'cover' || domain === 'fan') {
    return {
      domain,
      presentation: hasNumericSamples && unit === '%' ? 'area' : 'timeline',
      curve: 'step-after',
      smoothing: 0.25,
      decimation: 'smart',
      accentColor: domain === 'light' ? 'hueYellow' : undefined,
      yMin: unit === '%' ? 0 : undefined,
      yMax: unit === '%' ? 100 : undefined,
      precision: descriptor.precision ?? 0,
      needsAttributes: HA_ATTRIBUTE_HISTORY_DOMAINS.has(domain),
    };
  }

  if (DISCRETE_DOMAINS.has(domain) || dc === 'enum' || dc === 'timestamp' || dc === 'date') {
    return {
      domain,
      presentation: 'timeline',
      curve: 'step-after',
      smoothing: 0,
      decimation: 'none',
      precision: 0,
      needsAttributes: false,
    };
  }

  // Counters & Energy/Water/Gas totals -> HA Energy-style Bar Chart
  const isCounter =
    sc === 'total' ||
    sc === 'total_increasing' ||
    (descriptor.hasSum === true && !descriptor.hasMean) ||
    (dc !== undefined && COUNTER_DEVICE_CLASSES.has(dc));
  if (isCounter && hasNumericSamples) {
    const counterColor: ChartColorInput =
      dc === 'water'
        ? 'hueCyan'
        : dc === 'gas'
          ? 'hueAmber'
          : dc === 'monetary'
            ? 'success'
            : 'chart1';
    return {
      domain,
      presentation: 'bar',
      curve: 'linear',
      smoothing: 0,
      decimation: 'none',
      accentColor: counterColor,
      yMin: 0,
      precision: descriptor.precision ?? 2,
      needsAttributes: false,
    };
  }

  if (!hasNumericSamples && !unit) {
    return {
      domain,
      presentation: 'timeline',
      curve: 'step-after',
      smoothing: 0,
      decimation: 'none',
      precision: 0,
      needsAttributes: false,
    };
  }

  // Continuous numeric sensors calibrated by Home Assistant `device_class`
  switch (dc) {
    case 'temperature':
    case 'apparent_temperature':
      return {
        domain,
        presentation: 'area',
        curve: 'smooth',
        smoothing: 0.48,
        decimation: 'smart',
        accentColor: 'hueOrange',
        precision: descriptor.precision ?? 1,
        needsAttributes: false,
      };
    case 'humidity':
    case 'moisture':
    case 'precipitation_intensity':
      return {
        domain,
        presentation: 'area',
        curve: 'smooth',
        smoothing: 0.48,
        decimation: 'smart',
        accentColor: 'hueCyan',
        yMin: unit === '%' ? 0 : undefined,
        yMax: unit === '%' ? 100 : undefined,
        precision: descriptor.precision ?? 0,
        needsAttributes: false,
      };
    case 'battery':
      return {
        domain,
        presentation: 'area',
        curve: 'smooth',
        smoothing: 0.35,
        decimation: 'smart',
        accentColor: 'success',
        yMin: 0,
        yMax: 100,
        precision: descriptor.precision ?? 0,
        needsAttributes: false,
        thresholds: [
          { value: 0, color: 'critical', label: 'Low' },
          { value: 20, color: 'warning', label: 'Medium' },
          { value: 50, color: 'success', label: 'Healthy' },
        ],
      };
    case 'power':
    case 'apparent_power':
    case 'reactive_power':
    case 'current':
    case 'voltage':
      return {
        domain,
        presentation: 'area',
        curve: 'smooth',
        smoothing: 0.28,
        decimation: 'smart',
        accentColor: 'chart1',
        yMin: dc === 'voltage' ? undefined : 0,
        precision: descriptor.precision ?? 1,
        needsAttributes: false,
      };
    case 'illuminance':
    case 'irradiance':
    case 'uv_index':
      return {
        domain,
        presentation: 'area',
        curve: 'smooth',
        smoothing: 0.45,
        decimation: 'smart',
        accentColor: 'hueYellow',
        yMin: 0,
        precision: descriptor.precision ?? 0,
        needsAttributes: false,
      };
    case 'aqi':
    case 'pm25':
    case 'pm10':
    case 'carbon_dioxide':
    case 'volatile_organic_compounds':
    case 'nitrogen_dioxide':
      return {
        domain,
        presentation: 'area',
        curve: 'smooth',
        smoothing: 0.42,
        decimation: 'smart',
        accentColor: 'hueTeal',
        yMin: 0,
        precision: descriptor.precision ?? 0,
        needsAttributes: false,
      };
    case 'pressure':
    case 'atmospheric_pressure':
      return {
        domain,
        presentation: 'line',
        curve: 'smooth',
        smoothing: 0.5,
        decimation: 'smart',
        accentColor: 'hueViolet',
        precision: descriptor.precision ?? 1,
        needsAttributes: false,
      };
    case 'signal_strength':
      return {
        domain,
        presentation: 'line',
        curve: 'step-after',
        smoothing: 0,
        decimation: 'smart',
        accentColor: 'info',
        precision: descriptor.precision ?? 0,
        needsAttributes: false,
      };
    default:
      return {
        domain,
        presentation: 'area',
        curve: 'smooth',
        smoothing: 0.42,
        decimation: 'smart',
        yMin: unit === '%' ? 0 : undefined,
        yMax: unit === '%' ? 100 : undefined,
        precision: descriptor.precision ?? 1,
        needsAttributes: false,
      };
  }
}
