/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect } from 'react';
import type { CameraStreamingContext } from './ports.js';

const MAX_PREWARMED_CAMERAS = 6;

/** Pre-warms Hub leases for available wired cameras while a client workspace is open. */
export function usePrewarmCameras(
  streaming: CameraStreamingContext | undefined,
  cameras: readonly { readonly id: string; readonly available?: boolean }[],
  demo?: boolean,
  onHasCameras?: () => void,
): void {
  const hub = streaming?.hub;
  const streams = streaming?.streams;
  const activeIds =
    !demo && hub && streams?.prewarm
      ? cameras
          .filter((camera) => camera.available !== false && /^camera\.[a-z0-9_]+$/.test(camera.id))
          .slice(0, MAX_PREWARMED_CAMERAS)
          .map((camera) => camera.id)
          .join(',')
      : '';

  const hasCameras = cameras.length > 0;
  useEffect(() => {
    if (!hasCameras || !onHasCameras) return;
    const timer = setTimeout(() => onHasCameras(), 300);
    return () => clearTimeout(timer);
  }, [hasCameras, onHasCameras]);

  useEffect(() => {
    const prewarm = streams?.prewarm;
    if (!hub || !streams || !prewarm || !activeIds) return;
    const controller = new AbortController();
    const stops: (() => void)[] = [];
    for (const id of activeIds.split(',')) {
      if (!id) continue;
      try {
        stops.push(prewarm.call(streams, hub, id, controller.signal));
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
