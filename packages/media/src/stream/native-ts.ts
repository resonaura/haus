/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import type { Readable } from 'node:stream';
import type { NativeCameraSession, NativeMediaEvent } from './native-types.js';

export interface NativeTransportHost {
  readonly sessions: Map<string, NativeCameraSession>;
  readonly failed: boolean;
  readonly stopping: boolean;
  send(value: Record<string, unknown>): void;
  waitFor(id: string, eventName: string, timeoutMs?: number): Promise<NativeMediaEvent>;
  reject(id: string, eventName: string): void;
  log(event: string, fields?: Record<string, unknown>): void;
}

function stopStream(host: NativeTransportHost, streamId: string): void {
  if (host.failed || host.stopping) return;
  try {
    host.send({ cmd: 'stop_mpegts', stream_id: streamId });
  } catch {
    // Process exit cleans up any remaining native streams.
  }
}

/** Opens a direct C++ MPEG-TS stream from an existing warm H.264 relay without spawning FFmpeg. */
export async function openNativeTransportStream(
  host: NativeTransportHost,
  sessionId: string,
  signal: AbortSignal,
): Promise<Readable | undefined> {
  signal.throwIfAborted();
  if (host.failed || host.stopping) return undefined;
  const session = host.sessions.get(sessionId);
  if (!session || session.stopped) return undefined;

  const startedAt = performance.now();
  const streamId = randomUUID();
  const reply = host.waitFor(streamId, 'mpegts_started', 1500);
  try {
    host.send({ cmd: 'start_mpegts', stream_id: streamId, did: sessionId });
  } catch {
    host.reject(streamId, 'mpegts_started');
    return undefined;
  }

  let event: NativeMediaEvent;
  try {
    event = await reply;
  } catch {
    return undefined;
  }

  const port = typeof event.port === 'number' ? event.port : 0;
  if (event.started !== true || !Number.isInteger(port) || port < 1 || port > 65535) {
    return undefined;
  }
  if (signal.aborted) {
    stopStream(host, streamId);
    signal.throwIfAborted();
  }

  const socket = createConnection({ host: '127.0.0.1', port });
  socket.setNoDelay(true);
  let stopped = false;
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', onAbort);
    stopStream(host, streamId);
  };
  const onAbort = () => {
    cleanup();
    socket.destroy();
  };
  signal.addEventListener('abort', onAbort, { once: true });
  socket.once('close', cleanup);

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.removeListener('connect', onConnect);
        socket.removeListener('error', onError);
        reject(new Error('native_mpegts_connect_timeout'));
      }, 2000);
      timer.unref?.();
      const onConnect = () => {
        clearTimeout(timer);
        socket.removeListener('error', onError);
        resolve();
      };
      const onError = (error: Error) => {
        clearTimeout(timer);
        socket.removeListener('connect', onConnect);
        reject(error);
      };
      socket.once('connect', onConnect);
      socket.once('error', onError);
    });
  } catch {
    cleanup();
    socket.destroy();
    return undefined;
  }

  if (signal.aborted) {
    cleanup();
    socket.destroy();
    signal.throwIfAborted();
  }

  host.log('camera_transport_opened', {
    cameraId: session.cameraId,
    mode: 'native-mpegts',
    startupMs: Math.round(performance.now() - startedAt),
  });
  return socket;
}
