/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ChartCurveType } from './types.js';

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export type PathCommand =
  | { readonly op: 'M'; readonly x: number; readonly y: number }
  | { readonly op: 'L'; readonly x: number; readonly y: number }
  | {
      readonly op: 'C';
      readonly cx1: number;
      readonly cy1: number;
      readonly cx2: number;
      readonly cy2: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly op: 'Z' };

/**
 * Edge-preserving Gaussian value pre-smoothing for noisy raw telemetry (`strength` in `[0, 1]`).
 * Endpoints are pinned so the first and current readings remain exact.
 */
export function applyValueSmoothing(
  values: readonly (number | null)[],
  strength = 0,
): readonly (number | null)[] {
  const s = Math.max(0, Math.min(1, strength));
  if (s <= 0.01 || values.length < 3) return values;
  const radius = Math.max(1, Math.min(6, Math.round(1 + s * 4)));
  const sigma = Math.max(0.65, radius * 0.55);
  const twoSigmaSq = 2 * sigma * sigma;

  return values.map((val, idx) => {
    if (val === null || !Number.isFinite(val)) return val;
    if (idx === 0 || idx === values.length - 1) return val;
    let sum = 0;
    let weightSum = 0;
    for (let offset = -radius; offset <= radius; offset++) {
      const target = values[idx + offset];
      if (target === null || target === undefined || !Number.isFinite(target)) continue;
      const w = Math.exp(-(offset * offset) / twoSigmaSq);
      sum += target * w;
      weightSum += w;
    }
    if (weightSum <= 0) return val;
    const smoothed = sum / weightSum;
    return val + (smoothed - val) * s;
  });
}

/**
 * Computes Fritsch-Carlson monotone cubic tangents so smooth curves never overshoot
 * above local maxima or below local minima — essential for temperature, battery %, and gauges.
 */
function monotoneTangents(points: readonly ScreenPoint[]): number[] {
  const n = points.length;
  const dxs: number[] = [];
  const dys: number[] = [];
  const ms: number[] = [];

  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1]!.x - points[i]!.x;
    const dy = points[i + 1]!.y - points[i]!.y;
    dxs.push(dx);
    dys.push(dy);
    ms.push(Math.abs(dx) < 1e-6 ? 0 : dy / dx);
  }

  const c1s: number[] = [ms[0] ?? 0];
  for (let i = 0; i < dxs.length - 1; i++) {
    const m = ms[i]!;
    const mNext = ms[i + 1]!;
    if (m * mNext <= 0) {
      c1s.push(0);
    } else {
      const dx = dxs[i]!;
      const dxNext = dxs[i + 1]!;
      const common = dx + dxNext;
      c1s.push((3 * common) / ((common + dxNext) / m + (common + dx) / mNext));
    }
  }
  c1s.push(ms[ms.length - 1] ?? 0);
  return c1s;
}

/**
 * Generates geometric path commands (`M`, `L`, `C`) for a continuous sequence of screen points
 * using configurable curve mode and smoothing tension (`0..1`).
 */
