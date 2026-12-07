/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import {
  HausChart,
  formatAxisTime,
  normalizeTimestampMs,
  type ChartColorInput,
  type ChartCurveType,
  type ChartThemeOverrides,
  type HausChartSpec,
} from '../charts/index.js';
import { Box } from '../primitives/elements.js';

export type TrendPoint = {
  readonly time: number;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
};

export interface RecorderTrendProps {
  readonly points: readonly TrendPoint[];
  readonly label: string;
  readonly compactDates: boolean;
  readonly portable?: boolean;
  readonly unit?: string;
  readonly precision?: number;
  readonly kind?: 'area' | 'line' | 'bar';
  readonly curve?: ChartCurveType;
  readonly smoothing?: number;
  readonly color?: ChartColorInput;
  readonly colors?: ChartThemeOverrides;
  readonly height?: number;
  readonly showMinMaxBand?: boolean;
}

export function RecorderTrend({
  points,
  label,
  compactDates,
  unit,
  precision,
  kind = 'area',
  curve = 'smooth',
  smoothing = 0.45,
  color,
  colors,
  height = 200,
  showMinMaxBand = true,
}: RecorderTrendProps): React.ReactElement | null {
  const rows = React.useMemo(
    () =>
      points.filter(
        ({ time, value }) =>
          Number.isFinite(value) &&
          Number.isFinite(time) &&
          Math.abs(value) <= Number.MAX_SAFE_INTEGER &&
          Math.abs(time) <= 8.64e15,
      ),
    [points],
  );

  const spec = React.useMemo<HausChartSpec>(() => {
    if (kind === 'bar') {
      const normalized = rows.map((r) => ({ ...r, ms: normalizeTimestampMs(r.time) }));
      const span =
        normalized.length >= 2
          ? Math.max(1, normalized[normalized.length - 1]!.ms - normalized[0]!.ms)
          : 86_400_000;
      return {
        kind: 'bar',
        unit,
        precision,
        colors,
        bar: {
          categories: normalized.map((r) => formatAxisTime(r.ms, span)),
          series: [
            {
              id: 'trend',
              name: label,
              values: normalized.map((r) => r.value),
              unit,
              color,
            },
          ],
        },
      };
    }

    return {
      kind,
      unit,
      precision,
      colors,
      smoothing: { curve, tension: smoothing },
      decimation: { mode: 'smart', highlightKeyPoints: true },
      xAxis: {
        kind: 'time',
        formatTimestamp: (ms, span) => {
          if (compactDates && span <= 2 * 86_400_000) {
            return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          }
          return formatAxisTime(ms, span);
        },
      },
      series: [
        {
          id: 'trend',
          name: label,
          data: rows.map((r) => ({
            x: normalizeTimestampMs(r.time),
            y: r.value,
            min: r.min,
            max: r.max,
          })),
          unit,
          color,
          curve,
          smoothing,
          showMinMaxBand,
          isLive: true,
        },
      ],
    };
  }, [
    rows,
    kind,
    unit,
    precision,
    colors,
    curve,
    smoothing,
    compactDates,
    label,
    color,
    showMinMaxBand,
  ]);

  if (!rows.length) return null;

  return (
    <Box className="recorder-chart">
      <HausChart id="recorder-trend" {...spec} height={height} />
    </Box>
  );
}
