/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { formatAxisTime, normalizeTimestampMs } from './core/scales.js';
import type { ChartSeriesPoint, HausChartSpec } from './core/types.js';
import { HausChart } from './haus-chart.js';
import type { TimeseriesChartProps } from './types.js';

/**
 * Cross-platform timeseries chart (GPUIX Skia Canvas 2D, Electron/Web Canvas 2D, Mobile SVG).
 * Supports theme-reactive colors, min/max confidence bands, configurable smoothing,
 * automatic key-point decimation, live endpoint beacon, and Liquid Glass hover overlays.
 */
export const TimeseriesChart: React.FC<TimeseriesChartProps> = ({
  id,
  data,
  seriesName = 'Value',
  unit = '',
  height = 180,
  strokeColor,
  fillColor,
  colors,
  kind = 'area',
  curve = 'smooth',
  smoothing = 0.45,
  decimation,
  showMinMaxBand = true,
  showGrid = true,
  isLive = false,
  onHoverPoint,
  className,
}) => {
  const spec = React.useMemo<HausChartSpec>(() => {
    if (kind === 'bar') {
      const normalized = data.map((p) => ({
        ts: normalizeTimestampMs(p.timestamp),
        val: p.value ?? p.mean ?? p.last ?? p.sum ?? null,
      }));
      const span =
        normalized.length >= 2
          ? Math.max(1, normalized[normalized.length - 1]!.ts - normalized[0]!.ts)
          : 86_400_000;
      return {
        kind: 'bar',
        unit,
        showGrid,
        colors,
        bar: {
          categories: normalized.map((n) => formatAxisTime(n.ts, span)),
          series: [
            {
              id: 'primary',
              name: seriesName,
              values: normalized.map((n) => n.val),
              unit,
              color: strokeColor,
            },
          ],
        },
      };
    }

    const points: ChartSeriesPoint[] = data.map((p) => ({
      x: normalizeTimestampMs(p.timestamp),
      y: p.value ?? p.mean ?? p.last ?? null,
      min: p.min,
      max: p.max,
    }));

    return {
      kind,
      unit,
      showGrid,
      colors,
      smoothing: { curve, tension: smoothing },
      decimation: { mode: 'smart', highlightKeyPoints: false, ...decimation },
      xAxis: { kind: 'time' },
      series: [
        {
          id: 'primary',
          name: seriesName,
          data: points,
          unit,
          color: strokeColor,
          fillColor,
          curve,
          smoothing,
          showMinMaxBand,
          isLive,
        },
      ],
    };
  }, [
    data,
    seriesName,
    unit,
    strokeColor,
    fillColor,
    colors,
    kind,
    curve,
    smoothing,
    decimation,
    showMinMaxBand,
    showGrid,
    isLive,
  ]);

  const handleHover = React.useCallback(
    (_tooltip: unknown, index: number | null) => {
      if (!onHoverPoint) return;
      if (index === null || data.length === 0) {
        onHoverPoint(null);
        return;
      }
      const mapped = Math.min(data.length - 1, Math.max(0, index));
      onHoverPoint(data[mapped] ?? null);
    },
    [data, onHoverPoint],
  );

  return (
    <HausChart
      id={id}
      {...spec}
      height={height}
      className={className}
      onHoverChange={onHoverPoint ? handleHover : undefined}
    />
  );
};
