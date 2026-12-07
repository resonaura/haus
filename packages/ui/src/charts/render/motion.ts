/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ChartScene, SceneDrawCommand } from '../core/scene.js';
import type { ChartKind } from '../core/types.js';
import { easeOutApple, interpolateChartScenes } from './morph.js';

export { easeOutApple, interpolateChartScenes };

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function staggeredProgress(globalT: number, index: number, total: number, spread = 0.28): number {
  if (total <= 1) return easeOutApple(globalT);
  const start = (index / Math.max(1, total - 1)) * spread;
  const local = clamp01((globalT - start) / Math.max(0.05, 1 - spread));
  return easeOutApple(local);
}

function isInsidePlot(x: number, y: number, scene: ChartScene): boolean {
  const p = scene.plot;
  return x >= p.left - 8 && x <= p.right + 8 && y >= p.top - 12 && y <= p.bottom + 12;
}

function withCmdOpacity(cmd: SceneDrawCommand, factor: number): SceneDrawCommand {
  if (cmd.kind === 'clip-rect' || cmd.kind === 'clip-pop') return cmd;
  return { ...cmd, opacity: (cmd.opacity ?? 1) * factor };
}

/**
 * Produces an intermediate reveal frame (`rawProgress` in `[0, 1]`) for any of the 16 chart kinds
 * without mutating the compiled target scene.
 */