export function buildCurveCommands(
  points: readonly ScreenPoint[],
  curve: ChartCurveType = 'smooth',
  tension = 0.45,
): PathCommand[] {
  if (points.length === 0) return [];
  const first = points[0]!;
  const commands: PathCommand[] = [{ op: 'M', x: first.x, y: first.y }];
  if (points.length === 1) return commands;

  const clampedTension = Math.max(0, Math.min(1, tension));
  if (curve === 'linear' || (curve === 'smooth' && clampedTension <= 0.02)) {
    for (let i = 1; i < points.length; i++) {
      commands.push({ op: 'L', x: points[i]!.x, y: points[i]!.y });
    }
    return commands;
  }

  if (curve === 'step-after') {
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1]!;
      const curr = points[i]!;
      commands.push({ op: 'L', x: curr.x, y: prev.y });
      commands.push({ op: 'L', x: curr.x, y: curr.y });
    }
    return commands;
  }

  if (curve === 'step-before') {
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1]!;
      const curr = points[i]!;
      commands.push({ op: 'L', x: prev.x, y: curr.y });
      commands.push({ op: 'L', x: curr.x, y: curr.y });
    }
    return commands;
  }

  if (curve === 'step-center') {
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1]!;
      const curr = points[i]!;
      const midX = (prev.x + curr.x) * 0.5;
      commands.push({ op: 'L', x: midX, y: prev.y });
      commands.push({ op: 'L', x: midX, y: curr.y });
      commands.push({ op: 'L', x: curr.x, y: curr.y });
    }
    return commands;
  }

  if (curve === 'catmull-rom') {
    const scale = (clampedTension * 0.35) / 0.45;
    const factor = Math.min(0.42, Math.max(0.05, scale * 0.25));
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[Math.max(0, i - 1)]!;
      const p1 = points[i]!;
      const p2 = points[i + 1]!;
      const p3 = points[Math.min(points.length - 1, i + 2)]!;
      commands.push({
        op: 'C',
        cx1: p1.x + (p2.x - p0.x) * factor,
        cy1: p1.y + (p2.y - p0.y) * factor,
        cx2: p2.x - (p3.x - p1.x) * factor,
        cy2: p2.y - (p3.y - p1.y) * factor,
        x: p2.x,
        y: p2.y,
      });
    }
    return commands;
  }

  // Default: `'smooth'` — Fritsch-Carlson monotone cubic scaled smoothly by `tension` (`0..1`).
  // At tension = 0.5..1.0 the tangents approach canonical monotone Hermite (1/3 span);
  // lower tension blends linearly toward straight segments.
  const tangents = monotoneTangents(points);
  const handleRatio = (clampedTension * 0.3333) / 0.55;
  const clampedHandle = Math.min(0.42, Math.max(0.04, handleRatio));

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const dx = p1.x - p0.x;
    const h = dx * clampedHandle;
    const m0 = tangents[i]!;
    const m1 = tangents[i + 1]!;
    commands.push({
      op: 'C',
      cx1: p0.x + h,
      cy1: p0.y + m0 * h,
      cx2: p1.x - h,
      cy2: p1.y - m1 * h,
      x: p1.x,
      y: p1.y,
    });
  }
  return commands;
}

/** Builds a closed area path beneath `topPoints` down to `baselineY` (or along `bottomPoints`). */
export function buildAreaCommands(
  topPoints: readonly ScreenPoint[],
  baselineY: number,
  curve: ChartCurveType = 'smooth',
  tension = 0.45,
  bottomPoints?: readonly ScreenPoint[],
): PathCommand[] {
  if (topPoints.length < 2) return [];
  const top = buildCurveCommands(topPoints, curve, tension);
  if (!bottomPoints || bottomPoints.length !== topPoints.length) {
    const last = topPoints[topPoints.length - 1]!;
    const first = topPoints[0]!;
    return [
      ...top,
      { op: 'L', x: last.x, y: baselineY },
      { op: 'L', x: first.x, y: baselineY },
      { op: 'Z' },
    ];
  }
  const reversedBottom = [...bottomPoints].reverse();
  const bottomCmds = buildCurveCommands(reversedBottom, curve, tension);
  const connected = bottomCmds.map((cmd, idx) =>
    idx === 0 && cmd.op === 'M' ? ({ op: 'L', x: cmd.x, y: cmd.y } as const) : cmd,
  );
  return [...top, ...connected, { op: 'Z' }];
}

/** Serializes `PathCommand[]` into compact SVG path `d` syntax. */
export function pathCommandsToSvgD(commands: readonly PathCommand[]): string {
  const parts: string[] = [];
  for (const cmd of commands) {
    if (cmd.op === 'M' || cmd.op === 'L') {
      parts.push(`${cmd.op}${cmd.x.toFixed(2)},${cmd.y.toFixed(2)}`);
    } else if (cmd.op === 'C') {
      parts.push(
        `C${cmd.cx1.toFixed(2)},${cmd.cy1.toFixed(2)} ${cmd.cx2.toFixed(2)},${cmd.cy2.toFixed(2)} ${cmd.x.toFixed(2)},${cmd.y.toFixed(2)}`,
      );
    } else {
      parts.push('Z');
    }
  }
  return parts.join(' ');
}
