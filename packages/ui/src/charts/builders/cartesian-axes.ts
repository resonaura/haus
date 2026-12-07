/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import type { DecimatedPoint } from '../core/decimate.js';
import { resolveChartColor, withChartAlpha, type ResolvedChartTheme } from '../core/palette.js';
import {
  computeNiceScale,
  computeTimeTicks,
  formatAxisTime,
  formatChartNumber,
  formatTooltipTime,
  type NiceScale,
} from '../core/scales.js';
import type { ChartHitTarget, ChartPlotBounds, SceneDrawCommand } from '../core/scene.js';
import type {
  ChartBaseOptions,
  ChartCartesianSeries,
  ChartCurveType,
  ChartTooltipRow,
} from '../core/types.js';

export interface PreparedCartesianSeries {
  readonly series: ChartCartesianSeries;
  readonly renderType: 'line' | 'area' | 'bar' | 'scatter';
  readonly color: string;
  readonly fillOverride?: string;
  readonly runs: readonly (readonly DecimatedPoint[])[];
  readonly allPoints: readonly DecimatedPoint[];
  readonly curve: ChartCurveType;
  readonly tension: number;
  readonly yAxis: 'left' | 'right';
}

export function computeCartesianYScale(
  prepared: readonly PreparedCartesianSeries[],
  axis: 'left' | 'right',
  options: ChartBaseOptions & { readonly stacked?: boolean },
  plotH: number,
  isSparkline: boolean,
): NiceScale {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  const isStacked = Boolean(options.stacked) && axis === 'left';

  if (isStacked) {
    const stackSums = new Map<number, number>();
    for (const ps of prepared) {
      if (ps.yAxis !== axis) continue;
      for (const entry of ps.allPoints) {
        const y = entry.point.y ?? 0;
        const prev = stackSums.get(entry.point.x) ?? 0;
        const next = prev + y;
        stackSums.set(entry.point.x, next);
        lo = Math.min(lo, prev, next);
        hi = Math.max(hi, prev, next);
      }
    }
  } else {
    for (const ps of prepared) {
      if (ps.yAxis !== axis) continue;
      for (const entry of ps.allPoints) {
        const p = entry.point;
        if (p.y !== null) {
          lo = Math.min(lo, p.y);
          hi = Math.max(hi, p.y);
        }
        if (ps.series.showMinMaxBand !== false) {
          if (p.min !== undefined && Number.isFinite(p.min)) lo = Math.min(lo, p.min);
          if (p.max !== undefined && Number.isFinite(p.max)) hi = Math.max(hi, p.max);
        }
      }
    }
  }

  if (axis === 'left') {
    for (const ann of options.annotations ?? []) {
      if (ann.axis === 'y') {
        lo = Math.min(lo, ann.value);
        hi = Math.max(hi, ann.value);
        if (ann.valueEnd !== undefined) {
          lo = Math.min(lo, ann.valueEnd);
          hi = Math.max(hi, ann.valueEnd);
        }
      }
    }
  }

  const axisCfg = axis === 'left' ? options.yAxis : options.rightYAxis;
  const hasBars = prepared.some((ps) => ps.yAxis === axis && ps.renderType === 'bar');
  return computeNiceScale(lo, hi, axisCfg?.tickCount ?? (plotH < 130 ? 3 : 5), {
    forceZero: hasBars || isStacked,
    fixedMin: axisCfg?.min,
    fixedMax: axisCfg?.max,
    padRatio: isSparkline ? 0.08 : 0.06,
  });
}

