/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { resolveChartColor, withChartAlpha, type ResolvedChartTheme } from '../core/palette.js';
import { computeNiceScale, formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
} from '../core/scene.js';
import type { ChartBaseOptions, ChartWaterfallItem } from '../core/types.js';

export function buildWaterfallScene(
  items: readonly ChartWaterfallItem[],
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  activeIndex: number | null,
): ChartScene {
  if (items.length === 0) {
    return createEmptyScene(width, height, options.emptyMessage ?? 'No waterfall data available');
  }

  const padLeft = 48;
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

  let running = 0;
  let minVal = 0;
  let maxVal = 0;
  const computed = items.map((item) => {
    const isTotal = item.kind === 'total' || item.kind === 'subtotal';
    const start = isTotal ? 0 : running;
    const end = isTotal ? (item.value !== 0 ? item.value : running) : running + item.value;
    running = end;
    minVal = Math.min(minVal, start, end);
    maxVal = Math.max(maxVal, start, end);
    const defaultColor = isTotal
      ? chartTheme.accent
      : item.value >= 0
        ? chartTheme.positive
        : chartTheme.negative;
    return {
      item,
      start,
      end,
      delta: isTotal ? end : item.value,
      isTotal,
      color: resolveChartColor(item.color, uiTheme, defaultColor),
    };
  });

  const yScale = computeNiceScale(minVal, maxVal, options.yAxis?.tickCount ?? 5, {
    forceZero: true,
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
        stroke: tick === 0 ? chartTheme.axis : chartTheme.grid,
        strokeWidth: 1,
        dash: tick === 0 ? undefined : [2, 3],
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
  const barW = Math.max(8, Math.min(44, slotW * 0.62));

  computed.forEach((step, idx) => {
    const cx = plot.left + idx * slotW + slotW / 2;
    const x = cx - barW / 2;
    const yStart = mapY(step.start);
    const yEnd = mapY(step.end);
    const top = Math.min(yStart, yEnd);
    const h = Math.max(2, Math.abs(yEnd - yStart));
    const isActive = activeIndex === idx;
    const r = Math.min(6, barW * 0.25, h * 0.45);

    if (idx < computed.length - 1) {
      const nextCx = plot.left + (idx + 1) * slotW + slotW / 2;
      commands.push({
        kind: 'line',
        x1: x + barW,
        y1: yEnd,
        x2: nextCx - barW / 2,
        y2: yEnd,
        stroke: chartTheme.axis,
        strokeWidth: 1,
        dash: [2, 2],
      });
    }

    commands.push({
      kind: 'rect',
      x,
      y: top,
      width: barW,
      height: h,
      radius: r,
      fill: withChartAlpha(step.color, isActive ? 0.96 : 0.84),
      stroke: isActive ? step.color : undefined,
      strokeWidth: isActive ? 1.5 : undefined,
      opacity: activeIndex !== null && !isActive ? 0.56 : 1,
    });

    commands.push({
      kind: 'text',
      x: cx,
      y: plot.bottom + 14,
      text: step.item.label.length > 10 ? `${step.item.label.slice(0, 9)}…` : step.item.label,
      fill: isActive ? chartTheme.textPrimary : chartTheme.textMuted,
      size: 10.5,
      weight: isActive ? 600 : 400,
      align: 'center',
      baseline: 'middle',
    });

    const sign = !step.isTotal && step.delta > 0 ? '+' : '';
    hitTargets.push({
      kind: 'column',
      x: cx,
      halfWidth: slotW / 2,
      tooltip: {
        key: `wf-${step.item.id}`,
        title: step.item.label,
        subtitle: step.item.detail,
        anchorX: cx,
        anchorY: top,
        rows: [
          {
            label: step.isTotal ? 'Total' : 'Change',
            value: `${sign}${formatChartNumber(step.delta, { precision: options.precision, unit: options.unit })}`,
            color: step.color,
            secondary: `Balance: ${formatChartNumber(step.end, { precision: options.precision, unit: options.unit })}`,
          },
        ],
      },
    });
  });

  const legend: ChartLegendEntry[] = [
    { id: 'increase', label: 'Increase', color: chartTheme.positive },
    { id: 'decrease', label: 'Decrease', color: chartTheme.negative },
    { id: 'total', label: 'Total', color: chartTheme.accent },
  ];

  return {
    width,
    height,
    plot,
    gradients: [],
    commands,
    hitTargets,
    legend,
    ariaSummary: `Waterfall chart with ${items.length} steps`,
  };
}
