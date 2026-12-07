/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Worker } from 'node:worker_threads';
import { useEffect } from 'react';
import { resolveGpuiCanvasModuleUrl } from '@haus/ui/gpui';
import type { GpuiCameraStreams } from './stream.js';

const MAX_PREWARMED_CAMERAS = 6;
let canvasFontsWarmed = false;

function warmCanvasFontsOffThread(): void {
  if (canvasFontsWarmed) return;
  canvasFontsWarmed = true;
  const moduleUrl = resolveGpuiCanvasModuleUrl();
  if (!moduleUrl) return;
  try {
    const worker = new Worker(
      `import { workerData } from 'node:worker_threads';
       const { createCanvas } = await import(workerData.moduleUrl);
       const c = createCanvas(4, 4);
       const ctx = c.getContext('2d');
       ctx.font = '500 8px system-ui';
       ctx.fillText('0', 0, 0);`,
      { eval: true, workerData: { moduleUrl } },
    );
    worker.unref();
    worker.on('error', () => undefined);
  } catch {
    // Ignore worker unavailability in restricted environments.
  }
}

/** Pre-warms Hub leases for available wired cameras while the desktop workspace is open. */
export function usePrewarmCameras(
  streaming: { readonly hub: string; readonly streams: GpuiCameraStreams } | undefined,
  cameras: readonly { readonly id: string; readonly available?: boolean }[],
  demo?: boolean,
): void {
  const hub = streaming?.hub;
  const streams = streaming?.streams;
  const activeIds =
    !demo && hub && streams
      ? cameras
          .filter((camera) => camera.available !== false && /^camera\.[a-z0-9_]+$/.test(camera.id))
          .slice(0, MAX_PREWARMED_CAMERAS)
          .map((camera) => camera.id)
          .join(',')
      : '';

  const hasCameras = cameras.length > 0;
  useEffect(() => {
    if (!hasCameras) return;
    const timer = setTimeout(() => warmCanvasFontsOffThread(), 300);
    return () => clearTimeout(timer);
  }, [hasCameras]);

  useEffect(() => {
    if (!hub || !streams || !activeIds) return;
    const controller = new AbortController();
    const stops: (() => void)[] = [];
    for (const id of activeIds.split(',')) {
      if (!id) continue;
      try {
        stops.push(streams.prewarm(hub, id, controller.signal));
      } catch {
        // Ignore shutdown races during hot reload or app teardown.
      }
    }
    return () => {
      controller.abort();
      for (const stop of stops) stop();
    };
  }, [hub, streams, activeIds]);
}
