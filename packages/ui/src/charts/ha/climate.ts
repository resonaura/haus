/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { resolveChartTheme, resolveHaStateColor } from '../core/palette.js';
import { normalizeTimestampMs } from '../core/scales.js';
import type {
  ChartBaseOptions,
  ChartCartesianSeries,
  ChartCurveType,
  ChartSeriesPoint,
  ChartSpanOverlay,
  ChartTimelineSegment,
  HausChartSpec,
} from '../core/types.js';
import { entityDomain, formatHaStateLabel, type HaEntityChartDescriptor } from './profiles.js';

export interface HaHistorySample {
  readonly at: number;
  readonly state: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface HaChartTransformOptions extends ChartBaseOptions {
  readonly from?: number;
  readonly to?: number;
  readonly kindOverride?: 'auto' | 'area' | 'line' | 'bar' | 'timeline';
  readonly curveOverride?: ChartCurveType;
  readonly smoothingOverride?: number;
  readonly metric?: 'mean' | 'min' | 'max' | 'sum' | 'state' | 'change';
}

export function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function isUnavailableState(state: string): boolean {
  const s = state.trim().toLowerCase();
  return !s || s === 'unavailable' || s === 'unknown';
}

/** Converts discrete state transition samples into contiguous HA timeline intervals. */
export function buildTimelineSegments(
  samples: readonly HaHistorySample[],
  fromMs: number,
  toMs: number,
  domain: string,
  deviceClass: string | undefined,
  theme: UiTheme,
): ChartTimelineSegment[] {
  if (samples.length === 0) return [];
  const chartTheme = resolveChartTheme(theme);
  const sorted = [...samples]
    .map((s) => ({ ...s, at: normalizeTimestampMs(s.at) }))
    .sort((a, b) => a.at - b.at);

  const segments: ChartTimelineSegment[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i]!;
    const start = Math.max(fromMs, curr.at);
    const nextAt = sorted[i + 1]?.at ?? toMs;
    const end = Math.min(toMs, Math.max(start, nextAt));
    if (end <= start) continue;

    const unavailable = isUnavailableState(curr.state);
    const label = formatHaStateLabel(curr.state, domain, deviceClass);
    const color = resolveHaStateColor(curr.state, domain, deviceClass, chartTheme);
    const prev = segments[segments.length - 1];
    if (prev && prev.state === curr.state && Math.abs(prev.end - start) <= 1000) {
      segments[segments.length - 1] = { ...prev, end };
    } else {
      segments.push({ start, end, state: curr.state, label, color, unavailable });
    }
  }
  return segments;
}

/** Builds a Home Assistant Climate / Water Heater / Humidifier combo chart with active action spans. */
export function buildClimateComboSpec(
  entity: HaEntityChartDescriptor,
  samples: readonly HaHistorySample[],
  fromMs: number,
  toMs: number,
  theme: UiTheme,
  options: HaChartTransformOptions,
): HausChartSpec | null {
  const domain = entityDomain(entity);
  const isHumidifier = domain === 'humidifier';
  const currentPts: ChartSeriesPoint[] = [];
  const targetPts: ChartSeriesPoint[] = [];
  const targetHighPts: ChartSeriesPoint[] = [];
  const spans: ChartSpanOverlay[] = [];
  const chartTheme = resolveChartTheme(theme);

  const sorted = [...samples]
    .map((s) => ({ ...s, at: normalizeTimestampMs(s.at) }))
    .sort((a, b) => a.at - b.at);

  for (let i = 0; i < sorted.length; i++) {
    const sample = sorted[i]!;
    const attrs = sample.attributes;
    if (!attrs) continue;
    const nextAt = Math.min(toMs, sorted[i + 1]?.at ?? toMs);

    const cur = isHumidifier
      ? asFiniteNumber(attrs.current_humidity)
      : asFiniteNumber(attrs.current_temperature);
    const tgt = isHumidifier
      ? asFiniteNumber(attrs.humidity)
      : asFiniteNumber(attrs.temperature ?? attrs.target_temp_low);
    const tgtHigh = !isHumidifier ? asFiniteNumber(attrs.target_temp_high) : undefined;

    if (cur !== undefined) currentPts.push({ x: sample.at, y: cur });
    if (tgt !== undefined) targetPts.push({ x: sample.at, y: tgt });
    if (tgtHigh !== undefined) targetHighPts.push({ x: sample.at, y: tgtHigh });

    const actionRaw = String(attrs.hvac_action ?? attrs.action ?? '').toLowerCase();
    if (actionRaw && actionRaw !== 'idle' && actionRaw !== 'off' && nextAt > sample.at) {
      const label = formatHaStateLabel(actionRaw, domain);
      const color = resolveHaStateColor(actionRaw, domain, undefined, chartTheme);
      const prev = spans[spans.length - 1];
      if (prev && prev.label === label && Math.abs(prev.to - sample.at) <= 2000) {
        spans[spans.length - 1] = { ...prev, to: nextAt };
      } else {
        spans.push({
          from: Math.max(fromMs, sample.at),
          to: nextAt,
          label,
          color,
          opacity: chartTheme.mode === 'dark' ? 0.18 : 0.15,
        });
      }
    }
  }

  if (currentPts.length === 0 && targetPts.length === 0) return null;

  const unit = entity.unit ?? (isHumidifier ? '%' : '°');
  const series: ChartCartesianSeries[] = [];
  if (currentPts.length > 0) {
    series.push({
      id: 'current',
      name: isHumidifier ? 'Current humidity' : 'Current temperature',
      type: 'area',
      data: currentPts,
      unit,
      color: isHumidifier ? 'hueCyan' : 'hueOrange',
      curve: options.curveOverride ?? 'smooth',
      smoothing: options.smoothingOverride ?? 0.45,
      fillOpacity: 0.22,
    });
  }
  if (targetPts.length > 0) {
    series.push({
      id: 'target',
      name: targetHighPts.length > 0 ? 'Target low' : isHumidifier ? 'Target humidity' : 'Target',
      type: 'line',
      data: targetPts,
      unit,
      color: 'hueBlue',
      curve: 'step-after',
      strokeWidth: 1.8,
      dashed: true,
    });
  }
  if (targetHighPts.length > 0) {
    series.push({
      id: 'target-high',
      name: 'Target high',
      type: 'line',
      data: targetHighPts,
      unit,
      color: 'hueRed',
      curve: 'step-after',
      strokeWidth: 1.8,
      dashed: true,
    });
  }

  return {
    ...options,
    kind: 'mixed',
    unit,
    precision: entity.precision ?? (isHumidifier ? 0 : 1),
    series,
    spans,
    xAxis: { ...options.xAxis, kind: 'time', min: fromMs, max: toMs },
    yAxis: isHumidifier ? { min: 0, max: 100, ...options.yAxis } : options.yAxis,
    decimation: { mode: 'smart', highlightKeyPoints: false, ...options.decimation },
  };
}
