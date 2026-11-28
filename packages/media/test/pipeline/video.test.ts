/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { decodeVideoFrames } from '../../src/pipeline/video.js';
import { VideoBitmapReader } from '../../src/pipeline/bitmap.js';
import { latestFrames } from '../../src/pipeline/latest.js';

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

it('drains a slow live consumer to the newest complete frame without queueing stale frames', async () => {
  const ready = gate();
  const resume = gate();
  let stopped = false;
  async function* source() {
    yield 0;
    await resume.promise;
    for (let i = 1; i <= 1000; i++) yield i;
    ready.resolve();
  }
  const frames = latestFrames(source(), new AbortController().signal, () => {
    stopped = true;
  });
  expect((await frames.next()).value).toBe(0);
  resume.resolve();
  await ready.promise;
  expect((await frames.next()).value).toBe(1000);
  expect((await frames.next()).done).toBe(true);
  expect(stopped).toBe(true);
});

it('rejects malformed, oversized and incomplete decoder headers before allocating a frame', () => {
  const bytes = Buffer.alloc(54);
  expect(() => [...new VideoBitmapReader().read(bytes)]).toThrow('Invalid decoded');
  const reader = new VideoBitmapReader();
  expect([...reader.read(bytes.subarray(0, 12))]).toEqual([]);
  expect(() => reader.finish()).toThrow('Truncated');
  bytes.write('BM');
  bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(32, 28);
  bytes.writeInt32LE(100000, 18);
  bytes.writeInt32LE(100000, 22);
  expect(() => [...new VideoBitmapReader().read(bytes)]).toThrow('Invalid decoded');
});

it(
  'retains original dimensions, frame cadence, BGRA orientation and cancels the real decoder',
  { timeout: 20000 },
  async () => {
    const runtime = new MediaRuntime();
    const encoder = runtime.spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:size=1280x720:rate=30',
        '-vf',
        'drawbox=x=0:y=360:w=1280:h=360:color=blue:t=fill',
        '-frames:v',
        '30',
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
    const [exit] = await once(encoder, 'close');
    expect(exit).toBe(0);
    const media = Buffer.concat(chunks);
    const server = createServer((_request, response) =>
      response.writeHead(200, { 'Content-Type': 'video/mp2t' }).end(media),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture listener.');
    const controller = new AbortController();
    const frames = decodeVideoFrames(runtime, {
      source: new URL(`http://127.0.0.1:${address.port}/video.ts`),
      signal: controller.signal,
    });
    try {
      let count = 0;
      for await (const frame of frames) {
        expect([frame.width, frame.height, frame.format]).toEqual([1280, 720, 'bgra']);
        expect(frame.pixels.length).toBe(1280 * 720 * 4);
        expect(frame.pixels[2]).toBeGreaterThan(240);
        expect(frame.pixels[719 * 1280 * 4]).toBeGreaterThan(240);
        expect(frame.time).toBeCloseTo(count / 30, 3);
        count++;
      }
      expect(count).toBe(30);
      const live = decodeVideoFrames(runtime, {
        source: new URL(`http://127.0.0.1:${address.port}/video.ts`),
        signal: controller.signal,
        live: true,
      });
      expect((await live.next()).done).toBe(false);
      controller.abort();
      await expect(live.next()).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      controller.abort();
      await frames.return(undefined);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it('cancels a live wait and propagates decoder errors without unhandled rejections', async () => {
  const controller = new AbortController();
  const source = (async function* () {
    await delay(10000, undefined, { signal: controller.signal });
    yield 1;
  })();
  const frames = latestFrames(source, controller.signal, () => controller.abort());
  const next = frames.next();
  controller.abort();
  await expect(next).rejects.toMatchObject({ name: 'AbortError' });
  const failure = latestFrames(
    (async function* () {
      yield 1;
      throw new Error('decoder failed');
    })(),
    new AbortController().signal,
    () => {},
  );
  expect((await failure.next()).value).toBe(1);
  await expect(failure.next()).rejects.toThrow('decoder failed');
});

it('does not follow a playlist disguised as continuous video', { timeout: 10000 }, async () => {
  const requests: string[] = [];
  let origin = '';
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.end(`#EXTM3U\n#EXTINF:1,\n${origin}/private.ts\n`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No listener.');
  origin = `http://127.0.0.1:${address.port}`;
  const controller = new AbortController();
  const frames = decodeVideoFrames(new MediaRuntime(), {
    source: new URL(`${origin}/live.ts`),
    signal: controller.signal,
    live: true,
  });
  try {
    await expect(frames.next()).rejects.toThrow();
    expect(requests).toEqual(['/live.ts']);
  } finally {
    controller.abort();
    await frames.return(undefined);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
