/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { pickSeriesColor, withChartAlpha, type ResolvedChartTheme } from '../core/palette.js';
import { formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
} from '../core/scene.js';
import type { ChartBaseOptions, ChartRadarData } from '../core/types.js';

export function buildRadarScene(
  data: ChartRadarData,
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

  const axisCount = data.axes.length;
  if (axisCount < 3 || visible.length === 0) {
    return {
      ...createEmptyScene(
        width,
        height,
        options.emptyMessage ?? 'Radar chart requires at least 3 axes',
      ),
      legend,
    };
  }

  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.max(24, Math.min(width, height) / 2 - 40);
  const rings = Math.max(2, Math.min(6, data.rings ?? 4));
  const maxVal =
    data.max ??
    Math.max(1, ...visible.flatMap((v) => v.series.values.filter((n) => Number.isFinite(n))));

  const commands: SceneDrawCommand[] = [];
  const hitTargets: ChartHitTarget[] = [];

  const angleAt = (idx: number) => -Math.PI / 2 + (idx / axisCount) * Math.PI * 2;
  const pointAt = (axisIdx: number, ratio: number) => {
    const a = angleAt(axisIdx);
    const r = radius * Math.max(0, Math.min(1, ratio));
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
  };

  for (let ring = 1; ring <= rings; ring++) {
    const ratio = ring / rings;
    commands.push({
      kind: 'polygon',
      points: data.axes.map((_, i) => pointAt(i, ratio)),
      stroke: ring === rings ? chartTheme.axis : chartTheme.grid,
      strokeWidth: 1,
    });
  }

  for (let i = 0; i < axisCount; i++) {
    const end = pointAt(i, 1);
    commands.push({
      kind: 'line',
      x1: cx,
      y1: cy,
      x2: end.x,
      y2: end.y,
      stroke: chartTheme.grid,
      strokeWidth: 1,
    });
    const labelPt = pointAt(i, 1.24);
    const angle = angleAt(i);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    commands.push({
      kind: 'text',
      x: labelPt.x,
      y: labelPt.y,
      text: data.axes[i]!,
      fill: activeIndex === i ? chartTheme.textPrimary : chartTheme.textMuted,
      size: 10.5,
      weight: activeIndex === i ? 600 : 500,
      align: Math.abs(cos) < 0.25 ? 'center' : cos > 0 ? 'left' : 'right',
      baseline: sin < -0.6 ? 'bottom' : sin > 0.6 ? 'top' : 'middle',
    });
  }

  for (const { series, color } of visible) {
    const pts = data.axes.map((_, i) => pointAt(i, (series.values[i] ?? 0) / maxVal));
    commands.push({
      kind: 'polygon',
      points: pts,
      fill: withChartAlpha(color, series.fillOpacity ?? (chartTheme.mode === 'dark' ? 0.24 : 0.18)),
      stroke: color,
      strokeWidth: 2,
    });
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i]!;
      const isAxisActive = activeIndex === i;
      commands.push({
        kind: 'circle',
        cx: pt.x,
        cy: pt.y,
        r: isAxisActive ? 4.5 : 3,
        fill: chartTheme.card,
        stroke: color,
        strokeWidth: isAxisActive ? 2.4 : 1.8,
      });
    }
  }

  for (let i = 0; i < axisCount; i++) {
    const anchor = pointAt(
      i,
      Math.max(0.25, ...visible.map((v) => Math.min(1, (v.series.values[i] ?? 0) / maxVal))),
    );
    hitTargets.push({
      kind: 'point',
      cx: anchor.x,
      cy: anchor.y,
      radius: 18,
      tooltip: {
        key: `axis-${i}`,
        title: data.axes[i]!,
        anchorX: anchor.x,
        anchorY: anchor.y,
        rows: visible.map(({ series, color }) => ({
          label: series.name,
          value: formatChartNumber(series.values[i] ?? 0, {
            precision: options.precision,
            unit: data.unit ?? options.unit,
          }),
          color,
        })),
      },
    });
  }

  return {
    width,
    height,
    plot: {
      left: cx - radius,
      top: cy - radius,
      right: cx + radius,
      bottom: cy + radius,
      width: radius * 2,
      height: radius * 2,
    },
    gradients: [],
    commands,
    hitTargets,
    legend,
    ariaSummary: `Radar chart with ${axisCount} axes and ${visible.length} series`,
  };
}
