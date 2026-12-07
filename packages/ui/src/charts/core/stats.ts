/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type {
  ChartBoxPlotItem,
  ChartHistogramData,
  ChartScatterPoint,
  ChartSeriesPoint,
} from './types.js';

export interface SeriesBoundsSummary {
  readonly minX: number;
  readonly maxX: number;
  readonly hasValidY: boolean;
  readonly lastValidY: number | null;
}

const seriesSummaryCache = new WeakMap<readonly ChartSeriesPoint[], SeriesBoundsSummary>();

/** Cached O(N) scan of cartesian series X bounds and latest finite Y so 120 FPS hover never rescans 500k points. */
export function summarizeSeriesData(data: readonly ChartSeriesPoint[]): SeriesBoundsSummary {
  const cached = seriesSummaryCache.get(data);
  if (cached) return cached;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let hasValidY = false;
  let lastValidY: number | null = null;
  for (let i = 0; i < data.length; i++) {
    const p = data[i]!;
    if (Number.isFinite(p.x)) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
    }
    if (p.y !== null && Number.isFinite(p.y)) {
      hasValidY = true;
      lastValidY = p.y;
    }
  }
  const summary: SeriesBoundsSummary = { minX, maxX, hasValidY, lastValidY };
  if (data.length > 64) seriesSummaryCache.set(data, summary);
  return summary;
}

export interface ComputedHistogramBin {
  readonly start: number;
  readonly end: number;
  readonly count: number;
  readonly label: string;
}

/** Collects a deterministic strided sorted sample of finite values for O(1) quantile estimation on huge arrays. */
function sampleSortedFinite(raw: readonly number[], maxSamples: number): number[] {
  const n = raw.length;
  if (n <= maxSamples) {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const v = raw[i]!;
      if (Number.isFinite(v)) out.push(v);
    }
    out.sort((a, b) => a - b);
    return out;
  }
  const stride = n / maxSamples;
  const out: number[] = [];
  for (let i = 0; i < maxSamples; i++) {
    const v = raw[Math.floor(i * stride)]!;
    if (Number.isFinite(v)) out.push(v);
  }
  out.sort((a, b) => a - b);
  return out;
}

export function quantileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * p;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1];
  return next !== undefined ? sorted[base]! + rest * (next - sorted[base]!) : sorted[base]!;
}

/** Computes clean histogram bins from raw values (Freedman-Diaconis / Sturges) in O(N) without full sorting. */
export function computeHistogramBins(
  data: ChartHistogramData,
  formatNum: (value: number, precision?: number) => string,
): readonly ComputedHistogramBin[] {
  if (data.bins && data.bins.length > 0) {
    return data.bins.map((b) => ({
      start: b.start,
      end: b.end,
      count: b.count,
      label: b.label ?? `${formatNum(b.start)}–${formatNum(b.end)}`,
    }));
  }
  const raw = data.values ?? [];
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i]!;
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    count++;
  }
  if (count === 0) return [];
  const span = max - min;
  if (span <= 1e-9) {
    return [{ start: min - 0.5, end: max + 0.5, count, label: formatNum(min) }];
  }

  let binsCount = data.binCount;
  if (binsCount === undefined) {
    const sampled = sampleSortedFinite(raw, 2_048);
    const q1 = quantileSorted(sampled, 0.25);
    const q3 = quantileSorted(sampled, 0.75);
    const iqr = q3 - q1;
    const fdWidth = iqr > 1e-9 ? (2 * iqr) / Math.cbrt(count) : 0;
    const sturges = Math.ceil(Math.log2(count) + 1);
    const estimated = fdWidth > 0 ? Math.ceil(span / fdWidth) : sturges;
    binsCount = Math.max(4, Math.min(24, estimated));
  }
  binsCount = Math.max(2, Math.min(40, Math.round(binsCount)));

  const width = span / binsCount;
  const counts = new Int32Array(binsCount);
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i]!;
    if (!Number.isFinite(v)) continue;
    const idx = Math.min(binsCount - 1, Math.max(0, Math.floor((v - min) / width)));
    counts[idx] = (counts[idx] ?? 0) + 1;
  }
  return Array.from(counts, (binCount, i) => {
    const start = min + i * width;
    const end = min + (i + 1) * width;
    return {
      start,
      end,
      count: binCount,
      label: `${formatNum(start, 1)}–${formatNum(end, 1)}`,
    };
  });
}

export interface ComputedBoxPlotStats {
  readonly min: number;
  readonly q1: number;
  readonly median: number;
  readonly q3: number;
  readonly max: number;
  readonly mean: number;
  readonly outliers: readonly number[];
}

