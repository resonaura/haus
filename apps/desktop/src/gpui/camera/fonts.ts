/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Worker } from 'node:worker_threads';
import { resolveKgxCanvasModuleUrl } from '@kgx/renderer-canvas';

/** The first text on a canvas loads the fonts of the system, which takes longer than a frame. */
const SOURCE = `import { workerData } from 'node:worker_threads';
const done = new Int32Array(workerData.done);
try {
  const { createCanvas } = await import(workerData.moduleUrl);
  const ctx = createCanvas(4, 4).getContext('2d');
  ctx.font = '500 8px system-ui';
  ctx.fillText('0', 0, 0);
} finally {
  Atomics.store(done, 0, 1);
  Atomics.notify(done, 0);
}`;
const LIMIT_MS = 5_000;
let warmed = false;

/**
 * Loads the fonts of the canvas in a thread of its own. A program that ends meanwhile waits for
 * them: its exit takes Skia apart, and the thread that is still in there would crash it.
 */
export function warmCanvasFonts(): void {
  if (warmed) return;
  warmed = true;
  const moduleUrl = resolveKgxCanvasModuleUrl();
  if (!moduleUrl) return;
  const done = new Int32Array(new SharedArrayBuffer(4));
  const settle = (): void => {
    Atomics.store(done, 0, 1);
  };
  try {
    const worker = new Worker(SOURCE, {
      eval: true,
      workerData: { moduleUrl, done: done.buffer },
    });
    worker.unref();
    worker.on('error', settle);
    worker.on('exit', settle);
    process.once('exit', () => Atomics.wait(done, 0, 0, LIMIT_MS));
  } catch {
    // Without a worker the first text on a canvas loads them.
  }
}
