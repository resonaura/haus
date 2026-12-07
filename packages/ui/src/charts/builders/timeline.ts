/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import {
  contrastInkForFill,
  pickSeriesColor,
  resolveChartColor,
  withChartAlpha,
  type ResolvedChartTheme,
} from '../core/palette.js';
import {
  computeTimeTicks,
  formatAxisTime,
  formatDurationMs,
  formatTooltipTime,
  normalizeTimestampMs,
} from '../core/scales.js';
import {
  createEmptyScene,
  type ChartHitTarget,
  type ChartLegendEntry,
  type ChartScene,
  type SceneDrawCommand,
} from '../core/scene.js';
import type { ChartBaseOptions, ChartTimelineData, ChartTimelineSegment } from '../core/types.js';

interface CoalescedSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly rawStartMs: number;
  readonly rawEndMs: number;
  readonly dominant: ChartTimelineSegment;
  readonly dominantIndex: number;
  readonly transitions: number;
}

/**
 * Coalesces sub-pixel rapid transitions so tracks with 20k+ state flips stay <= O(plotW) draw calls
 * while keeping the dominant state by duration and surfacing transition counts in the tooltip.
 */
function coalesceTimelineSegments(
  segments: readonly ChartTimelineSegment[],
  fromMs: number,
  toMs: number,
  minSpanMs: number,
): readonly CoalescedSegment[] {
  const out: CoalescedSegment[] = [];
  let bucket: {
    startMs: number;
    endMs: number;
    rawStartMs: number;
    rawEndMs: number;
    dominant: ChartTimelineSegment;
    dominantIndex: number;
    dominantDur: number;
    transitions: number;
  } | null = null;

  const flush = () => {
    if (!bucket) return;
    out.push({
      startMs: bucket.startMs,
      endMs: bucket.endMs,
      rawStartMs: bucket.rawStartMs,
      rawEndMs: bucket.rawEndMs,
      dominant: bucket.dominant,
      dominantIndex: bucket.dominantIndex,
      transitions: bucket.transitions,
    });
    bucket = null;
  };

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const rawStartMs = normalizeTimestampMs(seg.start);
    const rawEndMs = normalizeTimestampMs(seg.end);
    const startMs = Math.max(fromMs, rawStartMs);
    const endMs = Math.min(toMs, rawEndMs);
    if (endMs <= startMs) continue;

    const dur = endMs - startMs;
    if (dur >= minSpanMs) {
      flush();
      out.push({
        startMs,
        endMs,
        rawStartMs,
        rawEndMs,
        dominant: seg,
        dominantIndex: i,
        transitions: 1,
      });
      continue;
    }

    if (!bucket || startMs - bucket.endMs > minSpanMs * 2) {
      flush();
      bucket = {
        startMs,
        endMs,
        rawStartMs,
        rawEndMs,
        dominant: seg,
        dominantIndex: i,
        dominantDur: dur,
        transitions: 1,
      };
    } else {
      bucket.endMs = Math.max(bucket.endMs, endMs);
      bucket.rawEndMs = Math.max(bucket.rawEndMs, rawEndMs);
      bucket.transitions++;
      if (dur > bucket.dominantDur) {
        bucket.dominant = seg;
        bucket.dominantIndex = i;
        bucket.dominantDur = dur;
      }
      if (bucket.endMs - bucket.startMs >= minSpanMs * 2.5) {
        flush();
      }
    }
  }
  flush();
  return out;
}

/**
 * Home Assistant-grade State Timeline chart (`state-history-chart-timeline`):
 * Renders horizontal discrete state tracks for binary sensors, locks, doors, switches,
 * covers, media players, climate modes, presence, and enum sensors with unavailable hatching,
 * exact interval durations, and clean Apple-Way hover overlays.
 */
