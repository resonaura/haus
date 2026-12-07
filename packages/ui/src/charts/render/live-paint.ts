/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  buildAreaCommands,
  buildCurveCommands,
  type PathCommand,
  type ScreenPoint,
} from '../core/curves.js';
import { withChartAlpha } from '../core/palette.js';
import type { Canvas2dLike, CanvasElementLike } from './canvas.js';

export interface LiveStreamSample {
  readonly time: number;
  readonly value: number | null;
}

export interface LiveBuiltSegments {
  readonly segments: readonly (readonly ScreenPoint[])[];
  readonly tip: ScreenPoint | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Evaluates a cubic Bezier segment's exact Y at `targetX` so the beacon dot stays sub-pixel locked to the curve. */
function evaluateCurveYAtX(commands: readonly PathCommand[], targetX: number): number | null {
  let cx = 0;
  let cy = 0;
  let fallbackY: number | null = null;
  let fallbackDist = Number.POSITIVE_INFINITY;

  for (const cmd of commands) {
    if (cmd.op === 'M') {
      cx = cmd.x;
      cy = cmd.y;
      const dist = Math.abs(cx - targetX);
      if (dist < fallbackDist) {
        fallbackDist = dist;
        fallbackY = cy;
      }
    } else if (cmd.op === 'L') {
      const x0 = cx;
      const y0 = cy;
      cx = cmd.x;
      cy = cmd.y;
      if (targetX >= x0 - 0.5 && targetX <= cx + 0.5 && cx > x0) {
        const u = clamp((targetX - x0) / (cx - x0), 0, 1);
        return y0 + (cy - y0) * u;
      }
      const dist = Math.abs(cx - targetX);
      if (dist < fallbackDist) {
        fallbackDist = dist;
        fallbackY = cy;
      }
    } else if (cmd.op === 'C') {
      const x0 = cx;
      const y0 = cy;
      cx = cmd.x;
      cy = cmd.y;
      if (targetX >= x0 - 0.5 && targetX <= cx + 0.5 && cx > x0) {
        // Monotonic in X (Fritsch-Carlson): 10 bisection steps resolve targetX to < 0.001px.
        let lo = 0;
        let hi = 1;
        for (let iter = 0; iter < 10; iter++) {
          const mid = (lo + hi) * 0.5;
          const m = 1 - mid;
          const bx =
            m * m * m * x0 +
            3 * m * m * mid * cmd.cx1 +
            3 * m * mid * mid * cmd.cx2 +
            mid * mid * mid * cx;
          if (bx < targetX) lo = mid;
          else hi = mid;
        }
        const u = (lo + hi) * 0.5;
        const m = 1 - u;
        return m * m * m * y0 + 3 * m * m * u * cmd.cy1 + 3 * m * u * u * cmd.cy2 + u * u * u * cy;
      }
      const dist = Math.abs(cx - targetX);
      if (dist < fallbackDist) {
        fallbackDist = dist;
        fallbackY = cy;
      }
    }
  }
  return fallbackDist <= 12 ? fallbackY : null;
}

/** Maps rolling samples around `playheadTime` into smooth screen-space polylines with edge overshoot. */
export function buildLiveStreamSegments(
  samples: readonly LiveStreamSample[],
  playheadTime: number,
  windowMs: number,
  width: number,
  height: number,
  minVal: number,
  maxVal: number,
  rightPad: number,
  gapBreakMs: number,
  smoothing = 0.55,
): LiveBuiltSegments {
  const plotW = Math.max(8, width - rightPad);
  const padTop = 5;
  const padBottom = 4;
  const plotH = Math.max(6, height - padTop - padBottom);
  const span = Math.max(1e-6, maxVal - minVal);
  const xFor = (t: number) => plotW - ((playheadTime - t) / windowMs) * plotW;
  const yFor = (v: number) => padTop + (1 - clamp((v - minVal) / span, 0, 1)) * plotH;

  const minTime = playheadTime - windowMs - gapBreakMs;
  const maxTime = playheadTime + gapBreakMs;
  const segments: ScreenPoint[][] = [];
  let current: ScreenPoint[] = [];
  let lastT: number | undefined;

  for (const sample of samples) {
    if (sample.time < minTime) continue;
    if (sample.time > maxTime) {
      if (current.length > 0 && sample.value !== null && Number.isFinite(sample.value)) {
        if (lastT === undefined || sample.time - lastT <= gapBreakMs) {
          current.push({ x: xFor(sample.time), y: yFor(sample.value) });
        }
      }
      break;
    }
    if (sample.value === null || !Number.isFinite(sample.value)) {
      if (current.length >= 2) segments.push(current);
      current = [];
      lastT = undefined;
      continue;
    }
    if (lastT !== undefined && sample.time - lastT > gapBreakMs) {
      if (current.length >= 2) segments.push(current);
      current = [];
    }
    current.push({ x: xFor(sample.time), y: yFor(sample.value) });
    lastT = sample.time;
  }
  if (current.length >= 2) segments.push(current);

  let tip: ScreenPoint | null = null;
  const lastSeg = segments.at(-1);
  if (lastSeg && lastSeg.length >= 2) {
    const curve = buildCurveCommands(lastSeg, 'smooth', smoothing);
    const exactY = evaluateCurveYAtX(curve, plotW);
    if (exactY !== null) {
      tip = { x: plotW, y: clamp(exactY, padTop, padTop + plotH) };
    }
  }
  return { segments, tip };
}

function traceCommands(ctx: Canvas2dLike, commands: readonly PathCommand[]): void {
  ctx.beginPath();
  for (const cmd of commands) {
    if (cmd.op === 'M') ctx.moveTo(cmd.x, cmd.y);
    else if (cmd.op === 'L') ctx.lineTo(cmd.x, cmd.y);
    else if (cmd.op === 'C') ctx.bezierCurveTo(cmd.cx1, cmd.cy1, cmd.cx2, cmd.cy2, cmd.x, cmd.y);
    else ctx.closePath();
  }
}

export function paintLiveSparkline(
  canvas: CanvasElementLike,
  params: {
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
    readonly samples: readonly LiveStreamSample[];
    readonly playheadTime: number;
    readonly windowMs: number;
    readonly min: number;
    readonly max: number;
    readonly strokeColor: string;
    readonly isDark: boolean;
    readonly smoothing: number;
    readonly fillArea: boolean;
    readonly showBeacon: boolean;
    readonly opacity: number;
  },
): void {
  const { width, height, dpr, strokeColor, isDark, smoothing, fillArea, showBeacon, opacity } =
    params;
  const pixelW = Math.max(1, Math.round(width * dpr));
  const pixelH = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pixelW) canvas.width = pixelW;
  if (canvas.height !== pixelH) canvas.height = pixelH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const rightPad = showBeacon ? 9 : 2;
  const plotW = Math.max(8, width - rightPad);
  const baselineY = height - 2;
  const { segments, tip } = buildLiveStreamSegments(
    params.samples,
    params.playheadTime,
    params.windowMs,
    width,
    height,
    params.min,
    params.max,
    rightPad,
    25_000,
    smoothing,
  );

