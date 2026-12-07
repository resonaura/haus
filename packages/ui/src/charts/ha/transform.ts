/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { formatAxisTime, normalizeTimestampMs } from '../core/scales.js';
import type { ChartSeriesPoint, HausChartSpec } from '../core/types.js';
import {
  asFiniteNumber,
  buildClimateComboSpec,
  buildTimelineSegments,
  type HaChartTransformOptions,
  type HaHistorySample,
} from './climate.js';
import {
  entityDomain,
  resolveHaEntityChartProfile,
  type HaEntityChartDescriptor,
} from './profiles.js';

export { buildTimelineSegments, type HaChartTransformOptions, type HaHistorySample };

export interface HaStatisticSample {
  readonly start: number;
  readonly mean?: number | null;
  readonly min?: number | null;
  readonly max?: number | null;
  readonly sum?: number | null;
  readonly state?: number | null;
  readonly change?: number | null;
}

/** Groups monotonic counter history into per-bucket delta bars (HA Energy-style). */
function buildCounterBarSpec(
  entity: HaEntityChartDescriptor,
  numericPts: readonly { readonly at: number; readonly value: number }[],
  fromMs: number,
  toMs: number,
  accentColor: string | undefined,
  options: HaChartTransformOptions,
): HausChartSpec {
  const spanMs = Math.max(3_600_000, toMs - fromMs);
  const bucketCount = Math.max(6, Math.min(24, spanMs <= 86_400_000 ? 12 : 14));
  const bucketSpan = spanMs / bucketCount;
  const categories: string[] = [];
  const deltas: (number | null)[] = [];

  for (let b = 0; b < bucketCount; b++) {
    const bStart = fromMs + b * bucketSpan;
    const bEnd = bStart + bucketSpan;
    const inBucket = numericPts.filter((p) => p.at >= bStart && p.at < bEnd);
    categories.push(formatAxisTime(bStart, spanMs));
    if (inBucket.length >= 2) {
      const diff = inBucket[inBucket.length - 1]!.value - inBucket[0]!.value;
      deltas.push(Math.max(0, Number(diff.toFixed(3))));
    } else if (inBucket.length === 1) {
      const prev = numericPts.filter((p) => p.at < bStart).at(-1);
      const diff = prev ? inBucket[0]!.value - prev.value : 0;
      deltas.push(Math.max(0, Number(diff.toFixed(3))));
    } else {
      deltas.push(0);
    }
  }

  return {
    ...options,
    kind: 'bar',
    unit: entity.unit ?? options.unit,
    precision: entity.precision ?? options.precision ?? 2,
    bar: {
      categories,
      series: [
        {
          id: entity.entityId,
          name: entity.name ?? entity.entityId,
          values: deltas,
          unit: entity.unit ?? options.unit,
          color: accentColor,
        },
      ],
    },
  };
}

/**
 * Transforms raw Home Assistant entity history (`history/history_during_period`) into
 * the optimal `HausChartSpec` for that entity's domain, `device_class`, and `state_class`.
 */
export function buildHaHistoryChartSpec(
  entity: HaEntityChartDescriptor,
  samples: readonly HaHistorySample[],
  theme: UiTheme,
  options: HaChartTransformOptions = {},
): HausChartSpec {
  const domain = entityDomain(entity);
  const now = Date.now();
  const normalized = samples
    .map((s) => ({ ...s, at: normalizeTimestampMs(s.at) }))
    .sort((a, b) => a.at - b.at);

  const fromMs =
    options.from !== undefined
      ? normalizeTimestampMs(options.from)
      : (normalized[0]?.at ?? now - 86_400_000);
  const toMs =
    options.to !== undefined ? normalizeTimestampMs(options.to) : (normalized.at(-1)?.at ?? now);

  const numericPts: { at: number; value: number }[] = [];
  for (const s of normalized) {
    const val = asFiniteNumber(s.state);
    if (val !== undefined) numericPts.push({ at: s.at, value: val });
  }

  const profile = resolveHaEntityChartProfile(entity, numericPts.length > 0);
  const override = options.kindOverride ?? 'auto';

  if (
    override === 'auto' &&
    (profile.presentation === 'climate' ||
      profile.presentation === 'water-heater' ||
      profile.presentation === 'humidifier')
  ) {
    const combo = buildClimateComboSpec(entity, normalized, fromMs, toMs, theme, options);
    if (combo) return combo;
  }

  if (
    override === 'auto' &&
    (domain === 'light' || domain === 'cover') &&
    numericPts.length === 0
  ) {
    const attrKey = domain === 'light' ? 'brightness' : 'current_position';
    const attrPts: ChartSeriesPoint[] = [];
    for (const s of normalized) {
      const rawAttr = asFiniteNumber(s.attributes?.[attrKey]);
      if (rawAttr !== undefined) {
        const pctVal = domain === 'light' ? Math.round((rawAttr / 255) * 100) : rawAttr;
        attrPts.push({ x: s.at, y: pctVal });
      } else if (s.state === 'off' || s.state === 'closed') {
        attrPts.push({ x: s.at, y: 0 });
      }
    }
    if (attrPts.some((p) => (p.y ?? 0) > 0)) {
      return {
        ...options,
        kind: 'area',
        unit: '%',
        precision: 0,
        series: [
          {
            id: entity.entityId,
            name: domain === 'light' ? 'Brightness' : 'Position',
            data: attrPts,
            unit: '%',
            color: profile.accentColor,
            curve: options.curveOverride ?? 'step-after',
            smoothing: options.smoothingOverride ?? 0.25,
          },
        ],
        xAxis: { ...options.xAxis, kind: 'time', min: fromMs, max: toMs },
        yAxis: { min: 0, max: 100, ...options.yAxis },
      };
    }
  }

  if (override === 'timeline' || (override === 'auto' && profile.presentation === 'timeline')) {
    const segments = buildTimelineSegments(
      normalized,
      fromMs,
      toMs,
      domain,
      entity.deviceClass,
      theme,
    );
    return {
      ...options,
      kind: 'timeline',
      timeline: {
        from: fromMs,
        to: toMs,
        rows: [{ id: entity.entityId, label: entity.name ?? entity.entityId, segments }],
      },
    };
  }

  if (override === 'bar' || (override === 'auto' && profile.presentation === 'bar')) {
    const resolvedAccent =
      typeof profile.accentColor === 'string' ? profile.accentColor : undefined;
    return buildCounterBarSpec(entity, numericPts, fromMs, toMs, resolvedAccent, options);
  }

  const seriesPoints: ChartSeriesPoint[] = normalized.map((s) => ({
    x: s.at,
    y: asFiniteNumber(s.state) ?? null,
    rawState: s.state,
  }));

  const effectiveKind: 'area' | 'line' =
    override === 'line'
      ? 'line'
      : override === 'area'
        ? 'area'
        : profile.presentation === 'line'
          ? 'line'
          : 'area';

  return {
    ...options,
    kind: effectiveKind,
    unit: entity.unit ?? options.unit,
    precision: entity.precision ?? options.precision ?? profile.precision,
    series: [
      {
        id: entity.entityId,
        name: entity.name ?? entity.entityId,
        data: seriesPoints,
        unit: entity.unit ?? options.unit,
        color: profile.accentColor,
        curve: options.curveOverride ?? profile.curve,
        smoothing: options.smoothingOverride ?? profile.smoothing,
        isLive: true,
        thresholds: profile.thresholds,
      },
    ],
    xAxis: { ...options.xAxis, kind: 'time', min: fromMs, max: toMs },
    yAxis: {
      ...(profile.yMin !== undefined ? { min: profile.yMin } : {}),
      ...(profile.yMax !== undefined ? { max: profile.yMax } : {}),
      ...options.yAxis,
    },
    decimation: { mode: profile.decimation, highlightKeyPoints: true, ...options.decimation },
  };
}

