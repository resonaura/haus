/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Readable } from 'node:stream';
import type { MediaRuntime } from '../pipeline/tools.js';

/** Read the existing local camera owner; copy compressed packets without HLS or re-encoding. */
export function cameraTransportStream(
  runtime: MediaRuntime,
  source: string,
  signal: AbortSignal,
): Readable {
  const url = new URL(source);
  if (
    url.protocol !== 'rtsp:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/[a-f0-9-]{36}$/.test(url.pathname)
  )
    throw new Error('Invalid local camera relay.');
  signal.throwIfAborted();
  return Readable.from(
    (async function* () {
      const child = runtime.spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-rtsp_transport',
          'tcp',
          '-timeout',
          '15000000',
          '-fflags',
          '+genpts+discardcorrupt',
          '-fpsprobesize',
          '0',
          '-probesize',
          '131072',
          '-analyzeduration',
          '200000',
          '-i',
          url.href,
          '-map',
          '0:v:0',
          '-map',
          '0:a?',
          '-c',
          'copy',
          '-bsf:v',
          'dump_extra=freq=keyframe',
          '-f',
          'mpegts',
          '-mpegts_flags',
          '+resend_headers',
          '-muxdelay',
          '0',
          '-muxpreload',
          '0',
          '-max_interleave_delta',
          '100000',
          '-flush_packets',
          '1',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const completion = new Promise<boolean>((resolve) => {
        child.once('error', () => resolve(false));
        child.once('close', (code) => resolve(code === 0));
      });
      const stop = () => {
        child.kill('SIGKILL');
      };
      signal.addEventListener('abort', stop, { once: true });
      process.once('exit', stop);
      try {
        signal.throwIfAborted();
        if (!child.stdout) throw new Error('Camera transport has no output.');
        for await (const chunk of child.stdout) {
          signal.throwIfAborted();
          if (!Buffer.isBuffer(chunk)) throw new Error('Invalid camera transport output.');
          yield chunk;
        }
        signal.throwIfAborted();
        if (!(await completion)) throw new Error('Camera transport stopped.');
      } finally {
        signal.removeEventListener('abort', stop);
        process.removeListener('exit', stop);
        if (child.exitCode === null && child.signalCode === null) stop();
        await completion;
      }
    })(),
    { objectMode: false, highWaterMark: 64 * 1024 },
  );
}
