/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { once } from 'node:events';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { MediaRuntime } from '../../src/pipeline/tools.js';

/** Encoded, moving 720p30 input for isolated desktop checks; no household media. */
export async function createDesktopVideoFixture(
  directory: string,
  { audio = false } = {},
): Promise<void> {
  const child = new MediaRuntime().spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30',
      ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'] : []),
      '-t',
      '30',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-g',
      '30',
      ...(audio ? ['-c:a', 'aac'] : []),
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_list_size',
      '0',
      '-hls_segment_filename',
      join(directory, 'segment-%03d.ts'),
      join(directory, 'index.m3u8'),
    ],
    { stdio: 'ignore' },
  );
  const [code] = await once(child, 'close');
  if (code !== 0) throw new Error('Desktop video fixture generation failed.');
}

/** Pace prerecorded packets at their original media clock, as a real live source does. */
export function desktopVideoStream(directory: string, signal: AbortSignal): Readable {
  signal.throwIfAborted();
  const child = new MediaRuntime().spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-re',
      '-protocol_whitelist',
      'file,crypto,data',
      '-i',
      join(directory, 'index.m3u8'),
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c',
      'copy',
      '-f',
      'mpegts',
      '-muxdelay',
      '0',
      '-flush_packets',
      '1',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const stdout = child.stdout;
  if (!stdout) {
    child.kill('SIGKILL');
    throw new Error('No video fixture output.');
  }
  const stop = () => {
    child.kill('SIGKILL');
  };
  signal.addEventListener('abort', stop, { once: true });
  stdout.once('close', stop);
  child.once('error', () => stdout.destroy(new Error('Video fixture failed.')));
  child.once('close', () => signal.removeEventListener('abort', stop));
  return stdout;
}