export function applyEntranceToScene(
  scene: ChartScene,
  kind: ChartKind,
  rawProgress: number,
): ChartScene {
  const t = clamp01(rawProgress);
  if (t >= 0.999 || scene.empty) return scene;

  const eased = easeOutApple(t);
  const chromeFade = easeOutApple(clamp01(t / 0.42));
  const p = scene.plot;

  if (
    kind === 'line' ||
    kind === 'area' ||
    kind === 'mixed' ||
    kind === 'sparkline' ||
    kind === 'timeline'
  ) {
    const revealW = Math.max(0, (p.width + 12) * eased);
    const out: SceneDrawCommand[] = [];
    let clipDepth = 0;

    for (const cmd of scene.commands) {
      if (cmd.kind === 'clip-rect') {
        clipDepth += 1;
        out.push({
          ...cmd,
          width: Math.min(cmd.width, Math.max(0, p.left - cmd.x + revealW)),
        });
        continue;
      }
      if (cmd.kind === 'clip-pop') {
        clipDepth = Math.max(0, clipDepth - 1);
        out.push(cmd);
        continue;
      }
      if (clipDepth > 0) {
        out.push(cmd);
        continue;
      }
      if (cmd.kind === 'circle' && isInsidePlot(cmd.cx, cmd.cy, scene)) {
        const xFrac = clamp01((cmd.cx - p.left) / Math.max(1, p.width));
        const dotT = clamp01((eased - xFrac * 0.85) / 0.18);
        out.push({
          ...cmd,
          r: Math.max(0.5, cmd.r * (0.25 + 0.75 * dotT)),
          opacity: (cmd.opacity ?? 1) * dotT,
        });
        continue;
      }
      if (cmd.kind === 'path' || cmd.kind === 'rect') {
        out.push({
          kind: 'clip-rect',
          x: p.left - 4,
          y: p.top - 12,
          width: revealW,
          height: p.height + 24,
        });
        out.push(cmd);
        out.push({ kind: 'clip-pop' });
        continue;
      }
      out.push(withCmdOpacity(cmd, chromeFade));
    }
    return { ...scene, commands: out };
  }

  if (kind === 'bar' || kind === 'histogram' || kind === 'waterfall') {
    const rects = scene.commands.filter(
      (c): c is Extract<SceneDrawCommand, { kind: 'rect' }> => c.kind === 'rect',
    );
    const horizontal =
      kind === 'bar' &&
      rects.length > 0 &&
      rects.every((r) => Math.abs(r.x - p.left) <= 2.5 || r.width > r.height);
    let rectIdx = 0;
    const out: SceneDrawCommand[] = [];
    for (const cmd of scene.commands) {
      if (cmd.kind === 'rect') {
        const k = staggeredProgress(t, rectIdx++, rects.length, 0.26);
        if (horizontal) {
          out.push({
            ...cmd,
            width: Math.max(0.5, cmd.width * k),
            opacity: (cmd.opacity ?? 1) * clamp01(k * 1.4),
          });
        } else {
          const anchorY =
            Math.abs(cmd.y + cmd.height - p.bottom) <= 2.5
              ? p.bottom
              : Math.abs(cmd.y - p.top) <= 2.5
                ? p.top
                : cmd.y + cmd.height;
          const h = Math.max(0.5, cmd.height * k);
          const y = anchorY >= cmd.y + cmd.height - 1 ? anchorY - h : anchorY;
          out.push({ ...cmd, y, height: h, opacity: (cmd.opacity ?? 1) * clamp01(k * 1.4) });
        }
        continue;
      }
      if (cmd.kind === 'path') {
        const revealW = Math.max(0, (p.width + 8) * eased);
        out.push({
          kind: 'clip-rect',
          x: p.left - 4,
          y: p.top - 8,
          width: revealW,
          height: p.height + 16,
        });
        out.push(cmd);
        out.push({ kind: 'clip-pop' });
        continue;
      }
      out.push(withCmdOpacity(cmd, chromeFade));
    }
    return { ...scene, commands: out };
  }

  if (kind === 'pie' || kind === 'donut') {
    const scale = 0.92 + 0.08 * eased;
    const textFade = easeOutApple(clamp01((t - 0.2) / 0.6));
    const originAngle = -Math.PI / 2;
    const out: SceneDrawCommand[] = scene.commands.map((cmd) => {
      if (cmd.kind === 'wedge') {
        const s = originAngle + (cmd.startAngle - originAngle) * eased;
        const e = originAngle + (cmd.endAngle - originAngle) * eased;
        return {
          ...cmd,
          innerRadius: cmd.innerRadius * scale,
          outerRadius: cmd.outerRadius * scale,
          startAngle: s,
          endAngle: Math.max(s + 0.001, e),
          opacity: (cmd.opacity ?? 1) * clamp01(t * 2.2),
        };
      }
      if (cmd.kind === 'text') {
        return { ...cmd, opacity: (cmd.opacity ?? 1) * textFade };
      }
      return cmd;
    });
    return { ...scene, commands: out };
  }

  if (kind === 'radial') {
    const arcs = scene.commands.filter((c) => c.kind === 'arc');
    const ringCount = Math.max(1, Math.floor(arcs.length / 2));
    let arcSeen = 0;
    const textFade = easeOutApple(clamp01((t - 0.18) / 0.62));
    const out: SceneDrawCommand[] = scene.commands.map((cmd) => {
      if (cmd.kind === 'arc') {
        const idx = arcSeen++;
        const isTrack = idx % 2 === 0;
        if (isTrack) {
          return { ...cmd, opacity: (cmd.opacity ?? 1) * chromeFade };
        }
        const ringIdx = Math.floor(idx / 2);
        const k = staggeredProgress(t, ringIdx, ringCount, 0.24);
        const sweep = cmd.endAngle - cmd.startAngle;
        return {
          ...cmd,
          endAngle: cmd.startAngle + sweep * k,
          opacity: (cmd.opacity ?? 1) * clamp01(k * 2.4),
        };
      }
      if (cmd.kind === 'text') {
        return { ...cmd, opacity: (cmd.opacity ?? 1) * textFade };
      }
      return cmd;
    });
    return { ...scene, commands: out };
  }

  if (kind === 'radar') {
    const cx = p.left + p.width / 2;
    const cy = p.top + p.height / 2;
    const scale = 0.14 + 0.86 * eased;
    const out: SceneDrawCommand[] = scene.commands.map((cmd) => {
      if (cmd.kind === 'polygon' && cmd.fill) {
        return {
          ...cmd,
          points: cmd.points.map((pt) => ({
            x: cx + (pt.x - cx) * scale,
            y: cy + (pt.y - cy) * scale,
          })),
          opacity: (cmd.opacity ?? 1) * eased,
        };
      }
      if (cmd.kind === 'circle') {
        return {
          ...cmd,
          cx: cx + (cmd.cx - cx) * scale,
          cy: cy + (cmd.cy - cy) * scale,
          r: Math.max(0.5, cmd.r * eased),
          opacity: (cmd.opacity ?? 1) * eased,
        };
      }
      return withCmdOpacity(cmd, chromeFade);
    });
    return { ...scene, commands: out };
  }

  const totalShapes = scene.commands.filter((c) => c.kind === 'circle' || c.kind === 'rect').length;
  let shapeIdx = 0;
  const out: SceneDrawCommand[] = scene.commands.map((cmd) => {
    if (cmd.kind === 'circle') {
      const k = staggeredProgress(t, shapeIdx++, totalShapes, 0.28);
      return {
        ...cmd,
        r: Math.max(0.5, cmd.r * (0.2 + 0.8 * k)),
        opacity: (cmd.opacity ?? 1) * k,
      };
    }
    if (cmd.kind === 'rect') {
      const k = staggeredProgress(t, shapeIdx++, totalShapes, 0.28);
      const scale = kind === 'treemap' ? 0.92 + 0.08 * k : k;
      const cx = cmd.x + cmd.width / 2;
      const cy = cmd.y + cmd.height / 2;
      const w = Math.max(0.5, cmd.width * (kind === 'boxplot' ? 1 : scale));
      const h = Math.max(0.5, cmd.height * scale);
      return {
        ...cmd,
        x: cx - w / 2,
        y: cy - h / 2,
        width: w,
        height: h,
        opacity: (cmd.opacity ?? 1) * k,
      };
    }
    return withCmdOpacity(cmd, chromeFade);
  });
  return { ...scene, commands: out };
}