/**
 * Transforms Home Assistant Long-Term Statistics (`recorder/statistics_during_period`)
 * into either a smooth Area chart with Min/Max confidence bands or a Bar chart for totals.
 */
export function buildHaStatisticsChartSpec(
  entity: HaEntityChartDescriptor,
  rows: readonly HaStatisticSample[],
  options: HaChartTransformOptions = {},
): HausChartSpec {
  const profile = resolveHaEntityChartProfile(entity, true);
  const metric = options.metric ?? (entity.hasMean ? 'mean' : entity.hasSum ? 'sum' : 'state');
  const override = options.kindOverride ?? 'auto';
  const sorted = [...rows]
    .map((r) => ({ ...r, start: normalizeTimestampMs(r.start) }))
    .sort((a, b) => a.start - b.start);

  const isBar =
    override === 'bar' ||
    (override === 'auto' &&
      (metric === 'change' || (profile.presentation === 'bar' && metric === 'sum')));

  if (isBar && sorted.length > 0) {
    const spanMs = Math.max(1, (sorted.at(-1)?.start ?? 0) - (sorted[0]?.start ?? 0));
    const values = sorted.map((row, idx) => {
      if (metric === 'change') {
        const ch = asFiniteNumber(row.change);
        if (ch !== undefined) return ch;
        const curr = asFiniteNumber(row.sum);
        const prev = idx > 0 ? asFiniteNumber(sorted[idx - 1]!.sum) : undefined;
        return curr !== undefined && prev !== undefined ? Math.max(0, curr - prev) : (curr ?? null);
      }
      return asFiniteNumber(row[metric]) ?? null;
    });
    return {
      ...options,
      kind: 'bar',
      unit: entity.unit ?? options.unit,
      precision: entity.precision ?? options.precision ?? profile.precision,
      bar: {
        categories: sorted.map((r) => formatAxisTime(r.start, spanMs)),
        series: [
          {
            id: entity.entityId,
            name: entity.name ?? entity.entityId,
            values,
            unit: entity.unit ?? options.unit,
            color: profile.accentColor,
          },
        ],
      },
    };
  }

  const points: ChartSeriesPoint[] = sorted.map((r) => {
    const val = asFiniteNumber(r[metric]) ?? asFiniteNumber(r.mean) ?? asFiniteNumber(r.state);
    const min = asFiniteNumber(r.min);
    const max = asFiniteNumber(r.max);
    return {
      x: r.start,
      y: val ?? null,
      ...(metric === 'mean' && min !== undefined && max !== undefined ? { min, max } : {}),
    };
  });

  const effectiveKind: 'area' | 'line' = override === 'line' ? 'line' : 'area';

  return {
    ...options,
    kind: effectiveKind,
    unit: entity.unit ?? options.unit,
    precision: entity.precision ?? options.precision ?? profile.precision,
    series: [
      {
        id: entity.entityId,
        name: entity.name ?? entity.entityId,
        data: points,
        unit: entity.unit ?? options.unit,
        color: profile.accentColor,
        curve: options.curveOverride ?? profile.curve,
        smoothing: options.smoothingOverride ?? profile.smoothing,
        showMinMaxBand: metric === 'mean',
        isLive: true,
      },
    ],
    xAxis: { ...options.xAxis, kind: 'time' },
    decimation: { mode: 'smart', highlightKeyPoints: true, ...options.decimation },
  };
}
