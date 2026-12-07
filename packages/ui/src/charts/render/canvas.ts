/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { PathCommand } from '../core/curves.js';
import type { ChartScene, SceneDrawCommand, SceneGradient, ScenePaint } from '../core/scene.js';

export interface Canvas2dLike {
  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(offset: number, color: string): void };
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): { addColorStop(offset: number, color: string): void };
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  globalAlpha: number;
  font: string;
  textAlign: string;
  textBaseline: string;
}

export interface CanvasElementLike {
  width: number;
  height: number;
  getContext(id: '2d'): Canvas2dLike | null;
  flush?(): void;
}

function traceRoundedRect(
  ctx: Canvas2dLike,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number | readonly [number, number, number, number] | undefined,
): void {
  const [tl, tr, br, bl] =
    radius === undefined
      ? [0, 0, 0, 0]
      : typeof radius === 'number'
        ? [radius, radius, radius, radius]
        : radius;
  const maxR = Math.min(w / 2, h / 2);
  const rTL = Math.max(0, Math.min(tl, maxR));
  const rTR = Math.max(0, Math.min(tr, maxR));
  const rBR = Math.max(0, Math.min(br, maxR));
  const rBL = Math.max(0, Math.min(bl, maxR));

  ctx.beginPath();
  ctx.moveTo(x + rTL, y);
  ctx.lineTo(x + w - rTR, y);
  if (rTR > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + rTR);
  ctx.lineTo(x + w, y + h - rBR);
  if (rBR > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - rBR, y + h);
  ctx.lineTo(x + rBL, y + h);
  if (rBL > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - rBL);
  ctx.lineTo(x, y + rTL);
  if (rTL > 0) ctx.quadraticCurveTo(x, y, x + rTL, y);
  ctx.closePath();
}

function tracePathCommands(ctx: Canvas2dLike, commands: readonly PathCommand[]): void {
  ctx.beginPath();
  for (const cmd of commands) {
    if (cmd.op === 'M') ctx.moveTo(cmd.x, cmd.y);
    else if (cmd.op === 'L') ctx.lineTo(cmd.x, cmd.y);
    else if (cmd.op === 'C') ctx.bezierCurveTo(cmd.cx1, cmd.cy1, cmd.cx2, cmd.cy2, cmd.x, cmd.y);
    else ctx.closePath();
  }
}

function traceWedge(
  ctx: Canvas2dLike,
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  start: number,
  end: number,
  cornerRadius = 0,
): void {
  const sweep = end - start;
  const thickness = outerR - innerR;
  const pt = (r: number, a: number): readonly [number, number] => [
    cx + Math.cos(a) * r,
    cy + Math.sin(a) * r,
  ];

  ctx.beginPath();
  if (cornerRadius <= 0.5 || sweep <= 0.08 || thickness <= 6 || sweep >= Math.PI * 1.98) {
    ctx.arc(cx, cy, outerR, start, end, false);
    if (innerR > 0.5) {
      ctx.arc(cx, cy, innerR, end, start, true);
    } else {
      ctx.lineTo(cx, cy);
    }
    ctx.closePath();
    return;
  }

  const rOut = Math.min(cornerRadius, thickness * 0.42, sweep * outerR * 0.34);
  const dOut = rOut / Math.max(1, outerR);

  if (innerR <= 0.5) {
    const [sx, sy] = pt(outerR - rOut, start);
    const [scx, scy] = pt(outerR, start);
    const [sax, say] = pt(outerR, start + dOut);
    const [ecx, ecy] = pt(outerR, end);
    const [ex, ey] = pt(outerR - rOut, end);
    ctx.moveTo(cx, cy);
    ctx.lineTo(sx, sy);
    ctx.quadraticCurveTo(scx, scy, sax, say);
    ctx.arc(cx, cy, outerR, start + dOut, end - dOut, false);
    ctx.quadraticCurveTo(ecx, ecy, ex, ey);
    ctx.closePath();
    return;
  }

  const rIn = Math.min(cornerRadius * 0.82, thickness * 0.42, sweep * innerR * 0.34);
  const dIn = rIn / Math.max(1, innerR);

  const [oStartX, oStartY] = pt(outerR - rOut, start);
  const [oStartCx, oStartCy] = pt(outerR, start);
  const [oStartArcX, oStartArcY] = pt(outerR, start + dOut);
  const [oEndCx, oEndCy] = pt(outerR, end);
  const [oEndX, oEndY] = pt(outerR - rOut, end);
  const [iEndX, iEndY] = pt(innerR + rIn, end);
  const [iEndCx, iEndCy] = pt(innerR, end);
  const [iEndArcX, iEndArcY] = pt(innerR, end - dIn);
  const [iStartCx, iStartCy] = pt(innerR, start);
  const [iStartX, iStartY] = pt(innerR + rIn, start);

  ctx.moveTo(oStartX, oStartY);
  ctx.quadraticCurveTo(oStartCx, oStartCy, oStartArcX, oStartArcY);
  ctx.arc(cx, cy, outerR, start + dOut, end - dOut, false);
  ctx.quadraticCurveTo(oEndCx, oEndCy, oEndX, oEndY);
  ctx.lineTo(iEndX, iEndY);
  ctx.quadraticCurveTo(iEndCx, iEndCy, iEndArcX, iEndArcY);
  ctx.arc(cx, cy, innerR, end - dIn, start + dIn, true);
  ctx.quadraticCurveTo(iStartCx, iStartCy, iStartX, iStartY);
  ctx.closePath();
}

