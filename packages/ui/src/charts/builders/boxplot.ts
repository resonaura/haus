/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { pickSeriesColor, withChartAlpha, type ResolvedChartTheme } from '../core/palette.js';
import { computeBoxPlotStats, computeNiceScale, formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
} from '../core/scene.js';
import type { ChartBaseOptions, ChartBoxPlotItem } from '../core/types.js';

export function buildBoxPlotScene(
  items: readonly ChartBoxPlotItem[],
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  activeIndex: number | null,
): ChartScene {
  const computed = items
    .map((item, idx) => {
      const stats = computeBoxPlotStats(item);
      if (!stats) return null;
      return {
        item,
        stats,
        color: pickSeriesColor(item.color, idx, chartTheme, uiTheme),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const legend: ChartLegendEntry[] = computed.map((c) => ({
    id: c.item.id,
    label: c.item.label,
    color: c.color,
    valueText: formatChartNumber(c.stats.median, {
      precision: options.precision,
      unit: options.unit,
    }),
  }));

  if (computed.length === 0) {
    return {
      ...createEmptyScene(width, height, options.emptyMessage ?? 'No distribution data available'),
      legend,
    };
  }

  const padLeft = 48;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 28;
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

  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const { stats } of computed) {
    lo = Math.min(lo, stats.min, ...stats.outliers);
    hi = Math.max(hi, stats.max, ...stats.outliers);
  }
  const yScale = computeNiceScale(lo, hi, options.yAxis?.tickCount ?? 5, {
    fixedMin: options.yAxis?.min,
    fixedMax: options.yAxis?.max,
    padRatio: 0.08,
  });
  const mapY = (v: number) =>
    plot.bottom - ((v - yScale.min) / Math.max(1e-9, yScale.max - yScale.min)) * plotH;

  const commands: SceneDrawCommand[] = [];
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
      text: formatChartNumber(tick, { precision: options.precision, compact: true }),
      fill: chartTheme.textMuted,
      size: 10.5,
      mono: true,
      align: 'right',
      baseline: 'middle',
    });
  }

  const slotW = plotW / computed.length;
  const boxW = Math.max(16, Math.min(54, slotW * 0.48));
  const capW = boxW * 0.56;

  computed.forEach(({ item, stats, color }, idx) => {
    const cx = plot.left + idx * slotW + slotW / 2;
    const isActive = activeIndex === idx;
    const yMin = mapY(stats.min);
    const yQ1 = mapY(stats.q1);
    const yMed = mapY(stats.median);
    const yQ3 = mapY(stats.q3);
    const yMax = mapY(stats.max);
    const yMean = mapY(stats.mean);
    const dim = activeIndex !== null && !isActive ? 0.5 : 1;

    commands.push(
      {
        kind: 'line',
        x1: cx,
        y1: yMax,
        x2: cx,
        y2: yQ3,
        stroke: color,
        strokeWidth: 1.6,
        opacity: dim,
      },
      {
        kind: 'line',
        x1: cx,
        y1: yQ1,
        x2: cx,
        y2: yMin,
        stroke: color,
        strokeWidth: 1.6,
        opacity: dim,
      },
      {
        kind: 'line',
        x1: cx - capW / 2,
        y1: yMax,
        x2: cx + capW / 2,
        y2: yMax,
        stroke: color,
        strokeWidth: 1.8,
        lineCap: 'round',
        opacity: dim,
      },
      {
        kind: 'line',
        x1: cx - capW / 2,
        y1: yMin,
        x2: cx + capW / 2,
        y2: yMin,
        stroke: color,
        strokeWidth: 1.8,
        lineCap: 'round',
        opacity: dim,
      },
    );

    const boxTop = Math.min(yQ1, yQ3);
    const boxH = Math.max(4, Math.abs(yQ1 - yQ3));
    commands.push({
      kind: 'rect',
      x: cx - boxW / 2,
      y: boxTop,
      width: boxW,
      height: boxH,
      radius: Math.min(6, boxH * 0.35),
      fill: withChartAlpha(color, isActive ? 0.34 : 0.22),
      stroke: color,
      strokeWidth: isActive ? 2 : 1.6,
      opacity: dim,
    });

    commands.push(
      {
        kind: 'line',
        x1: cx - boxW / 2 + 1,
        y1: yMed,
        x2: cx + boxW / 2 - 1,
        y2: yMed,
        stroke: color,
        strokeWidth: 2.4,
        opacity: dim,
      },
      {
        kind: 'line',
        x1: cx - boxW / 2 + 2,
        y1: yMean,
        x2: cx + boxW / 2 - 2,
        y2: yMean,
        stroke: chartTheme.textPrimary,
        strokeWidth: 1.4,
        dash: [3, 2],
        opacity: dim * 0.78,
      },
    );

    for (const outVal of stats.outliers) {
      commands.push({
        kind: 'circle',
        cx,
        cy: mapY(outVal),
        r: 3,
        fill: chartTheme.card,
        stroke: color,
        strokeWidth: 1.6,
        opacity: dim,
      });
    }

    commands.push({
      kind: 'text',
      x: cx,
      y: plot.bottom + 14,
      text: item.label.length > 12 ? `${item.label.slice(0, 11)}…` : item.label,
      fill: isActive ? chartTheme.textPrimary : chartTheme.textMuted,
      size: 10.5,
      weight: isActive ? 600 : 400,
      align: 'center',
      baseline: 'middle',
    });

    const fmt = (v: number) =>
      formatChartNumber(v, { precision: options.precision, unit: options.unit });
    hitTargets.push({
      kind: 'column',
      x: cx,
      halfWidth: slotW / 2,
      tooltip: {
        key: `box-${item.id}`,
        title: item.label,
        subtitle: stats.outliers.length > 0 ? `${stats.outliers.length} outlier(s)` : undefined,
        anchorX: cx,
        anchorY: Math.max(plot.top, yMax),
        rows: [
          {
            label: 'Median',
            value: fmt(stats.median),
            color,
            active: true,
            secondary: `Mean ${fmt(stats.mean)}`,
          },
          {
            label: 'IQR (Q1–Q3)',
            value: `${formatChartNumber(stats.q1, { precision: options.precision })} – ${fmt(stats.q3)}`,
            color,
          },
          {
            label: 'Range',
            value: `${formatChartNumber(stats.min, { precision: options.precision })} – ${fmt(stats.max)}`,
            color: chartTheme.textMuted,
          },
        ],
      },
    });
  });

  return {
    width,
    height,
    plot,
    gradients: [],
    commands,
    hitTargets,
    legend,
    ariaSummary: `Box plot comparing ${computed.length} distributions`,
  };
}