/** Computes Tukey 1.5×IQR boxplot summary in O(N) with strided quantile sampling on huge datasets. */
export function computeBoxPlotStats(item: ChartBoxPlotItem): ComputedBoxPlotStats | null {
  if (item.values && item.values.length > 0) {
    const raw = item.values;
    const sorted = sampleSortedFinite(raw, 4_096);
    if (sorted.length === 0) return null;
    const q1 = quantileSorted(sorted, 0.25);
    const median = quantileSorted(sorted, 0.5);
    const q3 = quantileSorted(sorted, 0.75);
    const iqr = q3 - q1;
    const lowerFence = q1 - 1.5 * iqr;
    const upperFence = q3 + 1.5 * iqr;

    let minInlier = Number.POSITIVE_INFINITY;
    let maxInlier = Number.NEGATIVE_INFINITY;
    let sum = 0;
    let count = 0;
    const lowOutliers: number[] = [];
    const highOutliers: number[] = [];

    for (let i = 0; i < raw.length; i++) {
      const v = raw[i]!;
      if (!Number.isFinite(v)) continue;
      sum += v;
      count++;
      if (v >= lowerFence && v <= upperFence) {
        if (v < minInlier) minInlier = v;
        if (v > maxInlier) maxInlier = v;
      } else if (v < lowerFence) {
        lowOutliers.push(v);
      } else {
        highOutliers.push(v);
      }
    }
    if (count === 0) return null;

    const capSide = (arr: number[], descending: boolean): number[] => {
      if (arr.length <= 12) return arr;
      arr.sort((a, b) => (descending ? b - a : a - b));
      return arr.slice(0, 12);
    };
    const outliers = [...capSide(lowOutliers, false), ...capSide(highOutliers, true)];
    const min = Number.isFinite(minInlier) ? minInlier : sorted[0]!;
    const max = Number.isFinite(maxInlier) ? maxInlier : sorted[sorted.length - 1]!;
    return { min, q1, median, q3, max, mean: sum / count, outliers };
  }
  if (
    item.min !== undefined &&
    item.q1 !== undefined &&
    item.median !== undefined &&
    item.q3 !== undefined &&
    item.max !== undefined
  ) {
    const mean = item.mean ?? (item.q1 + item.median + item.q3) / 3;
    return {
      min: item.min,
      q1: item.q1,
      median: item.median,
      q3: item.q3,
      max: item.max,
      mean,
      outliers: item.outliers ?? [],
    };
  }
  return null;
}

/** Ordinary least-squares linear regression for optional scatter plot trendlines. */
export function computeLinearRegression(
  points: readonly { readonly x: number; readonly y: number }[],
): { readonly slope: number; readonly intercept: number } | null {
  if (points.length < 2) return null;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    sumX += p.x;
    sumY += p.y;
    sumXY += p.x * p.y;
    sumXX += p.x * p.x;
  }
  const n = points.length;
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-12) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept };
}

export interface ScatterSeriesSummary {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly regression: ReturnType<typeof computeLinearRegression> | undefined;
}

export interface PlottedScatterPoint {
  readonly x: number;
  readonly y: number;
  readonly z?: number;
  readonly label?: string;
  readonly color?: ChartScatterPoint['color'];
  readonly count: number;
}

const scatterSummaryCache = new WeakMap<readonly ChartScatterPoint[], ScatterSeriesSummary>();
const scatterGridCache = new WeakMap<
  readonly ChartScatterPoint[],
  Map<string, readonly PlottedScatterPoint[]>
>();

export function summarizeScatterPoints(
  points: readonly ChartScatterPoint[],
  needTrendline: boolean,
): ScatterSeriesSummary {
  const existing = scatterSummaryCache.get(points);
  if (existing && (!needTrendline || existing.regression !== undefined)) return existing;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.z !== undefined && Number.isFinite(p.z)) {
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
  }
  const summary: ScatterSeriesSummary = {
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
    regression: needTrendline ? computeLinearRegression(points) : existing?.regression,
  };
  scatterSummaryCache.set(points, summary);
  return summary;
}

/** 2D spatial grid clustering for dense scatter/bubble plots (keeps render cost <= O(cols*rows)). */
export function binScatterPoints(
  points: readonly ChartScatterPoint[],
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  cols: number,
  rows: number,
): readonly PlottedScatterPoint[] {
  const key = `${cols}x${rows}:${xMin.toFixed(4)}:${xMax.toFixed(4)}:${yMin.toFixed(4)}:${yMax.toFixed(4)}`;
  let byKey = scatterGridCache.get(points);
  const cached = byKey?.get(key);
  if (cached) return cached;

  const xSpan = Math.max(1e-9, xMax - xMin);
  const ySpan = Math.max(1e-9, yMax - yMin);
  const cells = new Map<
    number,
    {
      sumX: number;
      sumY: number;
      sumZ: number;
      zCount: number;
      count: number;
      label?: string;
      color?: ChartScatterPoint['color'];
    }
  >();

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const cx = Math.max(0, Math.min(cols - 1, Math.floor(((p.x - xMin) / xSpan) * cols)));
    const cy = Math.max(0, Math.min(rows - 1, Math.floor(((p.y - yMin) / ySpan) * rows)));
    const cellKey = cy * cols + cx;
    const cur = cells.get(cellKey);
    const hasZ = p.z !== undefined && Number.isFinite(p.z);
    if (!cur) {
      cells.set(cellKey, {
        sumX: p.x,
        sumY: p.y,
        sumZ: hasZ ? (p.z as number) : 0,
        zCount: hasZ ? 1 : 0,
        count: 1,
        label: p.label,
        color: p.color,
      });
    } else {
      cur.sumX += p.x;
      cur.sumY += p.y;
      if (hasZ) {
        cur.sumZ += p.z as number;
        cur.zCount++;
      }
      cur.count++;
    }
  }

  const out: PlottedScatterPoint[] = [];
  for (const c of cells.values()) {
    out.push({
      x: c.sumX / c.count,
      y: c.sumY / c.count,
      z: c.zCount > 0 ? c.sumZ / c.zCount : undefined,
      label: c.count === 1 ? c.label : undefined,
      color: c.count === 1 ? c.color : undefined,
      count: c.count,
    });
  }

  if (!byKey) {
    byKey = new Map();
    scatterGridCache.set(points, byKey);
  }
  if (byKey.size >= 4) {
    const oldest = byKey.keys().next().value;
    if (oldest !== undefined) byKey.delete(oldest);
  }
  byKey.set(key, out);
  return out;
}
