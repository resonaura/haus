/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ChartDecimationConfig, ChartDecimationMode, ChartSeriesPoint } from './types.js';

export interface DecimatedPoint {
  readonly point: ChartSeriesPoint;
  readonly originalIndex: number;
  readonly isKeyPoint?: boolean;
  readonly keyKind?: 'max' | 'min' | 'peak' | 'trough' | 'latest';
}

interface IndexRange {
  readonly start: number;
  readonly end: number; // exclusive
}

const decimationCache = new WeakMap<
  readonly ChartSeriesPoint[],
  Map<string, readonly (DecimatedPoint | null)[]>
>();

/** Zero-copy scan finding contiguous numeric index ranges `[start, end)` without copying `points`. */
function scanContinuousRanges(points: readonly ChartSeriesPoint[]): IndexRange[] {
  const ranges: IndexRange[] = [];
  let start = -1;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    const valid = pt.y !== null && Number.isFinite(pt.y) && Number.isFinite(pt.x);
    if (valid) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      ranges.push({ start, end: i });
      start = -1;
    }
  }
  if (start >= 0) ranges.push({ start, end: points.length });
  return ranges;
}

/** Zero-copy LTTB directly over an index slice `[start, end)` of `points`. */
function copyRange(
  points: readonly ChartSeriesPoint[],
  start: number,
  end: number,
): DecimatedPoint[] {
  const out: DecimatedPoint[] = [];
  for (let i = start; i < end; i++) {
    out.push({ point: points[i]!, originalIndex: i });
  }
  return out;
}

function lttbRange(
  points: readonly ChartSeriesPoint[],
  start: number,
  end: number,
  budget: number,
): DecimatedPoint[] {
  const n = end - start;
  if (n <= budget || budget <= 2) {
    return copyRange(points, start, end);
  }

  const out: DecimatedPoint[] = [{ point: points[start]!, originalIndex: start }];
  const bucketSize = (n - 2) / (budget - 2);
  let a = start;

  for (let i = 0; i < budget - 2; i++) {
    const nextStart = start + Math.floor((i + 1) * bucketSize) + 1;
    const nextEnd = Math.min(start + Math.floor((i + 2) * bucketSize) + 1, end);
    let avgX = 0;
    let avgY = 0;
    let count = 0;
    for (let j = nextStart; j < nextEnd; j++) {
      const p = points[j]!;
      avgX += p.x;
      avgY += p.y!;
      count++;
    }
    if (count > 0) {
      avgX /= count;
      avgY /= count;
    } else {
      const fb = points[Math.min(nextStart, end - 1)]!;
      avgX = fb.x;
      avgY = fb.y!;
    }

    const currStart = start + Math.floor(i * bucketSize) + 1;
    const currEnd = Math.min(start + Math.floor((i + 1) * bucketSize) + 1, end);
    const pa = points[a]!;
    const ax = pa.x;
    const ay = pa.y!;
    let maxArea = -1;
    let best = currStart;
    for (let j = currStart; j < currEnd; j++) {
      const pc = points[j]!;
      const area = Math.abs((ax - avgX) * (pc.y! - ay) - (ax - pc.x) * (avgY - ay));
      if (area > maxArea) {
        maxArea = area;
        best = j;
      }
    }
    out.push({ point: points[best]!, originalIndex: best });
    a = best;
  }

  out.push({ point: points[end - 1]!, originalIndex: end - 1 });
  return out;
}

/** Zero-copy min-max envelope per bucket, strictly preserving every sharp spike & trough in O(N). */
function minMaxRange(
  points: readonly ChartSeriesPoint[],
  start: number,
  end: number,
  budget: number,
): DecimatedPoint[] {
  const n = end - start;
  if (n <= budget || budget < 4) {
    return copyRange(points, start, end);
  }

  const bucketCount = Math.max(1, Math.floor((budget - 2) / 2));
  const out: DecimatedPoint[] = [{ point: points[start]!, originalIndex: start }];
  const span = (n - 2) / bucketCount;

  for (let b = 0; b < bucketCount; b++) {
    const loIdx = start + Math.floor(1 + b * span);
    const hiIdx = Math.min(end - 1, start + Math.floor(1 + (b + 1) * span));
    if (loIdx >= hiIdx) continue;
    let minI = loIdx;
    let maxI = loIdx;
    let minY = points[loIdx]!.y!;
    let maxY = minY;
    for (let j = loIdx + 1; j < hiIdx; j++) {
      const y = points[j]!.y!;
      if (y < minY) {
        minY = y;
        minI = j;
      }
      if (y > maxY) {
        maxY = y;
        maxI = j;
      }
    }
    if (minI === maxI) {
      out.push({ point: points[minI]!, originalIndex: minI });
    } else if (minI < maxI) {
      out.push({ point: points[minI]!, originalIndex: minI });
      out.push({ point: points[maxI]!, originalIndex: maxI });
    } else {
      out.push({ point: points[maxI]!, originalIndex: maxI });
      out.push({ point: points[minI]!, originalIndex: minI });
    }
  }
  out.push({ point: points[end - 1]!, originalIndex: end - 1 });
  return out;
}

