/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { PathCommand } from './curves.js';
import type { ChartTooltipPayload } from './types.js';

export interface SceneLinearGradient {
  readonly id: string;
  readonly kind: 'linear';
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly stops: readonly { readonly offset: number; readonly color: string }[];
}

export interface SceneRadialGradient {
  readonly id: string;
  readonly kind: 'radial';
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly stops: readonly { readonly offset: number; readonly color: string }[];
}

export type SceneGradient = SceneLinearGradient | SceneRadialGradient;

export type ScenePaint = string | { readonly gradientId: string };

export type SceneDrawCommand =
  | {
      readonly kind: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius?: number | readonly [number, number, number, number];
      readonly fill?: ScenePaint;
      readonly stroke?: string;
      readonly strokeWidth?: number;
      readonly opacity?: number;
      readonly hatch?: string;
    }
  | {
      readonly kind: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly stroke: string;
      readonly strokeWidth?: number;
      readonly dash?: readonly number[];
      readonly lineCap?: 'butt' | 'round' | 'square';
      readonly opacity?: number;
    }
  | {
      readonly kind: 'path';
      readonly commands: readonly PathCommand[];
      readonly fill?: ScenePaint;
      readonly stroke?: string;
      readonly strokeWidth?: number;
      readonly dash?: readonly number[];
      readonly lineCap?: 'butt' | 'round' | 'square';
      readonly lineJoin?: 'miter' | 'round' | 'bevel';
      readonly opacity?: number;
    }
  | {
      readonly kind: 'circle';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly fill?: ScenePaint;
      readonly stroke?: string;
      readonly strokeWidth?: number;
      readonly opacity?: number;
    }
  | {
      readonly kind: 'arc';
      readonly cx: number;
      readonly cy: number;
      readonly radius: number;
      readonly startAngle: number;
      readonly endAngle: number;
      readonly stroke: string;
      readonly strokeWidth: number;
      readonly lineCap?: 'butt' | 'round';
      readonly opacity?: number;
    }
  | {
      readonly kind: 'wedge';
      readonly cx: number;
      readonly cy: number;
      readonly innerRadius: number;
      readonly outerRadius: number;
      readonly startAngle: number;
      readonly endAngle: number;
      readonly cornerRadius?: number;
      readonly fill: ScenePaint;
      readonly stroke?: string;
      readonly strokeWidth?: number;
      readonly opacity?: number;
    }
  | {
      readonly kind: 'polygon';
      readonly points: readonly { readonly x: number; readonly y: number }[];
      readonly fill?: ScenePaint;
      readonly stroke?: string;
      readonly strokeWidth?: number;
      readonly opacity?: number;
    }
  | {
      readonly kind: 'text';
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly fill: string;
      readonly size: number;
      readonly weight?: number;
      readonly mono?: boolean;
      readonly align?: 'left' | 'center' | 'right';
      readonly baseline?: 'top' | 'middle' | 'bottom' | 'alphabetic';
      readonly opacity?: number;
      readonly maxWidth?: number;
    }
  | {
      readonly kind: 'clip-rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius?: number;
    }
  | {
      readonly kind: 'clip-pop';
    };

export type ChartHitTarget =
  | {
      readonly kind: 'column';
      readonly x: number;
      readonly halfWidth: number;
      readonly tooltip: ChartTooltipPayload;
    }
  | {
      readonly kind: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly tooltip: ChartTooltipPayload;
    }
  | {
      readonly kind: 'point';
      readonly cx: number;
      readonly cy: number;
      readonly radius: number;
      readonly tooltip: ChartTooltipPayload;
    }
  | {
      readonly kind: 'wedge';
      readonly cx: number;
      readonly cy: number;
      readonly innerRadius: number;
      readonly outerRadius: number;
      readonly startAngle: number;
      readonly endAngle: number;
      readonly tooltip: ChartTooltipPayload;
    };

export interface ChartLegendEntry {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly valueText?: string;
  readonly hidden?: boolean;
}

