/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { cameraTransportStream } from '@haus/media/stream';
import { defaultMediaRuntime, type MediaRuntime } from '@haus/media/pipeline';
import type { CameraSessions } from './sessions.js';

export async function serveCameraTransport(
  service: CameraSessions,
  id: string,
  owner: string,
  response: ServerResponse,
  runtime: MediaRuntime = defaultMediaRuntime,
): Promise<void> {
  const session = service.owned(id, owner);
  if (service.serving >= 4) throw new Error('camera_viewer_busy');
  const lifetime = new AbortController();
  const closed = () => lifetime.abort();
  response.once('close', closed);
  response.setTimeout(25000, () => lifetime.abort());
  // A reader cannot keep a revoked/expired session alive. Warm heartbeats remain its owner.
  const lease = setInterval(() => {
    if (
      service.closed ||
      session.closing ||
      service.sessions.get(id) !== session ||
      (session.owners.get(owner) ?? 0) <= service.now()
    )
      lifetime.abort();
  }, 1000);
  lease.unref();
  service.serving++;
  try {
    const stream =
      (await service.engine.openTransportStream?.(id, lifetime.signal)) ??
      cameraTransportStream(runtime, service.engine.localRtsp(id), lifetime.signal);
    response.socket?.setNoDelay(true);
    response.writeHead(200, {
      'Content-Type': 'video/mp2t',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    await pipeline(stream, response, { signal: lifetime.signal });
  } finally {
    lifetime.abort();
    clearInterval(lease);
    response.removeListener('close', closed);
    service.serving--;
  }
}