/**
 * Extrema-preserving smart decimation (`'smart'`):
 * Uses a two-stage O(N) min-max pre-envelope on ultra-massive datasets (`> 8,000` pts)
 * followed by LTTB + guaranteed global extrema retention.
 */
function smartExtremaRange(
  points: readonly ChartSeriesPoint[],
  start: number,
  end: number,
  budget: number,
): DecimatedPoint[] {
  const n = end - start;
  if (n <= budget || budget <= 4) {
    return copyRange(points, start, end);
  }

  let globalMinIdx = start;
  let globalMaxIdx = start;
  let minY = points[start]!.y!;
  let maxY = minY;
  for (let i = start + 1; i < end; i++) {
    const y = points[i]!.y!;
    if (y < minY) {
      minY = y;
      globalMinIdx = i;
    }
    if (y > maxY) {
      maxY = y;
      globalMaxIdx = i;
    }
  }

  let base: DecimatedPoint[];
  if (n > 8_000 && n > budget * 8) {
    // Stage 1: single cache-friendly O(N) min-max envelope shrinks 500k -> <= 4*budget without losing spikes.
    const pre = minMaxRange(points, start, end, Math.min(n, Math.max(budget * 3, 240)));
    const prePoints = pre.map((entry) => entry.point);
    const refined = lttbRange(prePoints, 0, prePoints.length, Math.max(4, budget - 2));
    base = refined.map((entry) => pre[entry.originalIndex]!);
  } else {
    base = lttbRange(points, start, end, Math.max(4, budget - 2));
  }

  const chosen = new Map<number, DecimatedPoint>();
  for (const entry of base) chosen.set(entry.originalIndex, entry);

  const ensureIdx = (idx: number, keyKind: 'min' | 'max') => {
    const prev = chosen.get(idx);
    chosen.set(idx, {
      point: points[idx]!,
      originalIndex: idx,
      isKeyPoint: true,
      keyKind: prev?.keyKind ?? keyKind,
    });
  };
  ensureIdx(globalMinIdx, 'min');
  ensureIdx(globalMaxIdx, 'max');

  return [...chosen.values()].sort((a, b) => a.originalIndex - b.originalIndex);
}

