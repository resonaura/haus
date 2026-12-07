/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { pickSeriesColor, withChartAlpha, type ResolvedChartTheme } from '../core/palette.js';
import { computeNiceScale, formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
  type SceneGradient,
} from '../core/scene.js';
import type { ChartBarData, ChartBaseOptions, ChartTooltipRow } from '../core/types.js';

const MAX_BAR_CATEGORIES = 160;

interface BucketedBarView {
  readonly categories: readonly string[];
  readonly counts: readonly number[];
  readonly seriesValues: readonly (readonly (number | null)[])[];
}

function bucketBarCategories(
  categories: readonly string[],
  visible: readonly { readonly series: ChartBarData['series'][number] }[],
  maxBuckets: number,
): BucketedBarView {
  const n = categories.length;
  if (n <= maxBuckets) {
    return {
      categories,
      counts: Array.from({ length: n }, () => 1),
      seriesValues: visible.map(({ series }) => series.values),
    };
  }
  const bucketSize = Math.ceil(n / maxBuckets);
  const outCats: string[] = [];
  const outCounts: number[] = [];
  const outSeries: (number | null)[][] = visible.map(() => []);

  for (let start = 0; start < n; start += bucketSize) {
    const end = Math.min(n, start + bucketSize);
    const first = categories[start]!;
    const last = categories[end - 1]!;
    outCats.push(end - start > 1 && first !== last ? `${first}–${last}` : first);
    outCounts.push(end - start);

    for (let s = 0; s < visible.length; s++) {
      const vals = visible[s]!.series.values;
      let sum = 0;
      let hasFinite = false;
      for (let i = start; i < end; i++) {
        const v = vals[i];
        if (v !== null && v !== undefined && Number.isFinite(v)) {
          sum += v;
          hasFinite = true;
        }
      }
      outSeries[s]!.push(hasFinite ? sum : null);
    }
  }
  return { categories: outCats, counts: outCounts, seriesValues: outSeries };
}

