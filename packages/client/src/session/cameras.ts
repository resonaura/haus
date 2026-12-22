/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createRandomId } from '@haus/core/identity';
import { CameraWarmLease, parseCameraWarmStatus } from '@haus/core/transport';

export const cameraLivePath = (cameraId: string): string =>
  `/api/cameras/${encodeURIComponent(cameraId)}/live/index.m3u8`;

export const cameraRecordingPath = (eventId: string, original: boolean): string =>
  `/api/events/${encodeURIComponent(eventId)}/video${original ? '?format=1&original=1' : ''}`;

export interface CameraStreamSource {
  api(
    path: string,
    init: { method: string; body: Record<string, unknown>; signal: AbortSignal },
  ): Promise<unknown>;
  /** A picture behind the sign-in, as something an image can show. */
  image(path: string, signal: AbortSignal): Promise<string>;
}

/** Fits `CameraStreamPort` without knowing about the interface it serves. */
export interface PlayerCameraStreams {
  /** Keeps the hub streaming until the returned function is called. */
  hold(hub: string, id: string, signal: AbortSignal): () => void;
  prewarm(hub: string, id: string, signal: AbortSignal): () => void;
  open(): AsyncIterable<never>;
  openRecording(): AsyncIterable<never>;
  thumbnail(hub: string, eventId: string, signal: AbortSignal): Promise<string>;
  talk(): undefined;
  /** Settles when the hub is streaming the camera, so a player finds a playlist to load. */
  whenLive(cameraId: string, signal: AbortSignal): Promise<void>;
  /** Lets go of every camera. */
  close(): void;
}

/**
 * Cameras for a platform whose own player reads the hub's HLS: a browser, a phone, a TV. The hub
 * streams a camera only while somebody holds it, and forgets a holder that falls silent.
 */
export function createPlayerCameraStreams(source: CameraStreamSource): PlayerCameraStreams {
  const leases = new Map<string, CameraWarmLease>();
  const lease = (id: string): CameraWarmLease => {
    const known = leases.get(id);
    if (known) return known;
    const owner = createRandomId();
    const created = new CameraWarmLease(
      {
        touch: async (active, signal) =>
          parseCameraWarmStatus(
            await source.api(`/api/cameras/${encodeURIComponent(id)}/warm`, {
              method: 'POST',
              body: { owner, active, preview: false },
              signal,
            }),
          ),
      },
      { onError: () => undefined, onIdle: () => void leases.delete(id) },
    );
    leases.set(id, created);
    return created;
  };
  const frames = (): AsyncIterable<never> => ({
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.reject(new Error('This platform plays cameras in its own player.')),
    }),
  });
  return {
    hold(_hub, id, signal) {
      const view = new AbortController();
      const scope = AbortSignal.any([signal, view.signal]);
      const held = lease(id);
      const stop = held.hold(scope);
      void held.acquire(scope).catch(() => undefined);
      return () => {
        stop();
        view.abort();
      };
    },
    prewarm: (_hub, id, signal) => lease(id).prewarm(signal),
    open: frames,
    openRecording: frames,
    thumbnail: (_hub, eventId, signal) =>
      source.image(`/api/events/${encodeURIComponent(eventId)}/thumbnail`, signal),
    talk: () => undefined,
    whenLive: async (id, signal) => void (await lease(id).acquire(signal)),
    close() {
      for (const held of leases.values()) void held.close().catch(() => undefined);
      leases.clear();
    },
  };
}
