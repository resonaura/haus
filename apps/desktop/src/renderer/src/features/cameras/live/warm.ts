/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useEffect, useRef } from 'react';
import type { CameraWarmStatus } from '@haus/core/transport';

interface CameraWarmBinding {
  readonly id: string;
  play(): Promise<CameraWarmStatus>;
  pause(): Promise<void>;
}

/** Each effect owns its IPC view, including StrictMode's setup/cleanup/setup cycle. */
export function useCameraWarm(camera: string, hub: string | undefined, enabled: boolean) {
  const current = useRef<CameraWarmBinding | undefined>(undefined);
  useEffect(() => {
    const api = window.hausNative;
    if (!enabled || !hub || !api) return;
    const id = crypto.randomUUID();
    const request = (action: 'open' | 'play' | 'pause' | 'close') =>
      api.cameraWarm({ id, camera, hub, action });
    let closed = false;
    const opened = request('open');
    // The consumer's play promise exposes failure; teardown still retires an uncertain open.
    void opened.catch(() =>
      api.logCamera?.({ camera, viewer: id, event: 'warm-failed', elapsedMs: 0 }),
    );
    const binding: CameraWarmBinding = {
      id,
      async play() {
        await opened;
        if (closed) throw new DOMException('Camera view was closed.', 'AbortError');
        const state = await request('play');
        if (!state) throw new Error('Camera warm session was not acknowledged.');
        return state;
      },
      async pause() {
        await opened;
        await request('pause');
      },
    };
    current.current = binding;
    return () => {
      closed = true;
      if (current.current === binding) current.current = undefined;
      void opened
        .then(
          () => request('close'),
          () => request('close'),
        )
        .catch(() =>
          api.logCamera?.({ camera, viewer: id, event: 'warm-release-failed', elapsedMs: 0 }),
        );
    };
  }, [camera, hub, enabled]);
  return current;
}