export function buildTimelineScene(
  data: ChartTimelineData,
  options: ChartBaseOptions,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
  width: number,
  height: number,
  activeIndex: number | null,
): ChartScene {
  if (data.rows.length === 0 || data.rows.every((row) => row.segments.length === 0)) {
    return createEmptyScene(width, height, options.emptyMessage ?? 'No state transitions recorded');
  }

  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  for (const row of data.rows) {
    for (const seg of row.segments) {
      minMs = Math.min(minMs, normalizeTimestampMs(seg.start));
      maxMs = Math.max(maxMs, normalizeTimestampMs(seg.end));
    }
  }
  const fromMs = data.from !== undefined ? normalizeTimestampMs(data.from) : minMs;
  const toMsRaw = data.to !== undefined ? normalizeTimestampMs(data.to) : maxMs;
  const toMs = toMsRaw > fromMs ? toMsRaw : fromMs + 60_000;
  const spanMs = Math.max(1, toMs - fromMs);

  const singleRow = data.rows.length === 1;
  const padLeft = singleRow ? 10 : Math.min(132, Math.max(82, width * 0.22));
  const padRight = 12;
  const padTop = 10;
  const padBottom = 26;
  const plotW = Math.max(30, width - padLeft - padRight);
  const plotH = Math.max(24, height - padTop - padBottom);
  const plot = {
    left: padLeft,
    top: padTop,
    right: padLeft + plotW,
    bottom: padTop + plotH,
    width: plotW,
    height: plotH,
  };

  const mapX = (ms: number) => plot.left + ((ms - fromMs) / spanMs) * plotW;
  const rowCount = data.rows.length;
  const slotH = plotH / rowCount;
  const barH = Math.max(18, Math.min(data.rowHeight ?? 30, slotH - 8));

  const commands: SceneDrawCommand[] = [];
  const hitTargets: ChartHitTarget[] = [];
  const legendMap = new Map<string, ChartLegendEntry>();

  const maxTicks = Math.max(2, Math.min(6, Math.floor(plotW / 92)));
  const ticks = computeTimeTicks(fromMs, toMs, maxTicks);
  ticks.forEach((tick, i) => {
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
      text: formatAxisTime(tick, spanMs),
      fill: chartTheme.textMuted,
      size: 10.5,
      mono: true,
      align: i === 0 ? 'left' : i === ticks.length - 1 ? 'right' : 'center',
      baseline: 'middle',
    });
  });

  let segHitIndex = 0;
  data.rows.forEach((row, rIdx) => {
    const cy = plot.top + rIdx * slotH + slotH / 2;
    const barY = cy - barH / 2;

    if (!singleRow) {
      commands.push({
        kind: 'text',
        x: padLeft - 10,
        y: cy,
        text: row.label,
        fill: chartTheme.textSecondary,
        size: 11.5,
        weight: 500,
        align: 'right',
        baseline: 'middle',
        maxWidth: padLeft - 16,
      });
    }

    commands.push(
      {
        kind: 'rect',
        x: plot.left,
        y: barY,
        width: plotW,
        height: barH,
        radius: Math.min(9, barH * 0.35),
        fill: withChartAlpha(chartTheme.neutral, chartTheme.mode === 'dark' ? 0.14 : 0.1),
      },
      {
        kind: 'clip-rect',
        x: plot.left,
        y: barY,
        width: plotW,
        height: barH,
        radius: Math.min(9, barH * 0.35),
      },
    );

    const minSpanMs = (1.5 / Math.max(24, plotW)) * spanMs;
    const segmentsToDraw = coalesceTimelineSegments(row.segments, fromMs, toMs, minSpanMs);

    segmentsToDraw.forEach((entry) => {
      const seg = entry.dominant;
      const startMs = entry.startMs;
      const endMs = entry.endMs;
      const x1 = mapX(startMs);
      const x2 = mapX(endMs);
      const w = Math.max(1.5, x2 - x1);
      const color = resolveChartColor(
        seg.color,
        uiTheme,
        seg.unavailable
          ? chartTheme.offline
          : pickSeriesColor(undefined, entry.dominantIndex, chartTheme, uiTheme),
      );
      const displayLabel = seg.label ?? seg.state.replaceAll('_', ' ');
      const isActive = activeIndex === segHitIndex;

      if (!legendMap.has(displayLabel)) {
        legendMap.set(displayLabel, { id: displayLabel, label: displayLabel, color });
      }

      commands.push({
        kind: 'rect',
        x: x1,
        y: barY,
        width: w,
        height: barH,
        fill: seg.unavailable ? withChartAlpha(color, 0.28) : color,
        hatch: seg.unavailable ? withChartAlpha(chartTheme.textMuted, 0.35) : undefined,
        stroke: isActive ? chartTheme.textPrimary : withChartAlpha(chartTheme.card, 0.55),
        strokeWidth: isActive ? 1.8 : w > 4 ? 0.75 : 0,
        opacity: activeIndex !== null && !isActive ? 0.62 : 1,
      });

      if (data.showStateLabels !== false && w >= 48) {
        commands.push({
          kind: 'text',
          x: x1 + w / 2,
          y: cy,
          text: displayLabel,
          fill: seg.unavailable ? chartTheme.textMuted : contrastInkForFill(color, chartTheme.mode),
          size: 10.5,
          weight: 600,
          align: 'center',
          baseline: 'middle',
          maxWidth: w - 10,
        });
      }

      const durMs = entry.rawEndMs - entry.rawStartMs;
      const subtitle =
        entry.transitions > 1
          ? `${entry.transitions} rapid transitions${seg.detail ? ` · ${seg.detail}` : ''}`
          : seg.detail;
      hitTargets.push({
        kind: 'rect',
        x: x1,
        y: barY - 2,
        width: Math.max(6, w),
        height: barH + 4,
        tooltip: {
          key: `tl-${row.id}-${entry.dominantIndex}`,
          title: singleRow ? displayLabel : `${row.label} · ${displayLabel}`,
          subtitle,
          anchorX: x1 + w / 2,
          anchorY: barY,
          crosshairX: x1 + w / 2,
          rows: [
            { label: 'State', value: displayLabel, color, secondary: formatDurationMs(durMs) },
            {
              label: 'Interval',
              value: `${formatTooltipTime(entry.rawStartMs, spanMs)} → ${formatTooltipTime(entry.rawEndMs, spanMs)}`,
              color: chartTheme.textMuted,
            },
          ],
        },
      });
      segHitIndex++;
    });

    commands.push({ kind: 'clip-pop' });
  });

  return {
    width,
    height,
    plot,
    gradients: [],
    commands,
    hitTargets,
    legend: [...legendMap.values()],
    ariaSummary: `State timeline across ${data.rows.length} track(s) with ${hitTargets.length} intervals`,
  };
}
