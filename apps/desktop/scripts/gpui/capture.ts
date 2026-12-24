/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export async function captureMovingFrames(
  renderer: { captureScreenshot(path: string): void },
  first: string,
  next: string,
  assertPlaying: () => void | Promise<void>,
): Promise<void> {
  await delay(300);
  await assertPlaying();
  renderer.captureScreenshot(first);
  const initial = await readFile(first);
  const deadline = performance.now() + 4000;
  do {
    await delay(350);
    await assertPlaying();
    renderer.captureScreenshot(next);
    if (!initial.equals(await readFile(next))) return;
  } while (performance.now() < deadline);
  assert.fail('Camera frames did not change within four seconds.');
}

/** In a window that is not on the screen an element has no bounds until it is drawn. */
export async function painted<Bounds>(
  renderer: { captureScreenshot(path: string): void },
  element: {
    waitFor(options: { timeoutMs: number }): Promise<unknown>;
    bounds(): Promise<Bounds>;
  },
  picture: string,
): Promise<Bounds> {
  await element.waitFor({ timeoutMs: 5000 });
  for (const deadline = performance.now() + 5000; ; await delay(50)) {
    renderer.captureScreenshot(picture);
    try {
      return await element.bounds();
    } catch (error) {
      if (performance.now() > deadline) throw error;
    }
  }
}
