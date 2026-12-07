/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ChartHistogramData } from './types.js';
import {
  computeBoxPlotStats,
  computeHistogramBins as computeHistogramBinsRaw,
  computeLinearRegression,
  quantileSorted,
  type ComputedBoxPlotStats,
  type ComputedHistogramBin,
} from './stats.js';
import { computeTreemapLayout, type TreemapRect } from './treemap.js';

export {
  computeBoxPlotStats,
  computeLinearRegression,
  computeTreemapLayout,
  quantileSorted,
  type ComputedBoxPlotStats,
  type ComputedHistogramBin,
  type TreemapRect,
};

export interface NiceScale {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly ticks: readonly number[];
}

function niceNumber(range: number, round: boolean): number {
  const exponent = Math.floor(Math.log10(Math.max(range, 1e-12)));
  const fraction = range / Math.pow(10, exponent);
  let niceFraction: number;
  if (round) {
    if (fraction < 1.5) niceFraction = 1;
    else if (fraction < 3) niceFraction = 2;
    else if (fraction < 7) niceFraction = 5;
    else niceFraction = 10;
  } else {
    if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
  }
  return niceFraction * Math.pow(10, exponent);
}

/** Generates human-friendly clean tick intervals (1, 2, 5 × 10^n) for numeric axes. */
export function computeNiceScale(
  rawMin: number,
  rawMax: number,
  targetTicks = 5,
  options?: {
    readonly forceZero?: boolean;
    readonly fixedMin?: number;
    readonly fixedMax?: number;
    readonly padRatio?: number;
  },
): NiceScale {
  let lo = options?.fixedMin ?? rawMin;
  let hi = options?.fixedMax ?? rawMax;
  if (!Number.isFinite(lo)) lo = 0;
  if (!Number.isFinite(hi)) hi = 1;
  if (options?.forceZero) {
    if (options.fixedMin === undefined && lo > 0) lo = 0;
    if (options.fixedMax === undefined && hi < 0) hi = 0;
  }
  if (Math.abs(hi - lo) < 1e-9) {
    const pad = Math.abs(hi) > 1e-6 ? Math.abs(hi) * 0.15 : 1;
    if (options?.fixedMin === undefined) lo -= pad;
    if (options?.fixedMax === undefined) hi += pad;
  } else if (options?.padRatio && options.padRatio > 0) {
    const span = hi - lo;
    if (options.fixedMin === undefined && !(options.forceZero && lo === 0)) {
      lo -= span * options.padRatio;
    }
    if (options.fixedMax === undefined && !(options.forceZero && hi === 0)) {
      hi += span * options.padRatio;
    }
  }

  const count = Math.max(2, Math.min(12, targetTicks));
  const niceRange = niceNumber(hi - lo, false);
  const step = Math.max(1e-9, niceNumber(niceRange / (count - 1), true));
  const min = options?.fixedMin !== undefined ? options.fixedMin : Math.floor(lo / step) * step;
  const max = options?.fixedMax !== undefined ? options.fixedMax : Math.ceil(hi / step) * step;

  const ticks: number[] = [];
  const start = Math.ceil(min / step - 1e-9) * step;
  for (let v = start; v <= max + step * 1e-6 && ticks.length < 24; v += step) {
    const cleaned = Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10));
    ticks.push(cleaned);
  }
  if (ticks.length < 2) {
    return {
      min,
      max: max > min ? max : min + 1,
      step: Math.max(1e-6, max - min),
      ticks: [min, max],
    };
  }
  return { min, max, step, ticks };
}

const numberFormatters = new Map<number, Intl.NumberFormat>();
function formatLocalizedNumber(value: number, maxDecimals: number): string {
  const key = Math.max(0, Math.min(8, Math.round(maxDecimals)));
  let fmt = numberFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: key });
    numberFormatters.set(key, fmt);
  }
  return fmt.format(value);
}

