/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { PathCommand } from '../core/curves.js';
import { mixChartColors } from '../core/color.js';
import type { ChartScene, SceneDrawCommand, SceneGradient, ScenePaint } from '../core/scene.js';

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Apple-Way ease-out: decisive launch, silky deceleration, zero overshoot. */
export function easeOutApple(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3.6);
}

function samplePathToPolyline(
  commands: readonly PathCommand[],
  sampleCount: number,
): {
  readonly points: readonly { readonly x: number; readonly y: number }[];
  readonly closed: boolean;
} {
  const dense: { x: number; y: number }[] = [];
  let cx = 0;
  let cy = 0;
  let closed = false;
  for (const cmd of commands) {
    if (cmd.op === 'M') {
      cx = cmd.x;
      cy = cmd.y;
      dense.push({ x: cx, y: cy });
    } else if (cmd.op === 'L') {
      cx = cmd.x;
      cy = cmd.y;
      dense.push({ x: cx, y: cy });
    } else if (cmd.op === 'C') {
      const steps = 4;
      const x0 = cx;
      const y0 = cy;
      for (let s = 1; s <= steps; s++) {
        const u = s / steps;
        const mu = 1 - u;
        const x =
          mu * mu * mu * x0 +
          3 * mu * mu * u * cmd.cx1 +
          3 * mu * u * u * cmd.cx2 +
          u * u * u * cmd.x;
        const y =
          mu * mu * mu * y0 +
          3 * mu * mu * u * cmd.cy1 +
          3 * mu * u * u * cmd.cy2 +
          u * u * u * cmd.y;
        dense.push({ x, y });
      }
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.op === 'Z') {
      closed = true;
    }
  }
  if (dense.length === 0) return { points: [], closed };
  if (dense.length === 1) {
    return { points: Array.from({ length: sampleCount }, () => dense[0]!), closed };
  }
  const points: { x: number; y: number }[] = [];
  const lastIdx = dense.length - 1;
  for (let i = 0; i < sampleCount; i++) {
    const pos = (i / Math.max(1, sampleCount - 1)) * lastIdx;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = dense[idx]!;
    const b = dense[Math.min(lastIdx, idx + 1)]!;
    points.push({ x: lerp(a.x, b.x, frac), y: lerp(a.y, b.y, frac) });
  }
  return { points, closed };
}

