/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import {
  applyValueSmoothing,
  buildAreaCommands,
  buildCurveCommands,
  type ScreenPoint,
} from '../core/curves.js';
import { decimateSeriesPoints, identifyKeyPoints, type DecimatedPoint } from '../core/decimate.js';
import {
  pickSeriesColor,
  resolveAreaGradientColors,
  resolveChartColor,
  withChartAlpha,
  type ResolvedChartTheme,
} from '../core/palette.js';
import { formatChartNumber, normalizeTimestampMs } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
  type SceneGradient,
} from '../core/scene.js';
import { summarizeSeriesData } from '../core/stats.js';
import type { ChartBaseOptions, ChartCartesianSeries } from '../core/types.js';
import {
  buildCartesianHitTargets,
  computeCartesianYScale,
  pushCartesianAxesAndGuides,
  pushCartesianOverlays,
  splitDecimatedRuns,
  type PreparedCartesianSeries,
} from './cartesian-axes.js';

export function buildCartesianScene(
  kind: 'line' | 'area' | 'mixed' | 'sparkline',
  seriesList: readonly ChartCartesianSeries[],
  options: ChartBaseOptions & { readonly stacked?: boolean },
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  hiddenIds: ReadonlySet<string>,
  activeIndex: number | null,
): ChartScene {
  const isSparkline = kind === 'sparkline';
  const visible = seriesList.filter((s) => !hiddenIds.has(s.id));
  const legend: ChartLegendEntry[] = seriesList.map((s, idx) => {
    const color = pickSeriesColor(s.color, idx, chartTheme, uiTheme);
    const summary = summarizeSeriesData(s.data);
    return {
      id: s.id,
      label: s.name,
      color,
      hidden: hiddenIds.has(s.id),
      valueText:
        summary.lastValidY !== null
          ? formatChartNumber(summary.lastValidY, {
              precision: options.precision,
              unit: s.unit ?? options.unit,
            })
          : undefined,
    };
  });

  if (visible.every((s) => !summarizeSeriesData(s.data).hasValidY)) {
    return {
      ...createEmptyScene(
        width,
        height,
        options.emptyMessage ?? 'No data available for this range',
      ),
      legend,
    };
  }

  const hasRightAxis = !isSparkline && visible.some((s) => s.yAxis === 'right');
  const showXAxis = !isSparkline && options.xAxis?.show !== false;
  const showYAxis = !isSparkline && options.yAxis?.show !== false;

  const padLeft = isSparkline ? 4 : showYAxis ? 48 : 14;
  const padRight = isSparkline ? 4 : hasRightAxis ? 48 : 16;
  const padTop = isSparkline ? 6 : 14;
  const padBottom = isSparkline ? 6 : showXAxis ? 28 : 12;
  const plotW = Math.max(20, width - padLeft - padRight);
  const plotH = Math.max(16, height - padTop - padBottom);
  const plot = {
    left: padLeft,
    top: padTop,
    right: padLeft + plotW,
    bottom: padTop + plotH,
    width: plotW,
    height: plotH,
  };

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const s of visible) {
    const summary = summarizeSeriesData(s.data);
    if (summary.minX < minX) minX = summary.minX;
    if (summary.maxX > maxX) maxX = summary.maxX;
  }
  const inferredTime =
    options.xAxis?.kind === 'time' || (options.xAxis?.kind === undefined && minX > 946_684_800);
  const normX = (raw: number) => (inferredTime ? normalizeTimestampMs(raw) : raw);
  const xMin = options.xAxis?.min !== undefined ? normX(options.xAxis.min) : normX(minX);
  const xMaxRaw = options.xAxis?.max !== undefined ? normX(options.xAxis.max) : normX(maxX);
  const xMax = xMaxRaw > xMin ? xMaxRaw : xMin + 1;
  const xSpan = Math.max(1e-6, xMax - xMin);

  const valueSmoothAmt = options.smoothing?.valueSmoothing ?? 0;

  const prepared: PreparedCartesianSeries[] = visible.map((s) => {
    const idx = seriesList.findIndex((orig) => orig.id === s.id);
    const color = pickSeriesColor(s.color, Math.max(0, idx), chartTheme, uiTheme);
    const fillOverride = s.fillColor ? resolveChartColor(s.fillColor, uiTheme, color) : undefined;

    // Decimate FIRST (cached O(N) -> O(1) on hover), then normalize X & smooth only <= 260 points.
    const rawDecimated = decimateSeriesPoints(s.data, plotW, options.decimation);
    const decimated: (DecimatedPoint | null)[] =
      valueSmoothAmt > 0.01
        ? (() => {
            const vals = rawDecimated.map((d) => (d ? d.point.y : null));
            const sm = applyValueSmoothing(vals, valueSmoothAmt);
            return rawDecimated.map((d, i) =>
              d
                ? { ...d, point: { ...d.point, x: normX(d.point.x), y: sm[i] ?? d.point.y } }
                : null,
            );
          })()
        : rawDecimated.map((d) =>
            d ? (inferredTime ? { ...d, point: { ...d.point, x: normX(d.point.x) } } : d) : null,
          );
    const runs = splitDecimatedRuns(decimated);
    const renderType: PreparedCartesianSeries['renderType'] =
      kind === 'mixed'
        ? (s.type ?? 'line')
        : kind === 'sparkline'
          ? (s.type ?? 'area')
          : kind === 'area'
            ? 'area'
            : 'line';

    return {
      series: s,
      renderType,
      color,
      fillOverride,
      runs,
      allPoints: runs.flat(),
      curve: s.curve ?? options.smoothing?.curve ?? 'smooth',
      tension: s.smoothing ?? options.smoothing?.tension ?? 0.45,
      yAxis: s.yAxis ?? 'left',
    };
  });

  const leftScale = computeCartesianYScale(prepared, 'left', options, plotH, isSparkline);
  const rightScale = hasRightAxis
    ? computeCartesianYScale(prepared, 'right', options, plotH, isSparkline)
    : leftScale;
  const mapX = (xVal: number) => plot.left + ((xVal - xMin) / xSpan) * plotW;
  const mapY = (yVal: number, axis: 'left' | 'right' = 'left') => {
    const scale = axis === 'right' ? rightScale : leftScale;
    const span = Math.max(1e-9, scale.max - scale.min);
    return plot.bottom - ((yVal - scale.min) / span) * plotH;
  };

  const gradients: SceneGradient[] = [];
  const commands: SceneDrawCommand[] = [];

  pushCartesianAxesAndGuides(commands, {
    plot,
    leftScale,
    rightScale,
    hasRightAxis,
    showXAxis,
    showYAxis,
    isSparkline,
    inferredTime,
    xMin,
    xMax,
    xSpan,
    mapX,
    mapY,
    options,
    chartTheme,
  });

  commands.push({
    kind: 'clip-rect',
    x: plot.left - 2,
    y: plot.top - 4,
    width: plotW + 4,
    height: plotH + 8,
  });

  pushCartesianOverlays(commands, {
    plot,
    normX,
    mapX,
    mapY,
    options,
    chartTheme,
    uiTheme,
  });

  const barSeries = prepared.filter((ps) => ps.renderType === 'bar');
  if (barSeries.length > 0) {
    const maxPts = Math.max(...barSeries.map((b) => b.allPoints.length), 1);
    const groupW = Math.max(4, Math.min(34, (plotW / maxPts) * 0.68));
    const eachW = Math.max(2, groupW / barSeries.length - 1);
    const baselineY = Math.max(plot.top, Math.min(plot.bottom, mapY(0, 'left')));

    barSeries.forEach((ps, bIdx) => {
      const gradId = `mixed-bar-${bIdx}`;
      gradients.push({
        id: gradId,
        kind: 'linear',
        x1: 0,
        y1: plot.top,
        x2: 0,
        y2: plot.bottom,
        stops: [
          { offset: 0, color: withChartAlpha(ps.color, 0.92) },
          { offset: 1, color: withChartAlpha(ps.color, 0.68) },
        ],
      });
      for (const entry of ps.allPoints) {
        const val = entry.point.y ?? 0;
        const cx = mapX(entry.point.x);
        const bx = cx - groupW / 2 + bIdx * (eachW + 1);
        const y = mapY(val, ps.yAxis);
        const top = Math.min(y, baselineY);
        const h = Math.max(1.5, Math.abs(y - baselineY));
        const r = Math.min(5, eachW * 0.4, h * 0.4);
        commands.push({
          kind: 'rect',
          x: bx,
          y: top,
          width: eachW,
          height: h,
          radius: val >= 0 ? [r, r, 1, 1] : [1, 1, r, r],
          fill: { gradientId: gradId },
        });
      }
    });
  }

  const cumulativeByX = new Map<number, number>();
  const curveSeries = prepared.filter((ps) => ps.renderType !== 'bar');

  curveSeries.forEach((ps, sIdx) => {
    const isStacked = Boolean(options.stacked) && ps.yAxis === 'left' && ps.renderType === 'area';
    const strokeW = ps.series.strokeWidth ?? (isSparkline ? 1.8 : 2.25);

    if (ps.renderType === 'area') {
      const gradColors = resolveAreaGradientColors(
        ps.color,
        ps.fillOverride,
        ps.series.fillOpacity ?? (chartTheme.mode === 'dark' ? 0.28 : 0.2),
        chartTheme.mode,
      );
      gradients.push({
        id: `area-grad-${sIdx}`,
        kind: 'linear',
        x1: 0,
        y1: plot.top,
        x2: 0,
        y2: plot.bottom,
        stops: [
          { offset: 0, color: gradColors.top },
          { offset: 1, color: gradColors.bottom },
        ],
      });
    }

    for (const run of ps.runs) {
      if (run.length === 0) continue;

      const hasBand =
        ps.series.showMinMaxBand !== false &&
        run.some((d) => d.point.min !== undefined && d.point.max !== undefined);
      if (hasBand && run.length >= 2) {
        const hiPts: ScreenPoint[] = run.map((d) => ({
          x: mapX(d.point.x),
          y: mapY(d.point.max ?? d.point.y ?? 0, ps.yAxis),
        }));
        const loPts: ScreenPoint[] = run.map((d) => ({
          x: mapX(d.point.x),
          y: mapY(d.point.min ?? d.point.y ?? 0, ps.yAxis),
        }));
        commands.push({
          kind: 'path',
          commands: buildAreaCommands(hiPts, plot.bottom, ps.curve, ps.tension, loPts),
          fill: withChartAlpha(
            ps.color,
            ps.series.bandOpacity ?? (chartTheme.mode === 'dark' ? 0.14 : 0.12),
          ),
        });
      }

      const screenTop: ScreenPoint[] = [];
      const screenBottom: ScreenPoint[] = [];
      for (const d of run) {
        const sx = mapX(d.point.x);
        const yVal = d.point.y ?? 0;
        if (isStacked) {
          const prev = cumulativeByX.get(d.point.x) ?? 0;
          const next = prev + yVal;
          cumulativeByX.set(d.point.x, next);
          screenTop.push({ x: sx, y: mapY(next, ps.yAxis) });
          screenBottom.push({ x: sx, y: mapY(prev, ps.yAxis) });
        } else {
          screenTop.push({ x: sx, y: mapY(yVal, ps.yAxis) });
        }
      }

      if (ps.renderType === 'scatter') {
        for (const pt of screenTop) {
          commands.push({
            kind: 'circle',
            cx: pt.x,
            cy: pt.y,
            r: 3.5,
            fill: ps.color,
            stroke: chartTheme.card,
            strokeWidth: 1.25,
          });
        }
        continue;
      }

      if (ps.renderType === 'area' && screenTop.length >= 2) {
        commands.push({
          kind: 'path',
          commands: buildAreaCommands(
            screenTop,
            plot.bottom,
            ps.curve,
            ps.tension,
            isStacked ? screenBottom : undefined,
          ),
          fill: { gradientId: `area-grad-${sIdx}` },
        });
      }

      if (screenTop.length >= 2) {
        commands.push({
          kind: 'path',
          commands: buildCurveCommands(screenTop, ps.curve, ps.tension),
          stroke: ps.color,
          strokeWidth: strokeW,
          dash: ps.series.dashed ? [5, 4] : undefined,
          lineCap: 'round',
          lineJoin: 'round',
        });
      } else if (screenTop.length === 1) {
        commands.push({
          kind: 'circle',
          cx: screenTop[0]!.x,
          cy: screenTop[0]!.y,
          r: 4,
          fill: ps.color,
        });
      }
    }

    if (!isSparkline) {
      if (ps.series.showPoints && ps.allPoints.length <= 42) {
        for (const d of ps.allPoints) {
          commands.push({
            kind: 'circle',
            cx: mapX(d.point.x),
            cy: mapY(d.point.y ?? 0, ps.yAxis),
            r: 2.8,
            fill: chartTheme.card,
            stroke: ps.color,
            strokeWidth: 1.8,
          });
        }
      } else if (options.decimation?.highlightKeyPoints && ps.allPoints.length >= 3) {
        for (const kp of identifyKeyPoints(ps.allPoints, options.decimation.maxKeyMarkers ?? 5)) {
          commands.push({
            kind: 'circle',
            cx: mapX(kp.point.x),
            cy: mapY(kp.point.y ?? 0, ps.yAxis),
            r: kp.keyKind === 'max' || kp.keyKind === 'min' ? 3.5 : 2.6,
            fill: chartTheme.card,
            stroke: ps.color,
            strokeWidth: 2,
          });
        }
      }

      if (ps.series.isLive && ps.allPoints.length > 0) {
        const last = ps.allPoints[ps.allPoints.length - 1]!;
        const lx = mapX(last.point.x);
        const ly = mapY(last.point.y ?? 0, ps.yAxis);
        commands.push(
          { kind: 'circle', cx: lx, cy: ly, r: 7.5, fill: withChartAlpha(ps.color, 0.22) },
          {
            kind: 'circle',
            cx: lx,
            cy: ly,
            r: 3.6,
            fill: ps.color,
            stroke: chartTheme.card,
            strokeWidth: 1.5,
          },
        );
      }
    }
  });

  commands.push({ kind: 'clip-pop' });

  const hitTargets = buildCartesianHitTargets({
    prepared,
    plot,
    inferredTime,
    xSpan,
    normX,
    mapX,
    mapY,
    options,
  });

  if (activeIndex !== null && hitTargets[activeIndex]) {
    const active = hitTargets[activeIndex]!.tooltip;
    if (active.crosshairX !== undefined) {
      commands.push({
        kind: 'line',
        x1: active.crosshairX,
        y1: plot.top,
        x2: active.crosshairX,
        y2: plot.bottom,
        stroke: chartTheme.crosshair,
        strokeWidth: 1,
        dash: [3, 3],
      });
    }
    for (const pt of active.highlightPoints ?? []) {
      commands.push(
        {
          kind: 'circle',
          cx: pt.x,
          cy: pt.y,
          r: (pt.radius ?? 4.5) + 4.5,
          fill: withChartAlpha(pt.color, 0.22),
        },
        {
          kind: 'circle',
          cx: pt.x,
          cy: pt.y,
          r: pt.radius ?? 4.5,
          fill: chartTheme.card,
          stroke: pt.color,
          strokeWidth: 2.5,
        },
      );
    }
  }

  return {
    width,
    height,
    plot,
    gradients,
    commands,
    hitTargets,
    legend,
    ariaSummary: `${visible.map((s) => s.name).join(', ')} chart with ${hitTargets.length} plotted points`,
  };
}
