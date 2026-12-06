/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect } from 'react';
import type { GpuiCameraStreams } from './stream.js';

const MAX_PREWARMED_CAMERAS = 6;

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
