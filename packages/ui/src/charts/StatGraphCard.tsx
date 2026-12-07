/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { ChartCard } from './chart-card.js';
import { formatChartNumber, normalizeTimestampMs } from './core/scales.js';
import type { HausChartSpec } from './core/types.js';
import { TimeRangeSelector } from './TimeRangeSelector.js';
import type { StatGraphCardProps, TimeRangePreset } from './types.js';

/**
 * Apple-Way UI Kit telemetry stat card combining KPI header, `TimeRangeSelector`,
 * interactive theme-aware `<HausChart />`, and tabular min/avg/max summary strip.
 */
export const StatGraphCard: React.FC<StatGraphCardProps> = ({
  id,
  title,
  subtitle,
  metadata,
  data,
  currentVal,
  unit = metadata?.unit ?? '',
  strokeColor,
  colors,
  curve = 'smooth',
  smoothing = 0.45,
  kind,
  variant = 'plain',
  selectedPreset = '24h',
  onPresetChange,
  isLoading = false,
  className,
}) => {
  const [internalPreset, setInternalPreset] = React.useState<TimeRangePreset>(selectedPreset);
  const activePreset = onPresetChange ? selectedPreset : internalPreset;

  const handlePresetSelect = (preset: TimeRangePreset) => {
    setInternalPreset(preset);
    onPresetChange?.(preset);
  };

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  let count = 0;
  let firstVal: number | null = null;

  for (const p of data) {
    const val = p.value ?? p.mean ?? p.last;
    if (val !== undefined && val !== null && Number.isFinite(val)) {
      if (firstVal === null) firstVal = val;
      if (val < min) min = val;
      if (val > max) max = val;
      sum += val;
      count++;
    }
  }

  const avg = count > 0 ? sum / count : 0;
  const latestValue =
    currentVal ??
    (data.length > 0
      ? (data[data.length - 1]?.value ??
        data[data.length - 1]?.mean ??
        data[data.length - 1]?.last ??
        null)
      : null);

  const delta = React.useMemo(() => {
    if (firstVal === null || latestValue === null || count < 2) return undefined;
    const diff = latestValue - firstVal;
    if (Math.abs(diff) < 1e-4) return { text: '0.0', tone: 'neutral' as const };
    const sign = diff > 0 ? '+' : '';
    return {
      text: `${sign}${formatChartNumber(diff, { precision: 1, unit })}`,
      tone: diff > 0 ? ('positive' as const) : ('negative' as const),
    };
  }, [firstVal, latestValue, count, unit]);

  const effectiveKind = kind ?? (metadata?.kind === 'counter' ? 'bar' : 'area');

  const spec = React.useMemo<HausChartSpec>(() => {
    if (effectiveKind === 'bar') {
      const span =
        data.length >= 2
          ? Math.max(
              1,
              normalizeTimestampMs(data[data.length - 1]!.timestamp) -
                normalizeTimestampMs(data[0]!.timestamp),
            )
          : 86_400_000;
      return {
        kind: 'bar',
        unit,
        colors,
        bar: {
          categories: data.map((p) => {
            const d = new Date(normalizeTimestampMs(p.timestamp));
            return span <= 86_400_000
              ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
          }),
          series: [
            {
              id: metadata?.statisticId ?? 'series',
              name: title,
              values: data.map((p) => p.value ?? p.sum ?? p.mean ?? p.last ?? null),
              unit,
              color: strokeColor,
            },
          ],
        },
      };
    }

    return {
      kind: effectiveKind,
      unit,
      colors,
      smoothing: { curve, tension: smoothing },
      xAxis: { kind: 'time' },
      series: [
        {
          id: metadata?.statisticId ?? 'series',
          name: title,
          data: data.map((p) => ({
            x: normalizeTimestampMs(p.timestamp),
            y: p.value ?? p.mean ?? p.last ?? null,
            min: p.min,
            max: p.max,
          })),
          unit,
          color: strokeColor,
          curve,
          smoothing,
          showMinMaxBand: true,
          isLive: true,
        },
      ],
    };
  }, [
    effectiveKind,
    data,
    unit,
    colors,
    curve,
    smoothing,
    metadata?.statisticId,
    title,
    strokeColor,
  ]);

  return (
    <ChartCard
      id={id}
      title={title}
      subtitle={subtitle}
      value={latestValue !== null ? formatChartNumber(latestValue, { precision: 1 }) : '—'}
      unit={unit || undefined}
      delta={delta}
      spec={spec}
      height={176}
      variant={variant}
      isLoading={isLoading}
      className={className}
      headerActions={<TimeRangeSelector selected={activePreset} onChange={handlePresetSelect} />}
      stats={
        count > 0
          ? [
              { label: 'Low', value: formatChartNumber(min, { precision: 1, unit }) },
              { label: 'Average', value: formatChartNumber(avg, { precision: 1, unit }) },
              { label: 'High', value: formatChartNumber(max, { precision: 1, unit }) },
            ]
          : undefined
      }
    />
  );
};
