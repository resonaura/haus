/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import {
  contrastInkForFill,
  pickSeriesColor,
  resolveThresholdColor,
  withChartAlpha,
  type ResolvedChartTheme,
} from '../core/palette.js';
import { formatChartNumber } from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
} from '../core/scene.js';
import type { ChartBaseOptions, ChartCircularData, ChartRadialData } from '../core/types.js';

export function buildCircularScene(
  kind: 'pie' | 'donut',
  data: ChartCircularData,
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  hiddenIds: ReadonlySet<string>,
  activeIndex: number | null,
): ChartScene {
  const legend: ChartLegendEntry[] = data.items.map((item, idx) => ({
    id: item.id,
    label: item.label,
    color: pickSeriesColor(item.color, idx, chartTheme, uiTheme),
    hidden: hiddenIds.has(item.id),
    valueText: formatChartNumber(item.value, {
      precision: options.precision,
      unit: data.unit ?? options.unit,
    }),
  }));

  const visible = data.items
    .map((item, idx) => ({
      item,
      color: pickSeriesColor(item.color, idx, chartTheme, uiTheme),
    }))
    .filter(
      (entry) =>
        !hiddenIds.has(entry.item.id) && Number.isFinite(entry.item.value) && entry.item.value > 0,
    );

  const total = visible.reduce((sum, entry) => sum + entry.item.value, 0);
  if (visible.length === 0 || total <= 0) {
    return {
      ...createEmptyScene(width, height, options.emptyMessage ?? 'No proportional data available'),
      legend,
    };
  }

  const cx = width / 2;
  const cy = height / 2;
  const outerPad = Math.max(20, Math.min(28, Math.min(width, height) * 0.1));
  const maxRadius = Math.max(24, Math.min(width, height) / 2 - outerPad);
  const innerRatio =
    kind === 'donut' ? Math.max(0.48, Math.min(0.78, data.innerRadiusRatio ?? 0.62)) : 0;
  const innerR = maxRadius * innerRatio;
  const defaultPadDeg = visible.length > 1 ? (kind === 'donut' ? 3.6 : 2.6) : 0;
  const padRad = ((data.padAngleDeg ?? defaultPadDeg) * Math.PI) / 180;

  const commands: SceneDrawCommand[] = [];
  const hitTargets: ChartHitTarget[] = [];
  let angle = -Math.PI / 2;

  visible.forEach(({ item, color }, i) => {
    const share = item.value / total;
    const sweep = share * Math.PI * 2;
    const effPad = Math.min(padRad, sweep * 0.32);
    const start = angle + effPad / 2;
    const end = angle + sweep - effPad / 2;
    angle += sweep;
    if (end <= start) return;

    const mid = (start + end) / 2;
    const isActive = activeIndex === i;
    const pop = isActive ? 6 : 0;
    const ox = cx + Math.cos(mid) * pop;
    const oy = cy + Math.sin(mid) * pop;
    const outerR = maxRadius + (isActive ? 2.5 : 0);

    commands.push({
      kind: 'wedge',
      cx: ox,
      cy: oy,
      innerRadius: innerR,
      outerRadius: outerR,
      startAngle: start,
      endAngle: end,
      cornerRadius: kind === 'donut' ? 6 : 4,
      fill: color,
      stroke: isActive ? chartTheme.card : undefined,
      strokeWidth: isActive ? 1.5 : undefined,
      opacity: activeIndex !== null && !isActive ? 0.56 : 1,
    });

    const ringThickness = outerR - innerR;
    if (data.showSliceLabels && share >= 0.085 && ringThickness >= 20) {
      const labelR = innerR + ringThickness * 0.5;
      commands.push({
        kind: 'text',
        x: ox + Math.cos(mid) * labelR,
        y: oy + Math.sin(mid) * labelR,
        text: `${Math.round(share * 100)}%`,
        fill: contrastInkForFill(color, chartTheme.mode),
        size: Math.max(9.5, Math.min(11, ringThickness * 0.34)),
        weight: 600,
        mono: true,
        align: 'center',
        baseline: 'middle',
      });
    }

    const anchorR = innerR + (outerR - innerR) * 0.65;
    hitTargets.push({
      kind: 'wedge',
      cx,
      cy,
      innerRadius: innerR,
      outerRadius: maxRadius + 6,
      startAngle: start,
      endAngle: end,
      tooltip: {
        key: `slice-${item.id}`,
        title: item.label,
        subtitle: item.detail,
        anchorX: cx + Math.cos(mid) * anchorR,
        anchorY: cy + Math.sin(mid) * anchorR,
        rows: [
          {
            label: 'Value',
            value: formatChartNumber(item.value, {
              precision: options.precision,
              unit: data.unit ?? options.unit,
            }),
            color,
            secondary: `${(share * 100).toFixed(1)}%`,
          },
        ],
      },
    });
  });

  if (kind === 'donut' && innerR >= 26) {
    const activeSlice = activeIndex !== null ? visible[activeIndex] : undefined;
    const centerVal = activeSlice
      ? formatChartNumber(activeSlice.item.value, {
          precision: options.precision,
          unit: data.unit ?? options.unit,
        })
      : (data.centerValue ??
        formatChartNumber(total, {
          precision: options.precision,
          unit: data.unit ?? options.unit,
          compact: true,
        }));
    const centerLbl = activeSlice ? activeSlice.item.label : (data.centerLabel ?? 'Total');
    const valSize = Math.max(12, Math.min(18.5, innerR * 0.31));
    const lblSize = Math.max(9.5, Math.min(11, innerR * 0.2));
    const maxTextWidth = innerR * 1.34;

    commands.push({
      kind: 'text',
      x: cx,
      y: cy - valSize * 0.32,
      text: centerVal,
      fill: chartTheme.textPrimary,
      size: valSize,
      weight: 700,
      mono: true,
      align: 'center',
      baseline: 'middle',
      maxWidth: maxTextWidth,
    });
    commands.push({
      kind: 'text',
      x: cx,
      y: cy + valSize * 0.62,
      text: centerLbl.length > 16 ? `${centerLbl.slice(0, 15)}…` : centerLbl,
      fill: chartTheme.textMuted,
      size: lblSize,
      weight: 500,
      align: 'center',
      baseline: 'middle',
      maxWidth: maxTextWidth,
    });
  }

  return {
    width,
    height,
    plot: {
      left: cx - maxRadius,
      top: cy - maxRadius,
      right: cx + maxRadius,
      bottom: cy + maxRadius,
      width: maxRadius * 2,
      height: maxRadius * 2,
    },
    gradients: [],
    commands,
    hitTargets,
    legend,
    ariaSummary: `${kind === 'donut' ? 'Donut' : 'Pie'} chart with ${visible.length} segments totaling ${formatChartNumber(total, { unit: data.unit ?? options.unit })}`,
  };
}

