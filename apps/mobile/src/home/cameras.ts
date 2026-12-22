/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createPlayerCameraStreams, type PlayerCameraStreams } from '@haus/client/session';
import type { createHubApi } from './request.js';

/** Cameras of a hub, for the video player of the phone. */
export interface MobileCameras {
  readonly streams: PlayerCameraStreams;
  snapshot(cameraId: string): Promise<string | null>;
  video: ReturnType<typeof createHubApi>['video'];
  close(): void;
}

export function createHubCameras(api: ReturnType<typeof createHubApi>): MobileCameras {
  const streams = createPlayerCameraStreams({
    api: (path, init) => api.json(path, init),
    async image(path, signal) {
      const picture = await api.image(path, signal);
      if (!picture) throw new Error('The picture could not be read.');
      return picture;
    },
  });
  return {
    streams,
    snapshot: (id) => api.image(`/api/cameras/${encodeURIComponent(id)}/snapshot`),
    video: api.video,
    close: () => streams.close(),
  };
}
