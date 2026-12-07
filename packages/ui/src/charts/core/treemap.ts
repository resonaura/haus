/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ChartTreemapItem } from './types.js';

export interface TreemapRect {
  readonly item: ChartTreemapItem;
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly share: number;
}

/** Squarified treemap layout (Bruls-Huizing-van Wijk) for clean, balanced Apple-style tiles. */
export function computeTreemapLayout(
  items: readonly ChartTreemapItem[],
  x: number,
  y: number,
  width: number,
  height: number,
): TreemapRect[] {
  const positive = items
    .map((item, index) => ({ item, index }))
    .filter((entry) => Number.isFinite(entry.item.value) && entry.item.value > 0)
    .sort((a, b) => b.item.value - a.item.value);
  const total = positive.reduce((sum, entry) => sum + entry.item.value, 0);
  if (total <= 0 || width <= 0 || height <= 0) return [];

  const totalArea = width * height;
  const scaled = positive.map((entry) => ({
    ...entry,
    area: (entry.item.value / total) * totalArea,
    share: entry.item.value / total,
  }));

  const rects: TreemapRect[] = [];
  let rx = x;
  let ry = y;
  let rw = width;
  let rh = height;
  let cursor = 0;

  const worstAspect = (rowAreas: readonly number[], sideLen: number): number => {
    if (rowAreas.length === 0 || sideLen <= 0) return Number.POSITIVE_INFINITY;
    const sum = rowAreas.reduce((a, b) => a + b, 0);
    const maxA = Math.max(...rowAreas);
    const minA = Math.min(...rowAreas);
    if (minA <= 0) return Number.POSITIVE_INFINITY;
    const s2 = sideLen * sideLen;
    const sum2 = sum * sum;
    return Math.max((s2 * maxA) / sum2, sum2 / (s2 * minA));
  };

  while (cursor < scaled.length) {
    const horizontal = rw >= rh;
    const shortSide = Math.max(1, horizontal ? rh : rw);
    const row: typeof scaled = [scaled[cursor]!];
    const rowAreas = [scaled[cursor]!.area];
    cursor++;

    while (cursor < scaled.length) {
      const next = scaled[cursor]!;
      const currWorst = worstAspect(rowAreas, shortSide);
      const nextWorst = worstAspect([...rowAreas, next.area], shortSide);
      if (nextWorst <= currWorst) {
        row.push(next);
        rowAreas.push(next.area);
        cursor++;
      } else {
        break;
      }
    }

    const rowSum = rowAreas.reduce((a, b) => a + b, 0);
    const stripThickness = rowSum / shortSide;

    if (horizontal) {
      let cy = ry;
      for (const entry of row) {
        const h = stripThickness > 0 ? entry.area / stripThickness : 0;
        rects.push({
          item: entry.item,
          index: entry.index,
          x: rx,
          y: cy,
          width: Math.min(rw, stripThickness),
          height: Math.min(ry + rh - cy, h),
          share: entry.share,
        });
        cy += h;
      }
      rx += stripThickness;
      rw = Math.max(0, rw - stripThickness);
    } else {
      let cx = rx;
      for (const entry of row) {
        const w = stripThickness > 0 ? entry.area / stripThickness : 0;
        rects.push({
          item: entry.item,
          index: entry.index,
          x: cx,
          y: ry,
          width: Math.min(rx + rw - cx, w),
          height: Math.min(rh, stripThickness),
          share: entry.share,
        });
        cx += w;
      }
      ry += stripThickness;
      rh = Math.max(0, rh - stripThickness);
    }
  }

  return rects;
}
