/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CameraHttpViewer, CameraStreamPort } from '@haus/client/camera';
import { createPlayerCameraStreams } from '@haus/client/session';
import type { CameraPreviewSnapshot } from '@haus/core/transport';
import type { WebHubTransport } from '../api/client.js';

const SNAPSHOT_CACHE_TTL_MS = 10_000;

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

  const streams = createPlayerCameraStreams({
    api: (path, init) => transport.api(path, init),
    image: async (path, signal) => blobToDataUri(await transport.fetchBlob(path, signal)),
  });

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
      streams.close();
      snapshotCache.clear();
    },
  };
}