export function pushCartesianAxesAndGuides(
  commands: SceneDrawCommand[],
  params: {
    readonly plot: ChartPlotBounds;
    readonly leftScale: NiceScale;
    readonly rightScale: NiceScale;
    readonly hasRightAxis: boolean;
    readonly showXAxis: boolean;
    readonly showYAxis: boolean;
    readonly isSparkline: boolean;
    readonly inferredTime: boolean;
    readonly xMin: number;
    readonly xMax: number;
    readonly xSpan: number;
    readonly mapX: (x: number) => number;
    readonly mapY: (y: number, axis?: 'left' | 'right') => number;
    readonly options: ChartBaseOptions;
    readonly chartTheme: ResolvedChartTheme;
  },
): void {
  const { plot, leftScale, rightScale, mapX, mapY, options, chartTheme } = params;

  if (!params.isSparkline && options.showGrid !== false && options.yAxis?.grid !== false) {
    for (const tick of leftScale.ticks) {
      const y = mapY(tick, 'left');
      if (y < plot.top - 1 || y > plot.bottom + 1) continue;
      commands.push({
        kind: 'line',
        x1: plot.left,
        y1: y,
        x2: plot.right,
        y2: y,
        stroke: tick === 0 && leftScale.min < 0 ? chartTheme.axis : chartTheme.grid,
        strokeWidth: 1,
        dash: tick === 0 && leftScale.min < 0 ? undefined : [2, 3],
      });
    }
  }

  if (params.showYAxis) {
    const fmt =
      options.yAxis?.format ??
      ((v: number) =>
        formatChartNumber(v, {
          precision: options.yAxis?.precision ?? options.precision,
          compact: true,
        }));
    for (const tick of leftScale.ticks) {
      const y = mapY(tick, 'left');
      if (y < plot.top - 4 || y > plot.bottom + 4) continue;
      commands.push({
        kind: 'text',
        x: plot.left - 8,
        y,
        text: fmt(tick),
        fill: chartTheme.textMuted,
        size: 10.5,
        mono: true,
        align: 'right',
        baseline: 'middle',
      });
    }
  }

  if (params.hasRightAxis && options.rightYAxis?.show !== false) {
    const fmtR =
      options.rightYAxis?.format ??
      ((v: number) =>
        formatChartNumber(v, {
          precision: options.rightYAxis?.precision ?? options.precision,
          compact: true,
        }));
    for (const tick of rightScale.ticks) {
      const y = mapY(tick, 'right');
      if (y < plot.top - 4 || y > plot.bottom + 4) continue;
      commands.push({
        kind: 'text',
        x: plot.right + 8,
        y,
        text: fmtR(tick),
        fill: chartTheme.textMuted,
        size: 10.5,
        mono: true,
        align: 'left',
        baseline: 'middle',
      });
    }
  }

  if (params.showXAxis) {
    const maxXTicks = Math.max(2, Math.min(7, Math.floor(plot.width / 86)));
    const xTicks = params.inferredTime
      ? computeTimeTicks(params.xMin, params.xMax, options.xAxis?.tickCount ?? maxXTicks)
      : computeNiceScale(params.xMin, params.xMax, options.xAxis?.tickCount ?? maxXTicks).ticks;
    for (let i = 0; i < xTicks.length; i++) {
      const tick = xTicks[i]!;
      const x = mapX(tick);
      if (x < plot.left - 2 || x > plot.right + 2) continue;
      const text = params.inferredTime
        ? (options.xAxis?.formatTimestamp ?? formatAxisTime)(tick, params.xSpan)
        : (options.xAxis?.format ?? ((v: number) => formatChartNumber(v, { compact: true })))(tick);
      commands.push({
        kind: 'text',
        x,
        y: plot.bottom + 14,
        text,
        fill: chartTheme.textMuted,
        size: 10.5,
        mono: true,
        align: i === 0 ? 'left' : i === xTicks.length - 1 ? 'right' : 'center',
        baseline: 'middle',
      });
    }
  }
}

export function pushCartesianOverlays(
  commands: SceneDrawCommand[],
  params: {
    readonly plot: ChartPlotBounds;
    readonly normX: (raw: number) => number;
    readonly mapX: (x: number) => number;
    readonly mapY: (y: number, axis?: 'left' | 'right') => number;
    readonly options: ChartBaseOptions;
    readonly chartTheme: ResolvedChartTheme;
    readonly uiTheme: UiTheme;
  },
): void {
  const { plot, normX, mapX, mapY, options, chartTheme, uiTheme } = params;

  for (const span of options.spans ?? []) {
    const sx1 = Math.max(plot.left, mapX(normX(span.from)));
    const sx2 = Math.min(plot.right, mapX(normX(span.to)));
    if (sx2 <= sx1) continue;
    const spanColor = resolveChartColor(span.color, uiTheme, chartTheme.accent);
    commands.push({
      kind: 'rect',
      x: sx1,
      y: plot.top,
      width: sx2 - sx1,
      height: plot.height,
      fill: withChartAlpha(spanColor, span.opacity ?? (chartTheme.mode === 'dark' ? 0.16 : 0.14)),
    });
  }

  for (const ann of options.annotations ?? []) {
    const annColor = resolveChartColor(ann.color, uiTheme, chartTheme.warning);
    if (ann.axis === 'y') {
      const y1 = mapY(ann.value, 'left');
      if (ann.valueEnd !== undefined) {
        const y2 = mapY(ann.valueEnd, 'left');
        commands.push({
          kind: 'rect',
          x: plot.left,
          y: Math.min(y1, y2),
          width: plot.width,
          height: Math.max(1, Math.abs(y2 - y1)),
          fill: withChartAlpha(annColor, ann.fillOpacity ?? 0.1),
        });
      }
      commands.push({
        kind: 'line',
        x1: plot.left,
        y1,
        x2: plot.right,
        y2: y1,
        stroke: withChartAlpha(annColor, 0.72),
        strokeWidth: 1.25,
        dash: ann.dashed === false ? undefined : [4, 4],
      });
      if (ann.label) {
        commands.push({
          kind: 'text',
          x: plot.right - 4,
          y: Math.max(plot.top + 10, y1 - 6),
          text: ann.label,
          fill: annColor,
          size: 10,
          weight: 600,
          align: 'right',
          baseline: 'bottom',
        });
      }
    } else {
      const x1 = mapX(normX(ann.value));
      commands.push({
        kind: 'line',
        x1,
        y1: plot.top,
        x2: x1,
        y2: plot.bottom,
        stroke: withChartAlpha(annColor, 0.65),
        strokeWidth: 1.25,
        dash: ann.dashed === false ? undefined : [4, 4],
      });
    }
  }
}

