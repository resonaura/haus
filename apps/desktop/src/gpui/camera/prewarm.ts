/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Worker } from 'node:worker_threads';
import { usePrewarmCameras as useClientPrewarmCameras } from '@haus/client/camera';
import type { HostCameraStreams } from '@haus/host/camera/streams';
import { resolveKgxCanvasModuleUrl } from '@kgx/renderer-canvas';

let canvasFontsWarmed = false;

function warmCanvasFontsOffThread(): void {
  if (canvasFontsWarmed) return;
  canvasFontsWarmed = true;
  const moduleUrl = resolveKgxCanvasModuleUrl();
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

/** Pre-warms Hub leases for available wired cameras and Skia canvas fonts for GPUIX. */
export function usePrewarmCameras(
  streaming: { readonly hub: string; readonly streams: HostCameraStreams } | undefined,
  cameras: readonly { readonly id: string; readonly available?: boolean }[],
  demo?: boolean,
): void {
  useClientPrewarmCameras(streaming, cameras, demo, warmCanvasFontsOffThread);
}
