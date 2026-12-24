/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import sharp from 'sharp';

interface PixelDiffResult {
  readonly totalPixels: number;
  readonly diffPixels: number;
  readonly maxChannelDiff: number;
}

/** How far two screenshots of the same size are from each other. */
export async function diffPngs(pathA: string, pathB: string): Promise<PixelDiffResult> {
  const [rawA, rawB] = await Promise.all([
    sharp(pathA).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(pathB).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  assert.equal(rawA.info.width, rawB.info.width, 'Screenshot widths must match');
  assert.equal(rawA.info.height, rawB.info.height, 'Screenshot heights must match');
  let diffPixels = 0;
  let maxChannelDiff = 0;
  for (let i = 0; i < rawA.data.length; i += 4) {
    const d0 = Math.abs((rawA.data[i] ?? 0) - (rawB.data[i] ?? 0));
    const d1 = Math.abs((rawA.data[i + 1] ?? 0) - (rawB.data[i + 1] ?? 0));
    const d2 = Math.abs((rawA.data[i + 2] ?? 0) - (rawB.data[i + 2] ?? 0));
    const d3 = Math.abs((rawA.data[i + 3] ?? 0) - (rawB.data[i + 3] ?? 0));
    const localMax = Math.max(d0, d1, d2, d3);
    if (localMax > 0) {
      diffPixels += 1;
      if (localMax > maxChannelDiff) maxChannelDiff = localMax;
    }
  }
  return { totalPixels: rawA.info.width * rawA.info.height, diffPixels, maxChannelDiff };
}