export interface ChartPlotBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface ChartScene {
  readonly width: number;
  readonly height: number;
  readonly plot: ChartPlotBounds;
  readonly gradients: readonly SceneGradient[];
  readonly commands: readonly SceneDrawCommand[];
  readonly hitTargets: readonly ChartHitTarget[];
  readonly legend: readonly ChartLegendEntry[];
  readonly ariaSummary: string;
  readonly empty?: boolean;
}

function normalizeAngle(rad: number): number {
  const tau = Math.PI * 2;
  let a = rad % tau;
  if (a < 0) a += tau;
  return a;
}

function angleInArc(angle: number, start: number, end: number): boolean {
  const span = end - start;
  if (span >= Math.PI * 2 - 1e-4) return true;
  const rel = normalizeAngle(angle - start);
  return rel <= span + 1e-4;
}

/** Spatial hit-test returning the index of the best matching datum under `(x, y)` in logical pixels. */
export function hitTestChartScene(scene: ChartScene, x: number, y: number): number | null {
  const targets = scene.hitTargets;
  if (targets.length === 0) return null;

  // 1. Exact rect / wedge hits take priority (bars, treemap tiles, timeline segments, pie wedges).
  let bestRectIdx: number | null = null;
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    if (target.kind === 'rect') {
      if (
        x >= target.x &&
        x <= target.x + target.width &&
        y >= target.y &&
        y <= target.y + target.height
      ) {
        bestRectIdx = i;
      }
    } else if (target.kind === 'wedge') {
      const dx = x - target.cx;
      const dy = y - target.cy;
      const dist = Math.hypot(dx, dy);
      if (dist >= Math.max(0, target.innerRadius - 4) && dist <= target.outerRadius + 6) {
        const angle = Math.atan2(dy, dx);
        if (angleInArc(angle, target.startAngle, target.endAngle)) {
          return i;
        }
      }
    }
  }
  if (bestRectIdx !== null) return bestRectIdx;

  // 2. Nearest point hit (scatter, bubble, radar vertices).
  let bestPointIdx: number | null = null;
  let bestPointDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    if (target.kind !== 'point') continue;
    const dist = Math.hypot(x - target.cx, y - target.cy);
    const maxHit = Math.max(20, target.radius + 10);
    if (dist <= maxHit && dist < bestPointDist) {
      bestPointDist = dist;
      bestPointIdx = i;
    }
  }
  if (bestPointIdx !== null) return bestPointIdx;

  // 3. Nearest column hit (O(log N) binary search when columns are sorted by X, fallback to linear).
  if (
    x >= scene.plot.left - 18 &&
    x <= scene.plot.right + 18 &&
    y >= scene.plot.top - 16 &&
    y <= scene.plot.bottom + 24
  ) {
    if (
      targets.length > 8 &&
      targets[0]!.kind === 'column' &&
      targets[targets.length - 1]!.kind === 'column'
    ) {
      let lo = 0;
      let hi = targets.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const t = targets[mid]!;
        if (t.kind !== 'column') break;
        if (t.x < x) lo = mid + 1;
        else hi = mid;
      }
      const candA = targets[lo];
      const candB = lo > 0 ? targets[lo - 1] : undefined;
      if (candA?.kind === 'column') {
        if (candB?.kind === 'column' && Math.abs(x - candB.x) < Math.abs(x - candA.x)) {
          return lo - 1;
        }
        return lo;
      }
    }

    let bestColIdx: number | null = null;
    let bestColDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]!;
      if (target.kind !== 'column') continue;
      const dist = Math.abs(x - target.x);
      if (dist < bestColDist) {
        bestColDist = dist;
        bestColIdx = i;
      }
    }
    if (bestColIdx !== null) return bestColIdx;
  }

  return null;
}

export function createEmptyScene(width: number, height: number, message: string): ChartScene {
  return {
    width,
    height,
    plot: { left: 0, top: 0, right: width, bottom: height, width, height },
    gradients: [],
    commands: [],
    hitTargets: [],
    legend: [],
    ariaSummary: message,
    empty: true,
  };
}
