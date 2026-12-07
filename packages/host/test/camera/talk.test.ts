/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { expect, it } from 'vitest';
import { CameraTalkUpload } from '../../src/camera/talk.js';

function fixture() {
  let body: ReadableStream<Uint8Array> | undefined;
  let signal: AbortSignal | undefined;
  const upload = new CameraTalkUpload(async (_path, init) => {
    if (!(init.body instanceof ReadableStream) || !init.signal)
      throw new Error('Missing upload body or cancellation.');
    body = init.body;
    signal = init.signal;
    return new Response(
      new ReadableStream({
        start(controller) {
          signal?.addEventListener('abort', () => controller.close(), { once: true });
        },
      }),
    );
  });
  return { upload, body: () => body, signal: () => signal };
}

it('bounds a stalled upload and aborts instead of queueing an entire microphone session', async () => {
  const test = fixture();
  await test.upload.start('camera.entry');
  let accepted = 0;
  const writing = async () => {
    for (let chunk = 0; chunk < 32; chunk++) {
      await test.upload.write(new Uint8Array(1024));
      accepted++;
    }
  };
  try {
    await expect(writing()).rejects.toThrow('too slow');
    expect(accepted).toBeLessThanOrEqual(3);
    expect(test.signal()?.aborted).toBe(true);
    expect(() => test.upload.write(new Uint8Array(1))).toThrow('not active');
  } finally {
    test.upload.stop();
    await test.body()?.cancel();
  }
});

it('preserves microphone chunk order and closes a pending write on cancellation', async () => {
  const test = fixture();
  await test.upload.start('camera.entry');
  const reader = test.body()?.getReader();
  if (!reader) throw new Error('Missing fixture reader.');
  try {
    const first = test.upload.write(new Uint8Array([1, 2, 3]));
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2, 3]));
    await first;
    const second = test.upload.write(new Uint8Array([4, 5]));
    expect((await reader.read()).value).toEqual(new Uint8Array([4, 5]));
    await second;
    const pending = async () => {
      for (let chunk = 0; chunk < 32; chunk++) await test.upload.write(new Uint8Array(1024));
    };
    const rejected = expect(pending()).rejects.toThrow();
    await new Promise<void>((resolve) => setImmediate(resolve));
    test.upload.stop();
    await rejected;
    expect(test.signal()?.aborted).toBe(true);
  } finally {
    test.upload.stop();
    await reader.cancel();
  }
});

it('rejects an invalid target before replacing an existing session', async () => {
  const test = fixture();
  await test.upload.start('camera.entry');
  try {
    await expect(test.upload.start('camera.entry/other')).rejects.toThrow('Invalid camera');
    expect(test.signal()?.aborted).toBe(false);
  } finally {
    test.upload.stop();
    await test.body()?.cancel();
  }
});