export function buildRadialScene(
  data: ChartRadialData,
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  hiddenIds: ReadonlySet<string>,
  activeIndex: number | null,
): ChartScene {
  const rings = data.rings.map((ring, idx) => {
    const baseColor = pickSeriesColor(ring.color, idx, chartTheme, uiTheme);
    const color = resolveThresholdColor(ring.value, ring.thresholds, uiTheme, baseColor);
    const min = ring.min ?? 0;
    const max = ring.max ?? 100;
    const ratio = Math.max(0, Math.min(1, (ring.value - min) / Math.max(1e-9, max - min)));
    return { ring, color, min, max, ratio };
  });

  const legend: ChartLegendEntry[] = rings.map(({ ring, color }) => ({
    id: ring.id,
    label: ring.label,
    color,
    hidden: hiddenIds.has(ring.id),
    valueText: formatChartNumber(ring.value, {
      precision: options.precision,
      unit: ring.unit ?? options.unit,
    }),
  }));

  const visible = rings.filter((r) => !hiddenIds.has(r.ring.id));
  if (visible.length === 0) {
    return {
      ...createEmptyScene(width, height, options.emptyMessage ?? 'No gauge metrics available'),
      legend,
    };
  }

  const isArc = data.layout === 'arc' || (data.layout === undefined && visible.length === 1);
  const startDeg = data.startAngleDeg ?? (isArc ? 145 : -90);
  const endDeg = data.endAngleDeg ?? (isArc ? 395 : 270);
  const startRad = (startDeg * Math.PI) / 180;
  const sweepTotal = ((endDeg - startDeg) * Math.PI) / 180;

  const cx = width / 2;
  const cy = isArc ? height * 0.56 : height / 2;
  const outerPad = Math.max(18, Math.min(26, Math.min(width, height) * 0.1));
  const outerR = Math.max(
    28,
    Math.min(width / 2 - outerPad, (isArc ? height * 0.52 : height / 2) - outerPad),
  );
  const ringCount = visible.length;
  const minHoleR = ringCount > 1 ? Math.max(28, outerR * 0.44) : Math.max(32, outerR * 0.62);
  const bandDepth = Math.max(10, outerR - minHoleR);
  const gapRatio = ringCount > 1 ? 0.62 : 0;
  const strokeW = Math.max(
    6,
    Math.min(13.5, bandDepth / Math.max(1, ringCount + (ringCount - 1) * gapRatio)),
  );
  const ringGap = ringCount > 1 ? Math.max(5.5, strokeW * gapRatio) : 0;
  const innerHoleR = Math.max(18, outerR - (ringCount - 1) * (strokeW + ringGap) - strokeW);

  const commands: SceneDrawCommand[] = [];
  const hitTargets: ChartHitTarget[] = [];

  visible.forEach(({ ring, color, ratio }, idx) => {
    const radius = outerR - idx * (strokeW + ringGap) - strokeW / 2;
    if (radius < 12) return;
    const isActive = activeIndex === idx;
    const endRad = startRad + sweepTotal * ratio;

    // Track
    commands.push({
      kind: 'arc',
      cx,
      cy,
      radius,
      startAngle: startRad,
      endAngle: startRad + sweepTotal,
      stroke: withChartAlpha(color, chartTheme.mode === 'dark' ? 0.17 : 0.14),
      strokeWidth: strokeW,
      lineCap: 'round',
    });

    // Active value arc
    if (ratio > 0.002) {
      commands.push({
        kind: 'arc',
        cx,
        cy,
        radius,
        startAngle: startRad,
        endAngle: endRad,
        stroke: color,
        strokeWidth: isActive ? strokeW + 2 : strokeW,
        lineCap: 'round',
        opacity: activeIndex !== null && !isActive ? 0.55 : 1,
      });
    }

    const mid = startRad + sweepTotal * Math.max(0.15, ratio * 0.5);
    hitTargets.push({
      kind: 'wedge',
      cx,
      cy,
      innerRadius: Math.max(4, radius - strokeW * 0.65),
      outerRadius: radius + strokeW * 0.65,
      startAngle: startRad,
      endAngle: startRad + sweepTotal,
      tooltip: {
        key: `ring-${ring.id}`,
        title: ring.label,
        anchorX: cx + Math.cos(mid) * radius,
        anchorY: cy + Math.sin(mid) * radius,
        rows: [
          {
            label: ring.label,
            value: formatChartNumber(ring.value, {
              precision: options.precision,
              unit: ring.unit ?? options.unit,
            }),
            color,
            secondary: `${Math.round(ratio * 100)}% of ${formatChartNumber(ring.max ?? 100, { unit: ring.unit ?? options.unit })}`,
          },
        ],
      },
    });
  });

  const activeRing = activeIndex !== null ? visible[activeIndex] : visible[0]!;
  const centerValue =
    activeIndex !== null
      ? formatChartNumber(activeRing.ring.value, {
          precision: options.precision,
          unit: activeRing.ring.unit ?? options.unit,
        })
      : (data.centerValue ??
        formatChartNumber(activeRing.ring.value, {
          precision: options.precision,
          unit: activeRing.ring.unit ?? options.unit,
        }));
  const centerLabel =
    activeIndex !== null ? activeRing.ring.label : (data.centerLabel ?? activeRing.ring.label);

  const valSize = Math.max(12, Math.min(21, innerHoleR * 0.46));
  const lblSize = Math.max(9.5, Math.min(11.5, innerHoleR * 0.25));
  const maxCenterWidth = innerHoleR * 1.44;

  commands.push({
    kind: 'text',
    x: cx,
    y: cy - valSize * 0.3,
    text: centerValue,
    fill: chartTheme.textPrimary,
    size: valSize,
    weight: 700,
    mono: true,
    align: 'center',
    baseline: 'middle',
    maxWidth: maxCenterWidth,
  });
  commands.push({
    kind: 'text',
    x: cx,
    y: cy + valSize * 0.58,
    text: centerLabel,
    fill: chartTheme.textMuted,
    size: lblSize,
    weight: 500,
    align: 'center',
    baseline: 'middle',
    maxWidth: maxCenterWidth,
  });

  return {
    width,
    height,
    plot: {
      left: cx - outerR,
      top: cy - outerR,
      right: cx + outerR,
      bottom: cy + outerR,
      width: outerR * 2,
      height: outerR * 2,
    },
    gradients: [],
    commands,
    hitTargets,
    legend,
    ariaSummary: `Radial gauge showing ${visible.map((v) => `${v.ring.label} ${Math.round(v.ratio * 100)}%`).join(', ')}`,
  };
}
