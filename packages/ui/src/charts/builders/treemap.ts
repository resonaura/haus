/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import {
  contrastInkForFill,
  pickSeriesColor,
  withChartAlpha,
  type ResolvedChartTheme,
} from '../core/palette.js';
import { computeTreemapLayout, formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
} from '../core/scene.js';
import type { ChartBaseOptions, ChartTreemapItem } from '../core/types.js';

const MAX_TREEMAP_ITEMS = 48;

function compactTreemapItems(items: readonly ChartTreemapItem[]): readonly ChartTreemapItem[] {
  const positive = items.filter((item) => Number.isFinite(item.value) && item.value > 0);
  if (positive.length <= MAX_TREEMAP_ITEMS) return positive;
  const sorted = [...positive].sort((a, b) => b.value - a.value);
  const head = sorted.slice(0, MAX_TREEMAP_ITEMS - 1);
  let tailSum = 0;
  let tailCount = 0;
  for (let i = MAX_TREEMAP_ITEMS - 1; i < sorted.length; i++) {
    tailSum += sorted[i]!.value;
    tailCount++;
  }
  return [
    ...head,
    {
      id: '__treemap_other__',
      label: `Other (${tailCount})`,
      value: tailSum,
      color: 'neutral',
      detail: `Aggregated ${tailCount} smaller items`,
    },
  ];
}

export function buildTreemapScene(
  items: readonly ChartTreemapItem[],
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  activeIndex: number | null,
): ChartScene {
  const pad = 6;
  const plotW = Math.max(24, width - pad * 2);
  const plotH = Math.max(24, height - pad * 2);
  const rects = computeTreemapLayout(compactTreemapItems(items), pad, pad, plotW, plotH);

  const legend: ChartLegendEntry[] = rects.map((rect) => ({
    id: rect.item.id,
    label: rect.item.label,
    color: pickSeriesColor(rect.item.color, rect.index, chartTheme, uiTheme),
    valueText: formatChartNumber(rect.item.value, {
      precision: options.precision,
      unit: options.unit,
    }),
  }));

  if (rects.length === 0) {
    return {
      ...createEmptyScene(
        width,
        height,
        options.emptyMessage ?? 'No proportional data for treemap',
      ),
      legend,
    };
  }

  const gap = 3;
  const commands: SceneDrawCommand[] = [];
  const hitTargets: ChartHitTarget[] = [];

  rects.forEach((rect, i) => {
    const color = pickSeriesColor(rect.item.color, rect.index, chartTheme, uiTheme);
    const isActive = activeIndex === i;
    const x = rect.x + gap / 2;
    const y = rect.y + gap / 2;
    const w = Math.max(2, rect.width - gap);
    const h = Math.max(2, rect.height - gap);
    const radius = Math.min(10, w * 0.25, h * 0.25);
    const fillAlpha = isActive ? 0.96 : chartTheme.mode === 'dark' ? 0.82 : 0.86;
    const fill = withChartAlpha(color, fillAlpha);
    const ink = contrastInkForFill(fill, chartTheme.mode);

    commands.push({
      kind: 'rect',
      x,
      y,
      width: w,
      height: h,
      radius,
      fill,
      stroke: isActive ? chartTheme.textPrimary : withChartAlpha(chartTheme.card, 0.35),
      strokeWidth: isActive ? 1.8 : 0.75,
      opacity: activeIndex !== null && !isActive ? 0.56 : 1,
    });

    if (w >= 54 && h >= 28) {
      commands.push({
        kind: 'text',
        x: x + 10,
        y: y + 14,
        text: rect.item.label,
        fill: ink,
        size: 11.5,
        weight: 600,
        align: 'left',
        baseline: 'middle',
        maxWidth: w - 18,
      });
    }
    if (w >= 54 && h >= 46) {
      commands.push({
        kind: 'text',
        x: x + 10,
        y: y + 30,
        text: `${formatChartNumber(rect.item.value, { precision: options.precision, unit: options.unit })} · ${Math.round(rect.share * 100)}%`,
        fill: withChartAlpha(ink, 0.82),
        size: 10.5,
        mono: true,
        align: 'left',
        baseline: 'middle',
        maxWidth: w - 18,
      });
    }

    hitTargets.push({
      kind: 'rect',
      x,
      y,
      width: w,
      height: h,
      tooltip: {
        key: `tree-${rect.item.id}`,
        title: rect.item.label,
        subtitle: rect.item.group ?? rect.item.detail,
        anchorX: x + w / 2,
        anchorY: y + Math.min(16, h / 2),
        rows: [
          {
            label: 'Share',
            value: formatChartNumber(rect.item.value, {
              precision: options.precision,
              unit: options.unit,
            }),
            color,
            secondary: `${(rect.share * 100).toFixed(1)}%`,
          },
        ],
      },
    });
  });

  return {
    width,
    height,
    plot: {
      left: pad,
      top: pad,
      right: pad + plotW,
      bottom: pad + plotH,
      width: plotW,
      height: plotH,
    },
    gradients: [],
    commands,
    hitTargets,
    legend,
    ariaSummary: `Treemap with ${rects.length} proportional tiles`,
  };
}
