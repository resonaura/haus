/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { buildCurveCommands, type ScreenPoint } from '../core/curves.js';
import { resolveChartColor, withChartAlpha, type ResolvedChartTheme } from '../core/palette.js';
import { computeHistogramBins, computeNiceScale, formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
  type SceneGradient,
} from '../core/scene.js';
import type { ChartBaseOptions, ChartHistogramData } from '../core/types.js';

export function buildHistogramScene(
  data: ChartHistogramData,
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  activeIndex: number | null,
): ChartScene {
  const bins = computeHistogramBins(data);
  const color = resolveChartColor(data.color, uiTheme, chartTheme.palette[0] ?? chartTheme.accent);
  const legend: ChartLegendEntry[] = [
    { id: 'histogram', label: data.seriesName ?? 'Distribution', color },
  ];
  if (bins.length === 0) {
    return {
      ...createEmptyScene(width, height, options.emptyMessage ?? 'No observations for histogram'),
      legend,
    };
  }

  const padLeft = 44;
  const padRight = 16;
  const padTop = 14;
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

  const totalCount = bins.reduce((sum, b) => sum + b.count, 0);
  const maxCount = Math.max(...bins.map((b) => b.count), 1);
  const yScale = computeNiceScale(0, maxCount, options.yAxis?.tickCount ?? 4, {
    forceZero: true,
    padRatio: 0.08,
  });
  const mapY = (v: number) =>
    plot.bottom - ((v - yScale.min) / Math.max(1e-9, yScale.max - yScale.min)) * plotH;

  const gradients: SceneGradient[] = [
    {
      id: 'hist-grad',
      kind: 'linear',
      x1: 0,
      y1: plot.top,
      x2: 0,
      y2: plot.bottom,
      stops: [
        { offset: 0, color: withChartAlpha(color, 0.92) },
        { offset: 1, color: withChartAlpha(color, 0.52) },
      ],
    },
  ];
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
      text: formatChartNumber(tick, { precision: 0, compact: true }),
      fill: chartTheme.textMuted,
      size: 10.5,
      mono: true,
      align: 'right',
      baseline: 'middle',
    });
  }

  const binW = plotW / bins.length;
  const gap = binW > 14 ? 2 : 1;
  const densityPts: ScreenPoint[] = [];
  const labelStride = Math.max(1, Math.ceil(bins.length / Math.max(2, Math.floor(plotW / 68))));

  bins.forEach((bin, i) => {
    const x = plot.left + i * binW + gap / 2;
    const w = Math.max(2, binW - gap);
    const y = mapY(bin.count);
    const h = Math.max(1, plot.bottom - y);
    const isActive = activeIndex === i;
    const r = Math.min(5, w * 0.35, h * 0.45);

    commands.push({
      kind: 'rect',
      x,
      y,
      width: w,
      height: h,
      radius: [r, r, 1, 1],
      fill: { gradientId: 'hist-grad' },
      stroke: isActive ? color : withChartAlpha(color, 0.35),
      strokeWidth: isActive ? 1.5 : 0.75,
      opacity: activeIndex !== null && !isActive ? 0.55 : 1,
    });

    densityPts.push({ x: x + w / 2, y });

    if (i % labelStride === 0 || i === bins.length - 1) {
      commands.push({
        kind: 'text',
        x: x + w / 2,
        y: plot.bottom + 14,
        text: formatChartNumber((bin.start + bin.end) / 2, {
          precision: options.precision ?? 1,
          unit: data.unit ?? options.unit,
        }),
        fill: isActive ? chartTheme.textPrimary : chartTheme.textMuted,
        size: 10,
        mono: true,
        align: 'center',
        baseline: 'middle',
      });
    }

    const sharePct = totalCount > 0 ? (bin.count / totalCount) * 100 : 0;
    hitTargets.push({
      kind: 'rect',
      x,
      y: plot.top,
      width: w,
      height: plotH,
      tooltip: {
        key: `bin-${i}`,
        title: `${bin.label}${data.unit ? ` ${data.unit}` : ''}`,
        anchorX: x + w / 2,
        anchorY: y,
        rows: [
          {
            label: 'Frequency',
            value: `${bin.count}`,
            color,
            secondary: `${sharePct.toFixed(1)}% of ${totalCount}`,
          },
        ],
      },
    });
  });

  if (data.showDensityCurve !== false && densityPts.length >= 3) {
    commands.push({
      kind: 'path',
      commands: buildCurveCommands(densityPts, 'smooth', 0.55),
      stroke: color,
      strokeWidth: 2,
      lineCap: 'round',
      opacity: 0.9,
    });
  }

  return {
    width,
    height,
    plot,
    gradients,
    commands,
    hitTargets,
    legend,
    ariaSummary: `Histogram with ${bins.length} bins totaling ${totalCount} samples`,
  };
}