/** Extracts prominent peaks, troughs, endpoints, and high-curvature points (pre-enveloped for massive series). */
function peakValleyRange(
  points: readonly ChartSeriesPoint[],
  start: number,
  end: number,
  budget: number,
): DecimatedPoint[] {
  const n = end - start;
  if (n <= budget || budget <= 3) {
    return copyRange(points, start, end);
  }

  // Pre-reduce extreme datasets before sorting prominence scores so peak-valley stays O(N).
  const source: DecimatedPoint[] =
    n > 4_000
      ? minMaxRange(points, start, end, Math.max(budget * 6, 600))
      : Array.from({ length: n }, (_, i) => ({
          point: points[start + i]!,
          originalIndex: start + i,
        }));

  const m = source.length;
  const scored: { idx: number; score: number; kind?: 'peak' | 'trough' }[] = [];
  for (let i = 1; i < m - 1; i++) {
    const prev = source[i - 1]!.point.y!;
    const curr = source[i]!.point.y!;
    const next = source[i + 1]!.point.y!;
    const isPeak = curr >= prev && curr > next;
    const isTrough = curr <= prev && curr < next;
    const curvature = Math.abs(curr - (prev + next) / 2);
    const prominence = isPeak || isTrough ? curvature * 2.5 : curvature;
    scored.push({
      idx: i,
      score: prominence,
      kind: isPeak ? 'peak' : isTrough ? 'trough' : undefined,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const keep = new Map<number, DecimatedPoint>();
  keep.set(0, source[0]!);
  keep.set(m - 1, source[m - 1]!);
  for (const item of scored.slice(0, Math.max(1, budget - 2))) {
    const src = source[item.idx]!;
    keep.set(item.idx, {
      ...src,
      isKeyPoint: Boolean(item.kind),
      keyKind: item.kind,
    });
  }
  return [...keep.values()].sort((a, b) => a.originalIndex - b.originalIndex);
}

/**
 * Decimates arbitrarily large timeseries (up to 500,000+ points) in O(N) with zero-copy scanning
 * and WeakMap memoization, strictly preserving gap breaks (`y: null`) and visual extrema.
 */
export function decimateSeriesPoints(
  points: readonly ChartSeriesPoint[],
  plotWidthPx: number,
  config?: ChartDecimationConfig,
): readonly (DecimatedPoint | null)[] {
  const mode: ChartDecimationMode = config?.mode ?? 'smart';
  const adaptiveMax = Math.max(24, Math.min(260, Math.round(plotWidthPx / 4.5)));
  const targetMax = config?.maxPoints !== undefined ? Math.max(4, config.maxPoints) : adaptiveMax;

  const cacheKey = `${mode}:${targetMax}`;
  let byKey = decimationCache.get(points);
  const cached = byKey?.get(cacheKey);
  if (cached) return cached;

  let result: (DecimatedPoint | null)[];
  if (mode === 'none' || points.length <= targetMax) {
    result = points.map((point, originalIndex) =>
      point.y === null || !Number.isFinite(point.y) ? null : { point, originalIndex },
    );
  } else {
    const ranges = scanContinuousRanges(points);
    let totalValid = 0;
    for (const r of ranges) totalValid += r.end - r.start;
    if (totalValid === 0) {
      result = [];
    } else {
      result = [];
      for (let r = 0; r < ranges.length; r++) {
        const range = ranges[r]!;
        if (r > 0) result.push(null);
        const runLen = range.end - range.start;
        const runBudget = Math.max(3, Math.round((runLen / totalValid) * targetMax));
        const sampled =
          mode === 'lttb'
            ? lttbRange(points, range.start, range.end, runBudget)
            : mode === 'minmax'
              ? minMaxRange(points, range.start, range.end, runBudget)
              : mode === 'peak-valley'
                ? peakValleyRange(points, range.start, range.end, runBudget)
                : smartExtremaRange(points, range.start, range.end, runBudget);
        for (const pt of sampled) result.push(pt);
      }
    }
  }

  if (points.length > 64) {
    if (!byKey) {
      byKey = new Map();
      decimationCache.set(points, byKey);
    } else if (byKey.size >= 4) {
      const oldest = byKey.keys().next().value;
      if (oldest !== undefined) byKey.delete(oldest);
    }
    byKey.set(cacheKey, result);
  }
  return result;
}

/**
 * Identifies key visual points (global high, global low, latest, and prominent peaks/troughs)
 * so dense charts highlight only meaningful landmarks instead of cluttering every point.
 */
export function identifyKeyPoints(
  points: readonly DecimatedPoint[],
  maxKeyMarkers = 5,
): readonly DecimatedPoint[] {
  if (points.length === 0) return [];
  if (points.length <= maxKeyMarkers) {
    return points.map((p) => ({ ...p, isKeyPoint: true }));
  }

  let minIdx = 0;
  let maxIdx = 0;
  for (let i = 1; i < points.length; i++) {
    const y = points[i]!.point.y!;
    if (y < points[minIdx]!.point.y!) minIdx = i;
    if (y > points[maxIdx]!.point.y!) maxIdx = i;
  }

  const range = Math.max(1e-9, points[maxIdx]!.point.y! - points[minIdx]!.point.y!);
  const selected = new Map<number, DecimatedPoint>();
  selected.set(maxIdx, { ...points[maxIdx]!, isKeyPoint: true, keyKind: 'max' });
  selected.set(minIdx, { ...points[minIdx]!, isKeyPoint: true, keyKind: 'min' });

  const lastIdx = points.length - 1;
  if (!selected.has(lastIdx) && selected.size < maxKeyMarkers) {
    selected.set(lastIdx, { ...points[lastIdx]!, isKeyPoint: true, keyKind: 'latest' });
  }

  if (selected.size < maxKeyMarkers) {
    const candidates: { idx: number; prominence: number; kind: 'peak' | 'trough' }[] = [];
    for (let i = 1; i < points.length - 1; i++) {
      if (selected.has(i)) continue;
      const prev = points[i - 1]!.point.y!;
      const curr = points[i]!.point.y!;
      const next = points[i + 1]!.point.y!;
      if (curr > prev && curr > next) {
        candidates.push({
          idx: i,
          prominence: (curr - Math.min(prev, next)) / range,
          kind: 'peak',
        });
      } else if (curr < prev && curr < next) {
        candidates.push({
          idx: i,
          prominence: (Math.max(prev, next) - curr) / range,
          kind: 'trough',
        });
      }
    }
    candidates.sort((a, b) => b.prominence - a.prominence);
    const minSpacing = Math.max(2, Math.floor(points.length / (maxKeyMarkers + 1)));
    for (const cand of candidates) {
      if (selected.size >= maxKeyMarkers) break;
      if (cand.prominence < 0.12) break;
      const tooClose = [...selected.keys()].some((k) => Math.abs(k - cand.idx) < minSpacing);
      if (tooClose) continue;
      selected.set(cand.idx, { ...points[cand.idx]!, isKeyPoint: true, keyKind: cand.kind });
    }
  }

  return [...selected.entries()].sort((a, b) => a[0] - b[0]).map(([, val]) => val);
}
