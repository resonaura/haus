/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ChildProcess } from 'node:child_process';

const MAX_STDERR_CHARS = 2048;

/** Drain stderr into a bounded tail buffer so FFmpeg pipes never stall on error output. */
export function attachStderr(child: ChildProcess): () => string {
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + String(chunk)).slice(-MAX_STDERR_CHARS);
  });
  return () => stderr;
}

/** Detect FFmpeg failures caused by a camera source without an audio track. */
export function isMissingAudioError(stderr: string): boolean {
  return /matches no streams|Stream map .*0:a|Output file does not contain any stream|Invalid data found.*audio/i.test(
    stderr,
  );
}

/** Wait only until FFmpeg actually spawns so HAP replies before the first IDR arrives. */
export function waitForProcessSpawn(child: ChildProcess, timeoutMs = 5000): Promise<void> {
  if (typeof child.pid === 'number' && child.pid > 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      child.off('spawn', onSpawn);
      child.off('error', onFail);
      child.off('close', onFail);
    };
    const onSpawn = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onFail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(Error('homekit_stream_failed'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(Error('homekit_stream_timeout'));
    }, timeoutMs);
    timer.unref();
    child.once('spawn', onSpawn);
    child.once('error', onFail);
    child.once('close', onFail);
  });
}
