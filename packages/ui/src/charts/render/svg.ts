/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { pathCommandsToSvgD } from '../core/curves.js';
import type { ChartScene, SceneDrawCommand, SceneGradient, ScenePaint } from '../core/scene.js';

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function paintToSvg(paint: ScenePaint | undefined, prefix: string): string {
  if (!paint) return 'none';
  if (typeof paint === 'string') return paint;
  return `url(#${prefix}-${paint.gradientId})`;
}

function roundedRectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number | readonly [number, number, number, number] | undefined,
): string {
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
  return [
    `M${(x + rTL).toFixed(2)},${y.toFixed(2)}`,
    `H${(x + w - rTR).toFixed(2)}`,
    rTR > 0
      ? `Q${(x + w).toFixed(2)},${y.toFixed(2)} ${(x + w).toFixed(2)},${(y + rTR).toFixed(2)}`
      : '',
    `V${(y + h - rBR).toFixed(2)}`,
    rBR > 0
      ? `Q${(x + w).toFixed(2)},${(y + h).toFixed(2)} ${(x + w - rBR).toFixed(2)},${(y + h).toFixed(2)}`
      : '',
    `H${(x + rBL).toFixed(2)}`,
    rBL > 0
      ? `Q${x.toFixed(2)},${(y + h).toFixed(2)} ${x.toFixed(2)},${(y + h - rBL).toFixed(2)}`
      : '',
    `V${(y + rTL).toFixed(2)}`,
    rTL > 0 ? `Q${x.toFixed(2)},${y.toFixed(2)} ${(x + rTL).toFixed(2)},${y.toFixed(2)}` : '',
    'Z',
  ]
    .filter(Boolean)
    .join(' ');
}

function arcPath(cx: number, cy: number, r: number, start: number, end: number): string {
  const sweep = end - start;
  if (sweep >= Math.PI * 2 - 1e-4) {
    const mid = start + Math.PI;
    return [
      `M${(cx + Math.cos(start) * r).toFixed(2)},${(cy + Math.sin(start) * r).toFixed(2)}`,
      `A${r.toFixed(2)},${r.toFixed(2)} 0 1 1 ${(cx + Math.cos(mid) * r).toFixed(2)},${(cy + Math.sin(mid) * r).toFixed(2)}`,
      `A${r.toFixed(2)},${r.toFixed(2)} 0 1 1 ${(cx + Math.cos(start) * r).toFixed(2)},${(cy + Math.sin(start) * r).toFixed(2)}`,
    ].join(' ');
  }
  const large = sweep > Math.PI ? 1 : 0;
  const x1 = cx + Math.cos(start) * r;
  const y1 = cy + Math.sin(start) * r;
  const x2 = cx + Math.cos(end) * r;
  const y2 = cy + Math.sin(end) * r;
  return `M${x1.toFixed(2)},${y1.toFixed(2)} A${r.toFixed(2)},${r.toFixed(2)} 0 ${large} 1 ${x2.toFixed(2)},${y2.toFixed(2)}`;
}