function resolvePaint(
  paint: ScenePaint | undefined,
  gradients: ReadonlyMap<string, unknown>,
): unknown {
  if (!paint) return undefined;
  if (typeof paint === 'string') return paint;
  return gradients.get(paint.gradientId);
}

function drawHatchOverlay(
  ctx: Canvas2dLike,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  const step = 7;
  for (let offset = -h; offset < w + h; offset += step) {
    ctx.beginPath();
    ctx.moveTo(x + offset, y + h);
    ctx.lineTo(x + offset + h, y);
    ctx.stroke();
  }
  ctx.restore();
}

function buildFontString(
  size: number,
  weight: number | undefined,
  mono: boolean | undefined,
  fontSans: string,
  fontMono: string,
): string {
  const family = mono ? fontMono : fontSans;
  return `${weight ?? 400} ${size}px ${family}`;
}

/**
 * Paints a compiled `ChartScene` onto any standard 2D canvas (Skia `@napi-rs/canvas`
 * in GPUIX or HTML5 `<canvas>` in Electron/Web) at native Retina DPR.
 */
export function paintChartSceneToCanvas(
  canvas: CanvasElementLike,
  scene: ChartScene,
  options: {
    readonly dpr: number;
    readonly fontSans?: string;
    readonly fontMono?: string;
  },
): boolean {
  const dpr = Math.max(1, Math.min(3, options.dpr || 1));
  const pixelW = Math.max(1, Math.round(scene.width * dpr));
  const pixelH = Math.max(1, Math.round(scene.height * dpr));
  if (canvas.width !== pixelW) canvas.width = pixelW;
  if (canvas.height !== pixelH) canvas.height = pixelH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  const fontSans =
    options.fontSans ??
    '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif';
  const fontMono = options.fontMono ?? '"SF Mono", Menlo, Consolas, monospace';

  ctx.save();
  ctx.clearRect(0, 0, pixelW, pixelH);
  ctx.scale(dpr, dpr);

  const gradMap = new Map<string, unknown>();
  for (const def of scene.gradients as readonly SceneGradient[]) {
    const grad =
      def.kind === 'linear'
        ? ctx.createLinearGradient(def.x1, def.y1, def.x2, def.y2)
        : ctx.createRadialGradient(def.cx, def.cy, 0, def.cx, def.cy, Math.max(1, def.r));
    for (const stop of def.stops) {
      grad.addColorStop(Math.max(0, Math.min(1, stop.offset)), stop.color);
    }
    gradMap.set(def.id, grad);
  }

  for (const cmd of scene.commands as readonly SceneDrawCommand[]) {
    if (cmd.kind === 'clip-rect') {
      ctx.save();
      traceRoundedRect(ctx, cmd.x, cmd.y, cmd.width, cmd.height, cmd.radius);
      ctx.clip();
      continue;
    }
    if (cmd.kind === 'clip-pop') {
      ctx.restore();
      continue;
    }

    ctx.save();
    if ('opacity' in cmd && cmd.opacity !== undefined) {
      ctx.globalAlpha = Math.max(0, Math.min(1, cmd.opacity));
    }

    switch (cmd.kind) {
      case 'rect': {
        traceRoundedRect(ctx, cmd.x, cmd.y, cmd.width, cmd.height, cmd.radius);
        const fill = resolvePaint(cmd.fill, gradMap);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (cmd.hatch) {
          drawHatchOverlay(ctx, cmd.x, cmd.y, cmd.width, cmd.height, cmd.hatch);
        }
        if (cmd.stroke && (cmd.strokeWidth ?? 1) > 0) {
          ctx.strokeStyle = cmd.stroke;
          ctx.lineWidth = cmd.strokeWidth ?? 1;
          ctx.setLineDash([]);
          ctx.stroke();
        }
        break;
      }
      case 'line': {
        ctx.beginPath();
        ctx.moveTo(cmd.x1, cmd.y1);
        ctx.lineTo(cmd.x2, cmd.y2);
        ctx.strokeStyle = cmd.stroke;
        ctx.lineWidth = cmd.strokeWidth ?? 1;
        ctx.lineCap = cmd.lineCap ?? 'butt';
        ctx.setLineDash(cmd.dash ? [...cmd.dash] : []);
        ctx.stroke();
        break;
      }
      case 'path': {
        tracePathCommands(ctx, cmd.commands);
        const fill = resolvePaint(cmd.fill, gradMap);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (cmd.stroke) {
          ctx.strokeStyle = cmd.stroke;
          ctx.lineWidth = cmd.strokeWidth ?? 2;
          ctx.lineCap = cmd.lineCap ?? 'round';
          ctx.lineJoin = cmd.lineJoin ?? 'round';
          ctx.setLineDash(cmd.dash ? [...cmd.dash] : []);
          ctx.stroke();
        }
        break;
      }
      case 'circle': {
        ctx.beginPath();
        ctx.arc(cmd.cx, cmd.cy, Math.max(0.5, cmd.r), 0, Math.PI * 2);
        const fill = resolvePaint(cmd.fill, gradMap);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (cmd.stroke) {
          ctx.strokeStyle = cmd.stroke;
          ctx.lineWidth = cmd.strokeWidth ?? 1.5;
          ctx.setLineDash([]);
          ctx.stroke();
        }
        break;
      }
      case 'arc': {
        ctx.beginPath();
        ctx.arc(cmd.cx, cmd.cy, Math.max(1, cmd.radius), cmd.startAngle, cmd.endAngle, false);
        ctx.strokeStyle = cmd.stroke;
        ctx.lineWidth = cmd.strokeWidth;
        ctx.lineCap = cmd.lineCap ?? 'round';
        ctx.setLineDash([]);
        ctx.stroke();
        break;
      }
      case 'wedge': {
        traceWedge(
          ctx,
          cmd.cx,
          cmd.cy,
          cmd.innerRadius,
          cmd.outerRadius,
          cmd.startAngle,
          cmd.endAngle,
          cmd.cornerRadius ?? 0,
        );
        const fill = resolvePaint(cmd.fill, gradMap);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (cmd.stroke) {
          ctx.strokeStyle = cmd.stroke;
          ctx.lineWidth = cmd.strokeWidth ?? 1;
          ctx.stroke();
        }
        break;
      }
      case 'polygon': {
        if (cmd.points.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(cmd.points[0]!.x, cmd.points[0]!.y);
          for (let i = 1; i < cmd.points.length; i++) {
            ctx.lineTo(cmd.points[i]!.x, cmd.points[i]!.y);
          }
          ctx.closePath();
          const fill = resolvePaint(cmd.fill, gradMap);
          if (fill) {
            ctx.fillStyle = fill;
            ctx.fill();
          }
          if (cmd.stroke) {
            ctx.strokeStyle = cmd.stroke;
            ctx.lineWidth = cmd.strokeWidth ?? 1.5;
            ctx.lineJoin = 'round';
            ctx.stroke();
          }
        }
        break;
      }
      case 'text': {
        ctx.fillStyle = cmd.fill;
        ctx.font = buildFontString(cmd.size, cmd.weight, cmd.mono, fontSans, fontMono);
        ctx.textAlign = cmd.align ?? 'left';
        ctx.textBaseline = cmd.baseline ?? 'alphabetic';
        if (cmd.maxWidth !== undefined && cmd.maxWidth > 4) {
          ctx.fillText(cmd.text, cmd.x, cmd.y, cmd.maxWidth);
        } else {
          ctx.fillText(cmd.text, cmd.x, cmd.y);
        }
        break;
      }
    }
    ctx.restore();
  }

  ctx.restore();
  canvas.flush?.();
  return true;
}