export function buildCartesianHitTargets(params: {
  readonly prepared: readonly PreparedCartesianSeries[];
  readonly plot: ChartPlotBounds;
  readonly inferredTime: boolean;
  readonly xSpan: number;
  readonly normX: (raw: number) => number;
  readonly mapX: (x: number) => number;
  readonly mapY: (y: number, axis?: 'left' | 'right') => number;
  readonly options: ChartBaseOptions;
}): ChartHitTarget[] {
  const { prepared, plot, inferredTime, xSpan, normX, mapX, mapY, options } = params;
  const xBuckets = new Map<number, number>();
  for (const ps of prepared) {
    for (const d of ps.allPoints) {
      const key = Math.round(mapX(d.point.x) * 2);
      if (!xBuckets.has(key)) xBuckets.set(key, d.point.x);
    }
  }
  const sortedXs = [...xBuckets.values()].sort((a, b) => a - b);
  const hitTargets: ChartHitTarget[] = [];

  for (let i = 0; i < sortedXs.length; i++) {
    const xVal = sortedXs[i]!;
    const sx = mapX(xVal);
    const rows: ChartTooltipRow[] = [];
    const highlights: { x: number; y: number; color: string; radius: number }[] = [];
    let anchorY = plot.bottom;

    for (const ps of prepared) {
      if (ps.allPoints.length === 0) continue;
      let lo = 0;
      let hi = ps.allPoints.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (ps.allPoints[mid]!.point.x < xVal) lo = mid + 1;
        else hi = mid;
      }
      let best = ps.allPoints[lo]!;
      if (lo > 0) {
        const prev = ps.allPoints[lo - 1]!;
        if (Math.abs(prev.point.x - xVal) < Math.abs(best.point.x - xVal)) best = prev;
      }
      if (best.point.y === null) continue;
      const py = mapY(best.point.y, ps.yAxis);
      const unit = ps.series.unit ?? options.unit;
      const bandText =
        best.point.min !== undefined && best.point.max !== undefined
          ? `${formatChartNumber(best.point.min, { precision: options.precision })} – ${formatChartNumber(best.point.max, { precision: options.precision, unit })}`
          : best.point.meta;
      rows.push({
        label: ps.series.name,
        value: formatChartNumber(best.point.y, { precision: options.precision, unit }),
        color: ps.color,
        secondary: bandText,
      });
      highlights.push({ x: mapX(best.point.x), y: py, color: ps.color, radius: 4.5 });
      if (py < anchorY) anchorY = py;
    }

    if (rows.length === 0) continue;
    const activeSpans = (options.spans ?? []).filter(
      (sp) => xVal >= normX(sp.from) && xVal <= normX(sp.to),
    );
    const title = inferredTime
      ? formatTooltipTime(xVal, xSpan)
      : formatChartNumber(xVal, { precision: options.xAxis?.precision });

    hitTargets.push({
      kind: 'column',
      x: sx,
      halfWidth: Math.max(4, plot.width / Math.max(1, sortedXs.length * 2)),
      tooltip: {
        key: `col-${i}`,
        title,
        subtitle:
          activeSpans.length > 0 ? activeSpans.map((sp) => sp.label).join(' · ') : undefined,
        anchorX: sx,
        anchorY: Math.max(plot.top, anchorY),
        crosshairX: sx,
        highlightPoints: highlights,
        rows,
      },
    });
  }
  return hitTargets;
}

export function splitDecimatedRuns(items: readonly (DecimatedPoint | null)[]): DecimatedPoint[][] {
  const runs: DecimatedPoint[][] = [];
  let current: DecimatedPoint[] = [];
  for (const item of items) {
    if (!item) {
      if (current.length > 0) {
        runs.push(current);
        current = [];
      }
      continue;
    }
    current.push(item);
  }
  if (current.length > 0) runs.push(current);
  return runs;
}