function wedgePath(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  start: number,
  end: number,
  cornerRadius = 0,
): string {
  const sweep = Math.min(Math.PI * 1.999, end - start);
  const clampedEnd = start + sweep;
  const thickness = outerR - innerR;
  const pt = (r: number, a: number): string =>
    `${(cx + Math.cos(a) * r).toFixed(2)},${(cy + Math.sin(a) * r).toFixed(2)}`;

  if (cornerRadius > 0.5 && sweep > 0.08 && thickness > 6 && sweep < Math.PI * 1.98) {
    const rOut = Math.min(cornerRadius, thickness * 0.42, sweep * outerR * 0.34);
    const dOut = rOut / Math.max(1, outerR);
    const outerSweep = Math.max(0.001, sweep - dOut * 2);
    const largeOut = outerSweep > Math.PI ? 1 : 0;

    if (innerR <= 0.5) {
      return [
        `M${cx.toFixed(2)},${cy.toFixed(2)}`,
        `L${pt(outerR - rOut, start)}`,
        `Q${pt(outerR, start)} ${pt(outerR, start + dOut)}`,
        `A${outerR.toFixed(2)},${outerR.toFixed(2)} 0 ${largeOut} 1 ${pt(outerR, clampedEnd - dOut)}`,
        `Q${pt(outerR, clampedEnd)} ${pt(outerR - rOut, clampedEnd)}`,
        'Z',
      ].join(' ');
    }

    const rIn = Math.min(cornerRadius * 0.82, thickness * 0.42, sweep * innerR * 0.34);
    const dIn = rIn / Math.max(1, innerR);
    const innerSweep = Math.max(0.001, sweep - dIn * 2);
    const largeIn = innerSweep > Math.PI ? 1 : 0;
    return [
      `M${pt(outerR - rOut, start)}`,
      `Q${pt(outerR, start)} ${pt(outerR, start + dOut)}`,
      `A${outerR.toFixed(2)},${outerR.toFixed(2)} 0 ${largeOut} 1 ${pt(outerR, clampedEnd - dOut)}`,
      `Q${pt(outerR, clampedEnd)} ${pt(outerR - rOut, clampedEnd)}`,
      `L${pt(innerR + rIn, clampedEnd)}`,
      `Q${pt(innerR, clampedEnd)} ${pt(innerR, clampedEnd - dIn)}`,
      `A${innerR.toFixed(2)},${innerR.toFixed(2)} 0 ${largeIn} 0 ${pt(innerR, start + dIn)}`,
      `Q${pt(innerR, start)} ${pt(innerR + rIn, start)}`,
      'Z',
    ].join(' ');
  }

  const large = sweep > Math.PI ? 1 : 0;
  if (innerR <= 0.5) {
    return `M${cx.toFixed(2)},${cy.toFixed(2)} L${pt(outerR, start)} A${outerR.toFixed(2)},${outerR.toFixed(2)} 0 ${large} 1 ${pt(outerR, clampedEnd)} Z`;
  }
  return [
    `M${pt(outerR, start)}`,
    `A${outerR.toFixed(2)},${outerR.toFixed(2)} 0 ${large} 1 ${pt(outerR, clampedEnd)}`,
    `L${pt(innerR, clampedEnd)}`,
    `A${innerR.toFixed(2)},${innerR.toFixed(2)} 0 ${large} 0 ${pt(innerR, start)}`,
    'Z',
  ].join(' ');
}

/**
 * Serializes any `ChartScene` into standalone SVG markup so React Native (`SvgXml`),
 * SSR, and non-canvas hosts render the exact same geometry, colors, and typography.
 */