const axisTimeFmtSec = new Intl.DateTimeFormat([], {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const axisTimeFmtMin = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
const axisTimeFmtWeek = new Intl.DateTimeFormat([], { weekday: 'short', day: 'numeric' });
const axisTimeFmtMonth = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
const axisTimeFmtYear = new Intl.DateTimeFormat([], { month: 'short', year: '2-digit' });

const tooltipTimeFmtSec = new Intl.DateTimeFormat([], {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const tooltipTimeFmtMin = new Intl.DateTimeFormat([], {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const tooltipTimeFmtYear = new Intl.DateTimeFormat([], {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

/** Formats axis and tooltip numbers cleanly with compact notation for large magnitudes. */
export function formatChartNumber(
  value: number,
  options?: { readonly precision?: number; readonly unit?: string; readonly compact?: boolean },
): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  let text: string;
  if (options?.compact && abs >= 1_000_000) {
    text = `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  } else if (options?.compact && abs >= 10_000) {
    text = `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  } else {
    const decimals =
      options?.precision !== undefined
        ? options.precision
        : Number.isInteger(value)
          ? 0
          : abs >= 100
            ? 0
            : abs >= 10
              ? 1
              : abs >= 1
                ? 2
                : 3;
    text = formatLocalizedNumber(value, decimals);
  }
  const unit = options?.unit?.trim();
  if (!unit) return text;
  return unit === '%' || unit === '°' || unit.startsWith('°')
    ? `${text}${unit}`
    : `${text} ${unit}`;
}

/** Normalizes Unix timestamps given in seconds (< 1e11) or milliseconds to epoch ms. */
export function normalizeTimestampMs(ts: number): number {
  return Math.abs(ts) < 1e11 ? ts * 1000 : ts;
}

/** Adaptive Apple-style timestamp formatter calibrated to the total visible time span. */
export function formatAxisTime(ms: number, spanMs: number): string {
  if (spanMs <= 2 * 60_000) return axisTimeFmtSec.format(ms);
  if (spanMs <= 36 * 3_600_000) return axisTimeFmtMin.format(ms);
  if (spanMs <= 10 * 86_400_000) return axisTimeFmtWeek.format(ms);
  if (spanMs <= 200 * 86_400_000) return axisTimeFmtMonth.format(ms);
  return axisTimeFmtYear.format(ms);
}

/** Detailed timestamp for hover tooltips. */
export function formatTooltipTime(ms: number, spanMs: number): string {
  if (spanMs <= 10 * 60_000) return tooltipTimeFmtSec.format(ms);
  if (spanMs <= 90 * 86_400_000) return tooltipTimeFmtMin.format(ms);
  return tooltipTimeFmtYear.format(ms);
}

/** Formats human-readable durations for HA State Timeline hover overlays (e.g., `2h 14m`, `38s`). */
export function formatDurationMs(durationMs: number): string {
  const totalSec = Math.max(0, Math.round(durationMs / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const days = Math.floor(totalSec / 86_400);
  const hours = Math.floor((totalSec % 86_400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const secs = totalSec % 60;
  return secs > 0 && mins < 10 ? `${mins}m ${secs}s` : `${mins}m`;
}

/** Generates evenly spaced clean time ticks for a range `[minMs, maxMs]`. */
export function computeTimeTicks(minMs: number, maxMs: number, maxTicks = 5): readonly number[] {
  const span = Math.max(1, maxMs - minMs);
  const count = Math.max(2, Math.min(8, maxTicks));
  const ticks: number[] = [];
  for (let i = 0; i < count; i++) {
    ticks.push(minMs + (span * i) / (count - 1));
  }
  return ticks;
}

/** Computes clean histogram bins from raw values (Freedman-Diaconis / Sturges) in O(N) without full sorting. */
export function computeHistogramBins(data: ChartHistogramData): readonly ComputedHistogramBin[] {
  return computeHistogramBinsRaw(data, (value, precision) =>
    formatChartNumber(value, precision !== undefined ? { precision } : undefined),
  );
}