function interpolatePathCommands(
  from: readonly PathCommand[],
  to: readonly PathCommand[],
  t: number,
): readonly PathCommand[] {
  if (from === to) return to;
  if (from.length === to.length && from.length > 0) {
    let identical = true;
    for (let i = 0; i < from.length; i++) {
      const a = from[i]!;
      const b = to[i]!;
      if (a.op !== b.op) {
        identical = false;
        break;
      }
      if (a.op === 'C' && b.op === 'C') {
        if (
          a.x !== b.x ||
          a.y !== b.y ||
          a.cx1 !== b.cx1 ||
          a.cy1 !== b.cy1 ||
          a.cx2 !== b.cx2 ||
          a.cy2 !== b.cy2
        ) {
          identical = false;
          break;
        }
      } else if (a.op !== 'Z' && b.op !== 'Z' && (a.x !== b.x || a.y !== b.y)) {
        identical = false;
        break;
      }
    }
    if (identical) return to;
  }
  if (from.length === to.length && from.every((c, i) => c.op === to[i]!.op)) {
    return to.map((b, i) => {
      const a = from[i]!;
      if (b.op === 'Z' || a.op === 'Z') return { op: 'Z' };
      if (b.op === 'C' && a.op === 'C') {
        return {
          op: 'C',
          cx1: lerp(a.cx1, b.cx1, t),
          cy1: lerp(a.cy1, b.cy1, t),
          cx2: lerp(a.cx2, b.cx2, t),
          cy2: lerp(a.cy2, b.cy2, t),
          x: lerp(a.x, b.x, t),
          y: lerp(a.y, b.y, t),
        };
      }
      if (b.op === 'M' && a.op === 'M') {
        return { op: 'M', x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
      }
      return {
        op: 'L',
        x: lerp((a as { x: number }).x, b.x, t),
        y: lerp((a as { y: number }).y, b.y, t),
      };
    });
  }

  const count = Math.min(96, Math.max(32, Math.max(from.length, to.length) * 2));
  const sa = samplePathToPolyline(from, count);
  const sb = samplePathToPolyline(to, count);
  if (sa.points.length === 0 || sb.points.length === 0) return to;

  const out: PathCommand[] = [];
  for (let i = 0; i < count; i++) {
    const a = sa.points[i]!;
    const b = sb.points[i]!;
    out.push({
      op: i === 0 ? 'M' : 'L',
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
    });
  }
  if (sb.closed) out.push({ op: 'Z' });
  return out;
}

function lerpPaint(
  a: ScenePaint | undefined,
  b: ScenePaint | undefined,
  t: number,
): ScenePaint | undefined {
  if (!b) return undefined;
  if (typeof a === 'string' && typeof b === 'string') return mixChartColors(a, b, t);
  return b;
}

function interpolateGradients(
  from: readonly SceneGradient[],
  to: readonly SceneGradient[],
  t: number,
): readonly SceneGradient[] {
  const byId = new Map(from.map((g) => [g.id, g]));
  return to.map((target) => {
    const prev = byId.get(target.id);
    if (!prev || prev.kind !== target.kind || prev.stops.length !== target.stops.length) {
      return target;
    }
    const stops = target.stops.map((s, idx) => ({
      offset: lerp(prev.stops[idx]!.offset, s.offset, t),
      color: mixChartColors(prev.stops[idx]!.color, s.color, t),
    }));
    if (target.kind === 'linear' && prev.kind === 'linear') {
      return {
        ...target,
        x1: lerp(prev.x1, target.x1, t),
        y1: lerp(prev.y1, target.y1, t),
        x2: lerp(prev.x2, target.x2, t),
        y2: lerp(prev.y2, target.y2, t),
        stops,
      };
    }
    if (target.kind === 'radial' && prev.kind === 'radial') {
      return {
        ...target,
        cx: lerp(prev.cx, target.cx, t),
        cy: lerp(prev.cy, target.cy, t),
        r: lerp(prev.r, target.r, t),
        stops,
      };
    }
    return target;
  });
}

function interpolateCommand(a: SceneDrawCommand, b: SceneDrawCommand, t: number): SceneDrawCommand {
  if (a.kind !== b.kind) return b;
  switch (b.kind) {
    case 'rect': {
      const f = a as Extract<SceneDrawCommand, { kind: 'rect' }>;
      return {
        ...b,
        x: lerp(f.x, b.x, t),
        y: lerp(f.y, b.y, t),
        width: Math.max(0, lerp(f.width, b.width, t)),
        height: Math.max(0, lerp(f.height, b.height, t)),
        fill: lerpPaint(f.fill, b.fill, t),
        stroke: f.stroke && b.stroke ? mixChartColors(f.stroke, b.stroke, t) : b.stroke,
        opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
      };
    }
    case 'line': {
      const f = a as Extract<SceneDrawCommand, { kind: 'line' }>;
      return {
        ...b,
        x1: lerp(f.x1, b.x1, t),
        y1: lerp(f.y1, b.y1, t),
        x2: lerp(f.x2, b.x2, t),
        y2: lerp(f.y2, b.y2, t),
        stroke: mixChartColors(f.stroke, b.stroke, t),
        opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
      };
    }
    case 'path': {
      const f = a as Extract<SceneDrawCommand, { kind: 'path' }>;
      return {
        ...b,
        commands: interpolatePathCommands(f.commands, b.commands, t),
        fill: lerpPaint(f.fill, b.fill, t),
        stroke: f.stroke && b.stroke ? mixChartColors(f.stroke, b.stroke, t) : b.stroke,
        opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
      };
    }
    case 'circle': {
      const f = a as Extract<SceneDrawCommand, { kind: 'circle' }>;
      return {
        ...b,
        cx: lerp(f.cx, b.cx, t),
        cy: lerp(f.cy, b.cy, t),
        r: Math.max(0.5, lerp(f.r, b.r, t)),
        fill: lerpPaint(f.fill, b.fill, t),
        stroke: f.stroke && b.stroke ? mixChartColors(f.stroke, b.stroke, t) : b.stroke,
        opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
      };
    }
    case 'arc': {
      const f = a as Extract<SceneDrawCommand, { kind: 'arc' }>;
      return {
        ...b,
        cx: lerp(f.cx, b.cx, t),
        cy: lerp(f.cy, b.cy, t),
        radius: Math.max(1, lerp(f.radius, b.radius, t)),
        startAngle: lerp(f.startAngle, b.startAngle, t),
        endAngle: lerp(f.endAngle, b.endAngle, t),
        strokeWidth: lerp(f.strokeWidth, b.strokeWidth, t),
        stroke: mixChartColors(f.stroke, b.stroke, t),
        opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
      };
    }
    case 'wedge': {
      const f = a as Extract<SceneDrawCommand, { kind: 'wedge' }>;
      return {
        ...b,
        cx: lerp(f.cx, b.cx, t),
        cy: lerp(f.cy, b.cy, t),
        innerRadius: Math.max(0, lerp(f.innerRadius, b.innerRadius, t)),
        outerRadius: Math.max(1, lerp(f.outerRadius, b.outerRadius, t)),
        startAngle: lerp(f.startAngle, b.startAngle, t),
        endAngle: lerp(f.endAngle, b.endAngle, t),
        fill: lerpPaint(f.fill, b.fill, t) ?? b.fill,
        stroke: f.stroke && b.stroke ? mixChartColors(f.stroke, b.stroke, t) : b.stroke,
        opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
      };
    }
    case 'polygon': {
      const f = a as Extract<SceneDrawCommand, { kind: 'polygon' }>;
      if (f.points.length === b.points.length) {
        return {
          ...b,
          points: b.points.map((pt, idx) => ({
            x: lerp(f.points[idx]!.x, pt.x, t),
            y: lerp(f.points[idx]!.y, pt.y, t),
          })),
          fill: lerpPaint(f.fill, b.fill, t),
          stroke: f.stroke && b.stroke ? mixChartColors(f.stroke, b.stroke, t) : b.stroke,
          opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
        };
      }
      return { ...b, opacity: (b.opacity ?? 1) * t };
    }
    case 'text': {
      const f = a as Extract<SceneDrawCommand, { kind: 'text' }>;
      return {
        ...b,
        x: lerp(f.x, b.x, t),
        y: lerp(f.y, b.y, t),
        fill: mixChartColors(f.fill, b.fill, t),
        opacity: lerp(f.opacity ?? 1, b.opacity ?? 1, t),
      };
    }
    default:
      return b;
  }
}

/**
 * Morphs smoothly from the currently displayed `ChartScene` to a newly computed target `ChartScene`
 * across data updates, range switches, smoothing toggles, and Dark/Light theme transitions.
 */
export function interpolateChartScenes(
  from: ChartScene,
  to: ChartScene,
  rawProgress: number,
): ChartScene {
  const t = easeOutApple(clamp01(rawProgress));
  if (t >= 0.999 || from.empty || to.empty) return to;

  // Group previous commands by kind so adding/removing a series never shifts indices across unrelated kinds.
  const buckets = new Map<SceneDrawCommand['kind'], SceneDrawCommand[]>();
  for (const cmd of from.commands) {
    const list = buckets.get(cmd.kind);
    if (list) list.push(cmd);
    else buckets.set(cmd.kind, [cmd]);
  }
  const cursors = new Map<SceneDrawCommand['kind'], number>();

  const commands: SceneDrawCommand[] = to.commands.map((targetCmd) => {
    if (targetCmd.kind === 'clip-rect' || targetCmd.kind === 'clip-pop') return targetCmd;
    const list = buckets.get(targetCmd.kind);
    const idx = cursors.get(targetCmd.kind) ?? 0;
    cursors.set(targetCmd.kind, idx + 1);
    const prevCmd = list?.[idx];
    if (!prevCmd) {
      return { ...targetCmd, opacity: (targetCmd.opacity ?? 1) * t };
    }
    return interpolateCommand(prevCmd, targetCmd, t);
  });

  // Smoothly fade out departing hover overlays (crosshair lines & focus dots) when leaving hover.
  for (const kind of ['line', 'circle'] as const) {
    const list = buckets.get(kind);
    const used = cursors.get(kind) ?? 0;
    if (!list || used >= list.length) continue;
    for (let i = used; i < list.length; i++) {
      const departing = list[i]!;
      if (departing.kind === 'line' || departing.kind === 'circle') {
        const nextOpacity = (departing.opacity ?? 1) * (1 - t);
        if (nextOpacity > 0.01) {
          commands.push({ ...departing, opacity: nextOpacity });
        }
      }
    }
  }

  return {
    ...to,
    gradients: interpolateGradients(from.gradients, to.gradients, t),
    commands,
  };
}
