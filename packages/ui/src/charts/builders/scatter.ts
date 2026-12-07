/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import {
  pickSeriesColor,
  resolveChartColor,
  withChartAlpha,
  type ResolvedChartTheme,
} from '../core/palette.js';
import { computeNiceScale, formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
  type SceneGradient,
} from '../core/scene.js';
import {
  binScatterPoints,
  summarizeScatterPoints,
  type PlottedScatterPoint,
} from '../core/stats.js';
import type { ChartBaseOptions, ChartScatterSeries } from '../core/types.js';

const MAX_SCATTER_DRAW_POINTS = 600;

export function buildScatterOrBubbleScene(
  kind: 'scatter' | 'bubble',
  seriesList: readonly ChartScatterSeries[],
  options: ChartBaseOptions & { readonly zUnit?: string; readonly zLabel?: string },
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  hiddenIds: ReadonlySet<string>,
  activeIndex: number | null,
): ChartScene {
  const legend: ChartLegendEntry[] = seriesList.map((s, idx) => ({
    id: s.id,
    label: s.name,
    color: pickSeriesColor(s.color, idx, chartTheme, uiTheme),
    hidden: hiddenIds.has(s.id),
  }));

  const visible = seriesList
    .map((s, idx) => ({ series: s, color: pickSeriesColor(s.color, idx, chartTheme, uiTheme) }))
    .filter((entry) => !hiddenIds.has(entry.series.id) && entry.series.points.length > 0);

  if (visible.length === 0) {
    return {
      ...createEmptyScene(
        width,
        height,
        options.emptyMessage ?? `No ${kind} observations available`,
      ),
      legend,
    };
  }

  const padLeft = 48;
  const padRight = 18;
  const padTop = 16;
  const padBottom = 30;
  const plotW = Math.max(24, width - padLeft - padRight);
  const plotH = Math.max(20, height - padTop - padBottom);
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
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let totalPoints = 0;

  const summaries = visible.map(({ series }) => {
    totalPoints += series.points.length;
    const sum = summarizeScatterPoints(series.points, Boolean(series.showTrendline));
    if (sum.minX < minX) minX = sum.minX;
    if (sum.maxX > maxX) maxX = sum.maxX;
    if (sum.minY < minY) minY = sum.minY;
    if (sum.maxY > maxY) maxY = sum.maxY;
    if (sum.minZ < minZ) minZ = sum.minZ;
    if (sum.maxZ > maxZ) maxZ = sum.maxZ;
    return sum;
  });

  const xScale = computeNiceScale(minX, maxX, options.xAxis?.tickCount ?? 5, {
    fixedMin: options.xAxis?.min,
    fixedMax: options.xAxis?.max,
    padRatio: kind === 'bubble' ? 0.14 : 0.08,
  });
  const yScale = computeNiceScale(minY, maxY, options.yAxis?.tickCount ?? 5, {
    fixedMin: options.yAxis?.min,
    fixedMax: options.yAxis?.max,
    padRatio: kind === 'bubble' ? 0.14 : 0.08,
  });

  const mapX = (v: number) =>
    plot.left + ((v - xScale.min) / Math.max(1e-9, xScale.max - xScale.min)) * plotW;
  const mapY = (v: number) =>
    plot.bottom - ((v - yScale.min) / Math.max(1e-9, yScale.max - yScale.min)) * plotH;

  const commands: SceneDrawCommand[] = [];
  const gradients: SceneGradient[] = [];
  const hitTargets: ChartHitTarget[] = [];

  for (const tick of yScale.ticks) {
    const y = mapY(tick);
    if (options.showGrid !== false) {
      commands.push({
        kind: 'line',
        x1: plot.left,
        y1: y,
        x2: plot.right,
        y2: y,
        stroke: chartTheme.grid,
        strokeWidth: 1,
        dash: [2, 3],
      });
    }
    commands.push({
      kind: 'text',
      x: plot.left - 8,
      y,
      text: formatChartNumber(tick, { precision: options.yAxis?.precision, compact: true }),
      fill: chartTheme.textMuted,
      size: 10.5,
      mono: true,
      align: 'right',
      baseline: 'middle',
    });
  }
  for (const tick of xScale.ticks) {
    const x = mapX(tick);
    if (options.showGrid !== false) {
      commands.push({
        kind: 'line',
        x1: x,
        y1: plot.top,
        x2: x,
        y2: plot.bottom,
        stroke: chartTheme.grid,
        strokeWidth: 1,
        dash: [2, 3],
      });
    }
    commands.push({
      kind: 'text',
      x,
      y: plot.bottom + 14,
      text: formatChartNumber(tick, { precision: options.xAxis?.precision, compact: true }),
      fill: chartTheme.textMuted,
      size: 10.5,
      mono: true,
      align: 'center',
      baseline: 'middle',
    });
  }

  commands.push({
    kind: 'clip-rect',
    x: plot.left - 2,
    y: plot.top - 2,
    width: plotW + 4,
    height: plotH + 4,
  });

  visible.forEach(({ series, color }, sIdx) => {
    if (!series.showTrendline) return;
    const reg = summaries[sIdx]?.regression;
    if (!reg) return;
    commands.push({
      kind: 'line',
      x1: mapX(xScale.min),
      y1: mapY(reg.slope * xScale.min + reg.intercept),
      x2: mapX(xScale.max),
      y2: mapY(reg.slope * xScale.max + reg.intercept),
      stroke: withChartAlpha(color, 0.65),
      strokeWidth: 1.5,
      dash: [5, 4],
    });
  });

  const maxBubbleR = Math.max(10, Math.min(28, Math.min(plotW, plotH) * 0.13));
  const minBubbleR = 5;
  const zSpan = Number.isFinite(maxZ - minZ) && maxZ > minZ ? maxZ - minZ : 1;
  const shouldBin = totalPoints > MAX_SCATTER_DRAW_POINTS;
  const perSeriesBudget = Math.max(80, Math.floor(MAX_SCATTER_DRAW_POINTS / visible.length));
  const gridAspect = Math.max(0.5, Math.min(3, plotW / Math.max(20, plotH)));
  const gridRows = Math.max(12, Math.min(32, Math.round(Math.sqrt(perSeriesBudget / gridAspect))));
  const gridCols = Math.max(16, Math.min(48, Math.round(gridRows * gridAspect)));

  let hitIdx = 0;
  for (const { series, color } of visible) {
    const plotted: readonly PlottedScatterPoint[] = shouldBin
      ? binScatterPoints(
          series.points,
          xScale.min,
          xScale.max,
          yScale.min,
          yScale.max,
          gridCols,
          gridRows,
        )
      : series.points.map((pt) => ({
          x: pt.x,
          y: pt.y,
          z: pt.z,
          label: pt.label,
          color: pt.color,
          count: 1,
        }));

    for (let pIdx = 0; pIdx < plotted.length; pIdx++) {
      const pt = plotted[pIdx]!;
      const cx = mapX(pt.x);
      const cy = mapY(pt.y);
      const ptColor = pt.color ? resolveChartColor(pt.color, uiTheme, color) : color;
      const baseR =
        kind === 'bubble'
          ? minBubbleR +
            Math.sqrt(Math.max(0, ((pt.z ?? minZ) - minZ) / zSpan)) * (maxBubbleR - minBubbleR)
          : (series.pointRadius ?? 4.5);
      const r = pt.count > 1 ? Math.min(baseR + 4, baseR + Math.log2(pt.count) * 0.95) : baseR;
      const isActive = activeIndex === hitIdx;

      if (kind === 'bubble') {
        const gradId = `bubble-${hitIdx}`;
        gradients.push({
          id: gradId,
          kind: 'radial',
          cx: cx - r * 0.28,
          cy: cy - r * 0.28,
          r: r * 1.15,
          stops: [
            { offset: 0, color: withChartAlpha(ptColor, isActive ? 0.72 : 0.52) },
            { offset: 1, color: withChartAlpha(ptColor, isActive ? 0.34 : 0.22) },
          ],
        });
        commands.push({
          kind: 'circle',
          cx,
          cy,
          r: isActive ? r + 2 : r,
          fill: { gradientId: gradId },
          stroke: withChartAlpha(ptColor, isActive ? 1 : 0.82),
          strokeWidth: isActive ? 2 : 1.35,
          opacity: activeIndex !== null && !isActive ? 0.45 : 1,
        });
      } else {
        if (isActive) {
          commands.push({
            kind: 'circle',
            cx,
            cy,
            r: r + 5,
            fill: withChartAlpha(ptColor, 0.22),
          });
        }
        commands.push({
          kind: 'circle',
          cx,
          cy,
          r: isActive ? r + 1.5 : r,
          fill: withChartAlpha(ptColor, isActive ? 1 : 0.86),
          stroke: isActive ? chartTheme.card : withChartAlpha(ptColor, 0.95),
          strokeWidth: isActive ? 2 : 1,
          opacity: activeIndex !== null && !isActive ? 0.42 : 1,
        });
      }

      const rows = [
        {
          label: options.xAxis?.label ?? 'X',
          value: formatChartNumber(pt.x, {
            precision: options.xAxis?.precision ?? options.precision,
            unit: options.xAxis?.unit,
          }),
          color: ptColor,
        },
        {
          label: options.yAxis?.label ?? 'Y',
          value: formatChartNumber(pt.y, {
            precision: options.yAxis?.precision ?? options.precision,
            unit: options.yAxis?.unit ?? options.unit,
          }),
          color: ptColor,
        },
        ...(kind === 'bubble' && pt.z !== undefined
          ? [
              {
                label: options.zLabel ?? 'Size',
                value: formatChartNumber(pt.z, {
                  precision: options.precision,
                  unit: options.zUnit,
                }),
                color: ptColor,
              },
            ]
          : []),
        ...(pt.count > 1
          ? [{ label: 'Clustered', value: `${pt.count} points`, color: chartTheme.textMuted }]
          : []),
      ];

      hitTargets.push({
        kind: 'point',
        cx,
        cy,
        radius: r,
        tooltip: {
          key: `pt-${series.id}-${pIdx}`,
          title: pt.label ?? series.name,
          subtitle:
            pt.count > 1 ? `Spatial cluster (${pt.count} pts)` : pt.label ? series.name : undefined,
          anchorX: cx,
          anchorY: cy - r,
          rows,
        },
      });
      hitIdx++;
    }
  }

  commands.push({ kind: 'clip-pop' });

  return {
    width,
    height,
    plot,
    gradients,
    commands,
    hitTargets,
    legend,
    ariaSummary: `${kind === 'bubble' ? 'Bubble' : 'Scatter'} chart with ${totalPoints} points`,
  };
}
