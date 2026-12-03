/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { spawnRawVideoDecoder } from '../../src/pipeline/frames.js';
import { MediaRuntime } from '../../src/pipeline/tools.js';

it(
  'samples changing activity pictures between sparse camera keyframes',
  { timeout: 10000 },
  async () => {
    const runtime = new MediaRuntime();
    const encoded = runtime.spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=30',
        '-t',
        '4',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-g',
        '300',
        '-keyint_min',
        '300',
        '-sc_threshold',
        '0',
        '-f',
        'mpegts',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const input: Buffer[] = [];
    encoded.stdout?.on('data', (bytes: Buffer) => input.push(bytes));
    encoded.stderr?.resume();
    expect((await once(encoded, 'close'))[0]).toBe(0);
    const server = createServer((_request, response) => response.end(Buffer.concat(input)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No activity fixture listener');
    const decoder = spawnRawVideoDecoder({
      runtime,
      source: `http://127.0.0.1:${address.port}/camera.ts`,
      width: 160,
      height: 90,
      fps: 1,
    });
    const output: Buffer[] = [],
      errors: Buffer[] = [];
    decoder.stdout?.on('data', (bytes: Buffer) => output.push(bytes));
    decoder.stderr?.on('data', (bytes: Buffer) => errors.push(bytes));
    try {
      expect((await once(decoder, 'close'))[0], Buffer.concat(errors).toString()).toBe(0);
      const bytes = Buffer.concat(output),
        frameBytes = 160 * 90 * 3;
      expect(bytes.length).toBe(4 * frameBytes);
      const pictures = new Set<string>();
      for (let offset = 0; offset < bytes.length; offset += frameBytes)
        pictures.add(
          createHash('sha256')
            .update(bytes.subarray(offset, offset + frameBytes))
            .digest('hex'),
        );
      expect(pictures.size).toBe(4);
    } finally {
      if (decoder.exitCode === null && decoder.signalCode === null) decoder.kill('SIGKILL');
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