export function serializeChartSceneToSvg(
  scene: ChartScene,
  options?: { readonly idPrefix?: string; readonly fontSans?: string; readonly fontMono?: string },
): string {
  const prefix = (options?.idPrefix ?? 'hc').replaceAll(/[^a-zA-Z0-9_-]/g, '');
  const fontSans =
    options?.fontSans ?? '-apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
  const fontMono = options?.fontMono ?? '"SF Mono", ui-monospace, monospace';

  const defs: string[] = [];
  for (const g of scene.gradients as readonly SceneGradient[]) {
    const stops = g.stops
      .map((s) => `<stop offset="${Math.round(s.offset * 100)}%" stop-color="${esc(s.color)}"/>`)
      .join('');
    if (g.kind === 'linear') {
      defs.push(
        `<linearGradient id="${prefix}-${esc(g.id)}" gradientUnits="userSpaceOnUse" x1="${g.x1.toFixed(1)}" y1="${g.y1.toFixed(1)}" x2="${g.x2.toFixed(1)}" y2="${g.y2.toFixed(1)}">${stops}</linearGradient>`,
      );
    } else {
      defs.push(
        `<radialGradient id="${prefix}-${esc(g.id)}" gradientUnits="userSpaceOnUse" cx="${g.cx.toFixed(1)}" cy="${g.cy.toFixed(1)}" r="${Math.max(1, g.r).toFixed(1)}">${stops}</radialGradient>`,
      );
    }
  }

  let clipCounter = 0;
  const body: string[] = [];

  for (const cmd of scene.commands as readonly SceneDrawCommand[]) {
    if (cmd.kind === 'clip-rect') {
      const clipId = `${prefix}-clip-${clipCounter++}`;
      defs.push(
        `<clipPath id="${clipId}"><path d="${roundedRectPath(cmd.x, cmd.y, cmd.width, cmd.height, cmd.radius)}"/></clipPath>`,
      );
      body.push(`<g clip-path="url(#${clipId})">`);
      continue;
    }
    if (cmd.kind === 'clip-pop') {
      body.push('</g>');
      continue;
    }

    const opacityAttr =
      'opacity' in cmd && cmd.opacity !== undefined && cmd.opacity < 0.999
        ? ` opacity="${cmd.opacity.toFixed(3)}"`
        : '';

    switch (cmd.kind) {
      case 'rect': {
        const d = roundedRectPath(cmd.x, cmd.y, cmd.width, cmd.height, cmd.radius);
        const fill = paintToSvg(cmd.fill, prefix);
        const stroke = cmd.stroke
          ? ` stroke="${esc(cmd.stroke)}" stroke-width="${cmd.strokeWidth ?? 1}"`
          : '';
        body.push(`<path d="${d}" fill="${esc(fill)}"${stroke}${opacityAttr}/>`);
        break;
      }
      case 'line': {
        const dash = cmd.dash ? ` stroke-dasharray="${cmd.dash.join(',')}"` : '';
        const cap = cmd.lineCap ? ` stroke-linecap="${cmd.lineCap}"` : '';
        body.push(
          `<line x1="${cmd.x1.toFixed(2)}" y1="${cmd.y1.toFixed(2)}" x2="${cmd.x2.toFixed(2)}" y2="${cmd.y2.toFixed(2)}" stroke="${esc(cmd.stroke)}" stroke-width="${cmd.strokeWidth ?? 1}"${dash}${cap}${opacityAttr}/>`,
        );
        break;
      }
      case 'path': {
        const d = pathCommandsToSvgD(cmd.commands);
        if (!d) break;
        const fill = paintToSvg(cmd.fill, prefix);
        const stroke = cmd.stroke
          ? ` stroke="${esc(cmd.stroke)}" stroke-width="${cmd.strokeWidth ?? 2}" stroke-linecap="${cmd.lineCap ?? 'round'}" stroke-linejoin="${cmd.lineJoin ?? 'round'}"`
          : '';
        const dash = cmd.dash ? ` stroke-dasharray="${cmd.dash.join(',')}"` : '';
        body.push(`<path d="${d}" fill="${esc(fill)}"${stroke}${dash}${opacityAttr}/>`);
        break;
      }
      case 'circle': {
        const fill = paintToSvg(cmd.fill, prefix);
        const stroke = cmd.stroke
          ? ` stroke="${esc(cmd.stroke)}" stroke-width="${cmd.strokeWidth ?? 1.5}"`
          : '';
        body.push(
          `<circle cx="${cmd.cx.toFixed(2)}" cy="${cmd.cy.toFixed(2)}" r="${Math.max(0.5, cmd.r).toFixed(2)}" fill="${esc(fill)}"${stroke}${opacityAttr}/>`,
        );
        break;
      }
      case 'arc': {
        const d = arcPath(cmd.cx, cmd.cy, Math.max(1, cmd.radius), cmd.startAngle, cmd.endAngle);
        body.push(
          `<path d="${d}" fill="none" stroke="${esc(cmd.stroke)}" stroke-width="${cmd.strokeWidth.toFixed(2)}" stroke-linecap="${cmd.lineCap ?? 'round'}"${opacityAttr}/>`,
        );
        break;
      }
      case 'wedge': {
        const d = wedgePath(
          cmd.cx,
          cmd.cy,
          cmd.innerRadius,
          cmd.outerRadius,
          cmd.startAngle,
          cmd.endAngle,
          cmd.cornerRadius ?? 0,
        );
        const fill = paintToSvg(cmd.fill, prefix);
        const stroke = cmd.stroke
          ? ` stroke="${esc(cmd.stroke)}" stroke-width="${cmd.strokeWidth ?? 1}"`
          : '';
        body.push(`<path d="${d}" fill="${esc(fill)}"${stroke}${opacityAttr}/>`);
        break;
      }
      case 'polygon': {
        if (cmd.points.length < 2) break;
        const pts = cmd.points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
        const fill = paintToSvg(cmd.fill, prefix);
        const stroke = cmd.stroke
          ? ` stroke="${esc(cmd.stroke)}" stroke-width="${cmd.strokeWidth ?? 1.5}" stroke-linejoin="round"`
          : '';
        body.push(`<polygon points="${pts}" fill="${esc(fill)}"${stroke}${opacityAttr}/>`);
        break;
      }
      case 'text': {
        const anchor = cmd.align === 'right' ? 'end' : cmd.align === 'center' ? 'middle' : 'start';
        const baseline =
          cmd.baseline === 'middle' ? 'central' : cmd.baseline === 'top' ? 'hanging' : 'alphabetic';
        const family = cmd.mono ? fontMono : fontSans;
        body.push(
          `<text x="${cmd.x.toFixed(2)}" y="${cmd.y.toFixed(2)}" fill="${esc(cmd.fill)}" font-size="${cmd.size}" font-weight="${cmd.weight ?? 400}" font-family="${esc(family)}" text-anchor="${anchor}" dominant-baseline="${baseline}"${opacityAttr}>${esc(cmd.text)}</text>`,
        );
        break;
      }
    }
  }

  const defsBlock = defs.length > 0 ? `<defs>${defs.join('')}</defs>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" fill="none">${defsBlock}${body.join('')}</svg>`;
}
