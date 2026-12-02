/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { beforeAll, expect, it } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { decodeVideoFrames } from '../../src/pipeline/video.js';

let clip: Buffer;
beforeAll(async () => {
  const encoder = new MediaRuntime().spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:size=1280x720:rate=30',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-f',
      'mpegts',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const chunks: Buffer[] = [];
  encoder.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
  expect((await once(encoder, 'close'))[0]).toBe(0);
  clip = Buffer.concat(chunks);
});

it.each([false, true])(
  'paces a real 720p30 live transport burst, including a stalled consumer (%s)',
  { timeout: 15000 },
  async (stall) => {
    const server = createServer((_request, response) =>
      response.writeHead(200, { 'content-type': 'video/mp2t' }).end(clip),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('The burst fixture did not listen');
    const abort = new AbortController();
    const frames = decodeVideoFrames(new MediaRuntime(), {
      source: new URL(`http://127.0.0.1:${address.port}/live.ts`),
      live: true,
      signal: abort.signal,
    });
    const presented: { time: number; at: number }[] = [];
    try {
      for await (const frame of frames) {
        expect([frame.width, frame.height]).toEqual([1280, 720]);
        if (frame.time === undefined) throw new Error('No source timestamp');
        presented.push({ time: frame.time, at: performance.now() });
        if (stall && presented.length === 15) await delay(180);
      }
      expect(presented.length).toBeGreaterThanOrEqual(stall ? 48 : 54);
      const first = presented[0],
        last = presented.at(-1);
      if (!first || !last) throw new Error('No presented pictures');
      const fps = ((presented.length - 1) * 1000) / (last.at - first.at);
      expect(fps).toBeGreaterThanOrEqual(stall ? 23 : 26);
      expect(fps).toBeLessThanOrEqual(32);
      for (let i = 1; i < presented.length; i++) {
        expect(presented[i]!.at - presented[i - 1]!.at).toBeGreaterThanOrEqual(10);
        expect(presented[i]!.time).toBeGreaterThan(presented[i - 1]!.time);
      }
      expect(last.time).toBeCloseTo(59 / 30, 2);
    } finally {
      abort.abort();
      await frames.return(undefined);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