export function buildBarScene(
  data: ChartBarData,
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  hiddenIds: ReadonlySet<string>,
  activeIndex: number | null,
): ChartScene {
  const legend: ChartLegendEntry[] = data.series.map((s, idx) => ({
    id: s.id,
    label: s.name,
    color: pickSeriesColor(s.color, idx, chartTheme, uiTheme),
    hidden: hiddenIds.has(s.id),
  }));
  const visible = data.series
    .map((s, idx) => ({ series: s, color: pickSeriesColor(s.color, idx, chartTheme, uiTheme) }))
    .filter((entry) => !hiddenIds.has(entry.series.id));

  if (data.categories.length === 0 || visible.length === 0) {
    return {
      ...createEmptyScene(width, height, options.emptyMessage ?? 'No bar data available'),
      legend,
    };
  }

  const horizontal = data.orientation === 'horizontal';
  const stacked = Boolean(data.stacked);
  const padLeft = horizontal ? 86 : options.yAxis?.show === false ? 14 : 46;
  const padRight = horizontal ? 24 : 16;
  const padTop = 14;
  const padBottom = options.xAxis?.show === false ? 12 : 28;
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

  const maxBuckets = Math.max(
    24,
    Math.min(MAX_BAR_CATEGORIES, Math.floor((horizontal ? plotH : plotW) / 4)),
  );
  const bucketed = bucketBarCategories(data.categories, visible, maxBuckets);
  const categories = bucketed.categories;

  let minVal = 0;
  let maxVal = 0;
  for (let c = 0; c < categories.length; c++) {
    if (stacked) {
      let pos = 0;
      let neg = 0;
      for (let sIdx = 0; sIdx < visible.length; sIdx++) {
        const v = bucketed.seriesValues[sIdx]![c];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        if (v >= 0) pos += v;
        else neg += v;
      }
      maxVal = Math.max(maxVal, pos);
      minVal = Math.min(minVal, neg);
    } else {
      for (let sIdx = 0; sIdx < visible.length; sIdx++) {
        const v = bucketed.seriesValues[sIdx]![c];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        maxVal = Math.max(maxVal, v);
        minVal = Math.min(minVal, v);
      }
    }
  }

  const valScale = computeNiceScale(minVal, maxVal, options.yAxis?.tickCount ?? 5, {
    forceZero: true,
    fixedMin: options.yAxis?.min,
    fixedMax: options.yAxis?.max,
    padRatio: 0.05,
  });
  const span = Math.max(1e-9, valScale.max - valScale.min);
  const mapVal = (v: number) =>
    horizontal
      ? plot.left + ((v - valScale.min) / span) * plotW
      : plot.bottom - ((v - valScale.min) / span) * plotH;

  const gradients: SceneGradient[] = [];
  const commands: SceneDrawCommand[] = [];
  const hitTargets: ChartHitTarget[] = [];

  visible.forEach(({ color }, sIdx) => {
    gradients.push({
      id: `bar-grad-${sIdx}`,
      kind: 'linear',
      x1: horizontal ? plot.left : 0,
      y1: horizontal ? 0 : plot.top,
      x2: horizontal ? plot.right : 0,
      y2: horizontal ? 0 : plot.bottom,
      stops: [
        { offset: 0, color: withChartAlpha(color, horizontal ? 0.78 : 0.96) },
        { offset: 1, color: withChartAlpha(color, horizontal ? 0.96 : 0.76) },
      ],
    });
  });

  for (const tick of valScale.ticks) {
    const pos = mapVal(tick);
    if (options.showGrid !== false) {
      commands.push({
        kind: 'line',
        x1: horizontal ? pos : plot.left,
        y1: horizontal ? plot.top : pos,
        x2: horizontal ? pos : plot.right,
        y2: horizontal ? plot.bottom : pos,
        stroke: tick === 0 ? chartTheme.axis : chartTheme.grid,
        strokeWidth: 1,
        dash: tick === 0 ? undefined : [2, 3],
      });
    }
    const label = (
      options.yAxis?.format ??
      ((v: number) => formatChartNumber(v, { precision: options.precision, compact: true }))
    )(tick);
    commands.push({
      kind: 'text',
      x: horizontal ? pos : plot.left - 8,
      y: horizontal ? plot.bottom + 14 : pos,
      text: label,
      fill: chartTheme.textMuted,
      size: 10.5,
      mono: true,
      align: horizontal ? 'center' : 'right',
      baseline: 'middle',
    });
  }

  const catCount = categories.length;
  const catStep = (horizontal ? plotH : plotW) / catCount;
  const maxCatsToLabel = Math.max(
    2,
    Math.floor((horizontal ? plotH : plotW) / (horizontal ? 22 : 52)),
  );
  const labelStride = Math.max(1, Math.ceil(catCount / maxCatsToLabel));
  const zeroPos = mapVal(0);
  const groupSpan = Math.max(4, catStep * 0.68);
  const barGap = visible.length > 1 && !stacked ? 3 : 0;
  const singleBarThickness = stacked
    ? Math.min(36, groupSpan)
    : Math.max(3, Math.min(28, (groupSpan - barGap * (visible.length - 1)) / visible.length));

  for (let c = 0; c < catCount; c++) {
    const catLabel = categories[c]!;
    const groupedCount = bucketed.counts[c] ?? 1;
    const slotStart = (horizontal ? plot.top : plot.left) + c * catStep;
    const slotCenter = slotStart + catStep / 2;
    const isActive = activeIndex === c;

    if (isActive) {
      commands.push({
        kind: 'rect',
        x: horizontal ? plot.left : slotStart + 2,
        y: horizontal ? slotStart + 2 : plot.top,
        width: horizontal ? plotW : Math.max(2, catStep - 4),
        height: horizontal ? Math.max(2, catStep - 4) : plotH,
        radius: 8,
        fill: withChartAlpha(chartTheme.textPrimary, chartTheme.mode === 'dark' ? 0.055 : 0.045),
      });
    }

    if (c % labelStride === 0 || c === catCount - 1) {
      commands.push({
        kind: 'text',
        x: horizontal ? plot.left - 8 : slotCenter,
        y: horizontal ? slotCenter : plot.bottom + 14,
        text: catLabel.length > 14 ? `${catLabel.slice(0, 13)}…` : catLabel,
        fill: isActive ? chartTheme.textPrimary : chartTheme.textMuted,
        size: 10.5,
        weight: isActive ? 600 : 400,
        align: horizontal ? 'right' : 'center',
        baseline: 'middle',
        maxWidth: horizontal ? padLeft - 14 : Math.max(40, catStep * labelStride - 4),
      });
    }

    let posAcc = 0;
    let negAcc = 0;
    const tooltipRows: ChartTooltipRow[] = [];
    let bestAnchorX = slotCenter;
    let bestAnchorY = plot.bottom;

    visible.forEach(({ series, color }, sIdx) => {
      const val = bucketed.seriesValues[sIdx]![c];
      if (val === null || val === undefined || !Number.isFinite(val)) return;
      const fromV = stacked ? (val >= 0 ? posAcc : negAcc) : 0;
      const toV = fromV + val;
      if (stacked) {
        if (val >= 0) posAcc = toV;
        else negAcc = toV;
      }

      const startCoord = mapVal(fromV);
      const endCoord = mapVal(toV);
      const baseR = series.radiusPx ?? data.barRadiusPx ?? 6;
      const offset = stacked
        ? slotCenter - singleBarThickness / 2
        : slotCenter -
          (singleBarThickness * visible.length + barGap * (visible.length - 1)) / 2 +
          sIdx * (singleBarThickness + barGap);

      let rx: number;
      let ry: number;
      let rw: number;
      let rh: number;
      let radii: [number, number, number, number];

      if (horizontal) {
        rx = Math.min(startCoord, endCoord);
        rw = Math.max(2, Math.abs(endCoord - startCoord));
        ry = offset;
        rh = singleBarThickness;
        const r = Math.min(baseR, rh * 0.45, rw * 0.45);
        radii = val >= 0 ? [1.5, r, r, 1.5] : [r, 1.5, 1.5, r];
        if (rx + rw > bestAnchorX || sIdx === 0) {
          bestAnchorX = rx + rw;
          bestAnchorY = slotCenter;
        }
      } else {
        rx = offset;
        rw = singleBarThickness;
        ry = Math.min(startCoord, endCoord);
        rh = Math.max(2, Math.abs(endCoord - startCoord));
        const r = Math.min(baseR, rw * 0.45, rh * 0.45);
        const capTop = !stacked || sIdx === visible.length - 1;
        radii =
          val >= 0
            ? [capTop ? r : 1.5, capTop ? r : 1.5, 1.5, 1.5]
            : [1.5, 1.5, capTop ? r : 1.5, capTop ? r : 1.5];
        if (ry < bestAnchorY) bestAnchorY = ry;
      }

      commands.push({
        kind: 'rect',
        x: rx,
        y: ry,
        width: rw,
        height: rh,
        radius: radii,
        fill: { gradientId: `bar-grad-${sIdx}` },
        stroke: isActive ? withChartAlpha(color, 0.9) : undefined,
        strokeWidth: isActive ? 1.25 : undefined,
        opacity: activeIndex !== null && !isActive ? 0.58 : 1,
      });

      tooltipRows.push({
        label: series.name,
        value: formatChartNumber(val, {
          precision: options.precision,
          unit: series.unit ?? options.unit,
        }),
        color,
      });
    });

    if (tooltipRows.length > 0) {
      const subtitle = groupedCount > 1 ? `Sum of ${groupedCount} categories` : undefined;
      hitTargets.push(
        horizontal
          ? {
              kind: 'rect',
              x: plot.left,
              y: slotStart,
              width: plotW,
              height: catStep,
              tooltip: {
                key: `bar-${c}`,
                title: catLabel,
                subtitle,
                anchorX: Math.min(plot.right, bestAnchorX),
                anchorY: slotCenter,
                rows: tooltipRows,
              },
            }
          : {
              kind: 'column',
              x: slotCenter,
              halfWidth: catStep / 2,
              tooltip: {
                key: `bar-${c}`,
                title: catLabel,
                subtitle,
                anchorX: slotCenter,
                anchorY: Math.max(plot.top, bestAnchorY),
                rows: tooltipRows,
              },
            },
      );
    }
  }

  if (valScale.min < 0 && valScale.max > 0) {
    commands.push({
      kind: 'line',
      x1: horizontal ? zeroPos : plot.left,
      y1: horizontal ? plot.top : zeroPos,
      x2: horizontal ? zeroPos : plot.right,
      y2: horizontal ? plot.bottom : zeroPos,
      stroke: chartTheme.axis,
      strokeWidth: 1.25,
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
    ariaSummary: `Bar chart with ${catCount} categories across ${visible.length} series`,
  };
}