  ctx.save();
  ctx.clearRect(0, 0, pixelW, pixelH);
  ctx.scale(dpr, dpr);
  ctx.globalAlpha = clamp(opacity, 0, 1);

  if (segments.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, height);
    ctx.clip();

    const strokeInk = withChartAlpha(strokeColor, isDark ? 0.88 : 0.84);
    const fillGrad = fillArea ? ctx.createLinearGradient(0, 4, 0, baselineY) : null;
    if (fillGrad) {
      fillGrad.addColorStop(0, withChartAlpha(strokeColor, isDark ? 0.17 : 0.12));
      fillGrad.addColorStop(0.78, withChartAlpha(strokeColor, isDark ? 0.035 : 0.025));
      fillGrad.addColorStop(1, withChartAlpha(strokeColor, 0));
    }

    for (const seg of segments) {
      if (fillGrad) {
        const areaCmds = buildAreaCommands(seg, baselineY, 'smooth', smoothing);
        traceCommands(ctx, areaCmds);
        ctx.fillStyle = fillGrad;
        ctx.fill();
      }
      const lineCmds = buildCurveCommands(seg, 'smooth', smoothing);
      traceCommands(ctx, lineCmds);
      ctx.strokeStyle = strokeInk;
      ctx.lineWidth = 1.85;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }

  if (showBeacon && tip) {
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = withChartAlpha(strokeColor, isDark ? 0.24 : 0.18);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 2.35, 0, Math.PI * 2);
    ctx.fillStyle = strokeColor;
    ctx.fill();
  }

  ctx.restore();
  canvas.flush?.();
}
