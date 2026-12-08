/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CameraHttpViewer, CameraStreamPort } from '@haus/client/camera';
import type { CameraPreviewSnapshot } from '@haus/core/transport';
import type { WebHubTransport } from '../api/client.js';

const SNAPSHOT_CACHE_TTL_MS = 10_000;

function createLeaseId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `lease-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Invalid image response.'));
    reader.onerror = () => reject(new Error('Could not decode image response.'));
    reader.readAsDataURL(blob);
  });
}

export interface WebMediaClient {
  readonly streams: CameraStreamPort;
  createCameraViewer(): CameraHttpViewer;
  readCameraSnapshot(
    id: string,
    cachedOnly: boolean,
    connected: boolean,
  ): Promise<CameraPreviewSnapshot | null>;
  clearCache(): void;
}

/** Same-origin cookie + CSRF camera streaming, thumbnail, and snapshot port for `@haus/web`. */
export function createWebMediaClient(transport: WebHubTransport): WebMediaClient {
  const snapshotCache = new Map<string, { readonly uri: string; readonly at: number }>();

  const lease = (id: string, active: boolean, preview: boolean, signal: AbortSignal) => {
    const owner = createLeaseId();
    let released = false;
    const stop = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', stop);
      void transport
        .api(`/api/cameras/${encodeURIComponent(id)}/warm`, {
          method: 'POST',
          body: { owner, active: false, preview: false },
        })
        .catch(() => undefined);
    };
    signal.addEventListener('abort', stop, { once: true });
    void transport
      .api(`/api/cameras/${encodeURIComponent(id)}/warm`, {
        method: 'POST',
        body: { owner, active, preview },
      })
      .catch(() => undefined);
    return stop;
  };

  const unsupportedFrames = () => ({
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.reject(new Error('Web camera playback uses browser video elements.')),
    }),
  });

  const streams: CameraStreamPort = {
    hold: (_hub, id, signal) => lease(id, true, false, signal),
    prewarm: (_hub, id, signal) => lease(id, true, true, signal),
    open: unsupportedFrames,
    openRecording: unsupportedFrames,
    thumbnail: async (_hub, eventId, signal) => {
      const blob = await transport.fetchBlob(
        `/api/events/${encodeURIComponent(eventId)}/thumbnail`,
        signal,
      );
      return blobToDataUri(blob);
    },
    talk: () => undefined,
  };

  return {
    streams,
    createCameraViewer: () => ({
      request: (input, signal) =>
        transport.api(input.path, { method: input.method, body: input.data, signal }),
      clear: () => undefined,
    }),
    async readCameraSnapshot(id, cachedOnly, connected) {
      const cached = snapshotCache.get(id);
      if (cached && (cachedOnly || Date.now() - cached.at < SNAPSHOT_CACHE_TTL_MS)) {
        return cached.uri;
      }
      if (cachedOnly || !connected) return cached?.uri ?? null;
      try {
        const blob = await transport.fetchBlob(`/api/cameras/${encodeURIComponent(id)}/snapshot`);
        const uri = await blobToDataUri(blob);
        snapshotCache.set(id, { uri, at: Date.now() });
        return uri;
      } catch {
        return cached?.uri ?? null;
      }
    },
    clearCache() {
      snapshotCache.clear();
    },
  };
}
