/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { MediaRuntime } from '@haus/media/pipeline';
import { expect, it, vi } from 'vitest';
import { HostCameraStreams } from '../../src/camera/streams.js';
import { gate, OneFrameMedia, fixture, id, hub } from './stream-fixture.js';

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: async (_delay: number, _value: undefined, { signal }: { signal: AbortSignal }) => {
    signal.throwIfAborted();
  },
}));

it('shares a bounded authenticated thumbnail cache across poster/strip readers and rejects stale or invalid requests', async () => {
  const media = vi.fn(
    async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        headers: { 'content-type': 'image/jpeg' },
      }),
  );
  const clear = vi.fn(),
    create = vi.fn(() => ({ request: async () => ({}), media, clear }));
  const streams = new HostCameraStreams(new MediaRuntime(), create);
  const signal = new AbortController().signal;
  const event = (index: number) => `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`;
  const images = await Promise.all([
    streams.thumbnail(hub, event(1), signal),
    streams.thumbnail(hub, event(1), signal),
  ]);
  expect(images[0]).toBe(images[1]);
  expect(images[0]).toMatch(/^data:image\/jpeg;base64,/);
  await streams.thumbnail(hub, event(1), signal);
  expect(media).toHaveBeenCalledTimes(2);
  for (let index = 2; index <= 65; index++) await streams.thumbnail(hub, event(index), signal);
  expect(media).toHaveBeenCalledTimes(66);
  await streams.thumbnail(hub, event(1), signal);
  expect(media).toHaveBeenCalledTimes(67);
  const before = create.mock.calls.length;
  await expect(streams.thumbnail(hub, '../private', signal)).rejects.toThrow('Invalid recording');
  expect(create).toHaveBeenCalledTimes(before);
  await streams.close();
  await expect(streams.thumbnail(hub, event(1), signal)).rejects.toBeDefined();
  expect(create).toHaveBeenCalledTimes(before);
  expect(clear).toHaveBeenCalledTimes(media.mock.calls.length);
});

it('recovers repeated decoder exits beyond the former retry cap and releases on dismissal', async () => {
  const { createViewer, requests, streams } = fixture();
  const status = vi.fn();
  const controller = new AbortController();
  const frames = streams.open(hub, id, controller.signal, status);
  try {
    for (let n = 0; n < 7; n++) expect((await frames.next()).done).toBe(false);
    expect(status.mock.calls.filter(([state]) => state === 'reconnecting')).toHaveLength(6);
    expect(createViewer).toHaveBeenCalledOnce();
    controller.abort();
    await expect(frames.next()).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests).toEqual(Array.from({ length: 14 }, (_, n) => n % 2 === 0));
  } finally {
    controller.abort();
    await frames.return(undefined);
    await streams.close();
  }
});

it('falls back to HLS when a worker does not support the advertised native stream', async () => {
  const { streams, requests } = fixture(true, undefined, true);
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
  const frames = streams.open(hub, id, new AbortController().signal);
  try {
    const result = await frames.next();
    expect(result.value).toMatchObject({ width: 16, height: 8 });
    expect(spawn).toHaveBeenCalledWith(
      'ffmpeg',
      expect.arrayContaining(['-live_start_index', '-1']),
      expect.anything(),
    );
    expect(spawn.mock.calls[0]?.flat()).not.toContain('-re');
  } finally {
    await frames.return(undefined);
    await streams.close();
    spawn.mockRestore();
  }
  expect(requests).toEqual([true, false]);
});

it.each(['hls', 'mpegts'] as const)(
  'uses original %s video and releases its owner',
  async (transport) => {
    const media = vi.fn(
      async () =>
        new Response(new Uint8Array([0x47]), { headers: { 'Content-Type': 'video/mp2t' } }),
    );
    const request = vi.fn(async () => ({
      warm: true,
      streamPath: `/api/cameras/${id}/live/index.m3u8`,
      nativeStreamPath: `/api/cameras/${id}/live.ts`,
    }));
    const clear = vi.fn();
    const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
    const streams = new HostCameraStreams(
      new OneFrameMedia(),
      () => ({ request, media, clear }),
      undefined,
      transport === 'hls' ? transport : undefined,
    );
    const frames = streams.open(hub, id, new AbortController().signal);
    try {
      expect((await frames.next()).value).toMatchObject({ width: 16, height: 8 });
      if (transport === 'mpegts')
        expect(media).toHaveBeenCalledWith(
          `haus-media://streams/${id}/live.ts`,
          null,
          expect.any(AbortSignal),
        );
      else expect(media.mock.calls.flat()).not.toContain(`haus-media://streams/${id}/live.ts`);
      const args = spawn.mock.calls[0]?.[1];
      if (transport === 'mpegts') {
        expect(args).not.toContain('-live_start_index');
        expect(args).not.toContain('-re');
        expect(args).toContain(
          'select=isnan(start_t)+gte(t-start_t\\,1/120),vflip,showinfo=checksum=0',
        );
      } else {
        expect(args).toContain('-live_start_index');
        expect(args).toContain('vflip,showinfo=checksum=0');
      }
    } finally {
      await frames.return(undefined);
      await streams.close();
      spawn.mockRestore();
    }
    expect(request.mock.calls).toHaveLength(2);
    expect(clear).toHaveBeenCalledOnce();
  },
);

it('cancels a pending restart when the view closes', async () => {
  const { requests, streams } = fixture();
  const controller = new AbortController();
  const frames = streams.open(hub, id, controller.signal, (status) => {
    if (status === 'reconnecting') controller.abort();
  });
  expect((await frames.next()).done).toBe(false);
  await expect(frames.next()).rejects.toMatchObject({ name: 'AbortError' });
  expect(requests).toEqual([true, false]);
  await streams.close();
});

it('automatically retries an unavailable first frame and cancels cleanly when dismissed', async () => {
  const { requests, streams } = fixture(false);
  const controller = new AbortController();
  let retries = 0;
  const frames = streams.open(hub, id, controller.signal, (state) => {
    if (state === 'reconnecting' && ++retries === 2) controller.abort();
  });
  await expect(frames.next()).rejects.toMatchObject({ name: 'AbortError' });
  expect(retries).toBe(2);
  expect(requests).toEqual([true, false, true, false]);
  await streams.close();
});

it('defers reopening a camera until the old warm lease is released', async () => {
  const releasing = gate();
  const released = gate();
  const { requests, createViewer, streams } = fixture(true, async (active) => {
    if (active) return;
    releasing.resolve();
    await released.promise;
  });
  const signal = new AbortController().signal;
  const first = streams.open(hub, id, signal);
  const reopened = streams.open(hub, id, signal);
  try {
    expect((await first.next()).done).toBe(false);
    const stopped = first.return(undefined);
    await releasing.promise;
    const next = reopened.next();
    await Promise.resolve();
    expect(createViewer).toHaveBeenCalledOnce();
    expect(requests).toEqual([true, false]);
    released.resolve();
    await stopped;
    expect((await next).done).toBe(false);
  } finally {
    released.resolve();
    await first.return(undefined);
    await reopened.return(undefined);
    await streams.close();
  }
  expect(requests).toEqual([true, false, true, false]);
});

it('cancels a queued reopen without acquiring another warm lease', async () => {
  const releasing = gate();
  const released = gate();
  const { requests, streams } = fixture(true, async (active) => {
    if (active) return;
    releasing.resolve();
    await released.promise;
  });
  const controller = new AbortController();
  const first = streams.open(hub, id, new AbortController().signal);
  const reopened = streams.open(hub, id, controller.signal);
  try {
    expect((await first.next()).done).toBe(false);
    const stopped = first.return(undefined);
    await releasing.promise;
    const next = reopened.next();
    controller.abort();
    await expect(next).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests).toEqual([true, false]);
    released.resolve();
    await stopped;
  } finally {
    released.resolve();
    await first.return(undefined);
    await reopened.return(undefined);
    await streams.close();
  }
});

it('lets an in-flight warm request settle before releasing after cancellation', async () => {
  const acquiring = gate();
  const acquired = gate();
  let requestSignal: AbortSignal | undefined;
  const { requests, streams } = fixture(true, async (active, _owner, signal) => {
    if (!active) return;
    requestSignal = signal;
    acquiring.resolve();
    await acquired.promise;
  });
  const controller = new AbortController();
  const frames = streams.open(hub, id, controller.signal);
  const stopped = expect(frames.next()).rejects.toMatchObject({ name: 'AbortError' });
  try {
    await acquiring.promise;
    controller.abort();
    expect(requestSignal?.aborted).toBe(false);
    expect(requests).toEqual([true]);
    acquired.resolve();
    await stopped;
    expect(requests).toEqual([true, false]);
  } finally {
    acquired.resolve();
    await frames.return(undefined);
    await streams.close();
  }
});

it('confirms release before recovering with the same viewer after a lost acknowledgement', async () => {
  const writes: [boolean, number][] = [];
  let allowRelease = false;
  const { createViewer, streams } = fixture(true, async (active, owner) => {
    writes.push([active, owner]);
    if (!active && !allowRelease) throw new Error('Fixture lost the release acknowledgement.');
  });
  const signal = new AbortController().signal;
  const first = streams.open(hub, id, signal);
  expect((await first.next()).done).toBe(false);
  await expect(first.return(undefined)).rejects.toThrow('lost the release acknowledgement');

  await expect(streams.open(hub, id, signal).next()).rejects.toThrow(
    'lost the release acknowledgement',
  );
  expect(createViewer).toHaveBeenCalledOnce();
  expect(writes).toEqual([
    [true, 1],
    [false, 1],
    [false, 1],
  ]);

  allowRelease = true;
  const recovered = streams.open(hub, id, signal);
  try {
    expect((await recovered.next()).done).toBe(false);
    expect(writes.slice(-2)).toEqual([
      [false, 1],
      [true, 1],
    ]);
    expect(createViewer).toHaveBeenCalledOnce();
  } finally {
    await recovered.return(undefined);
    await streams.close();
  }
});

it('keeps cameras with the same entity ID on different Hubs independent', async () => {
  const { createViewer, streams } = fixture();
  const signal = new AbortController().signal;
  const otherHub = 'http://other-hub.test';
  const first = streams.open(hub, id, signal);
  const other = streams.open(otherHub, id, signal);
  try {
    expect((await first.next()).done).toBe(false);
    expect((await other.next()).done).toBe(false);
    expect(createViewer.mock.calls).toEqual([[hub], [otherHub]]);
  } finally {
    await streams.close();
    await first.return(undefined);
    await other.return(undefined);
  }
});

it('validates recording UUIDs, reuses a warm hub viewer across scrubs, and clears on shutdown', async () => {
  const clear = vi.fn();
  const media = vi.fn(async () => new Response(null, { status: 404 }));
  const createViewer = vi.fn(() => ({
    request: async () => ({}),
    media,
    clear,
  }));
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
  const runtime = new OneFrameMedia();
  const streams = new HostCameraStreams(runtime, createViewer);

  const bad = streams.openRecording(hub, 'not-a-uuid', new AbortController().signal);
  await expect(bad.next()).rejects.toThrow('Invalid recording.');

  const validId = '12345678-1234-1234-1234-1234567890ab';
  const status = vi.fn();
  const frames = streams.openRecording(hub, validId, new AbortController().signal, {
    original: true,
    startSeconds: 4.5,
    onStatus: status,
  });
  let scrubbed: ReturnType<HostCameraStreams['openRecording']> | undefined;
  try {
    expect((await frames.next()).done).toBe(false);
    expect(status).toHaveBeenCalledWith('playing');
    expect(spawn).toHaveBeenCalledWith(
      'ffmpeg',
      expect.arrayContaining(['-ss', '4.5', '-thread_type', 'slice']),
      expect.anything(),
    );
    expect(spawn.mock.calls[0]?.[1]).not.toContain('-re');
    expect(spawn.mock.calls[0]?.[1]).not.toContain('-hwaccel');
    await frames.return(undefined);
    scrubbed = streams.openRecording(hub, validId, new AbortController().signal, {
      original: true,
      startSeconds: 9,
    });
    expect((await scrubbed.next()).done).toBe(false);
    expect(createViewer).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(0);
  } finally {
    await frames.return(undefined);
    await scrubbed?.return(undefined);
    await streams.close();
    expect(clear).toHaveBeenCalledTimes(1);
    spawn.mockRestore();
  }
});

it('falls back to HLS after consecutive continuous transport failures without frames', async () => {
  const media = vi.fn(async (url: string) => {
    if (url.endsWith('/live.ts')) return new Response(null, { status: 503 });
    return new Response(null, { status: 404 });
  });
  const request = vi.fn(async () => ({
    warm: true,
    streamPath: `/api/cameras/${id}/live/index.m3u8`,
    nativeStreamPath: `/api/cameras/${id}/live.ts`,
  }));
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
  const streams = new HostCameraStreams(
    new OneFrameMedia(),
    () => ({
      request,
      media,
      clear: vi.fn(),
    }),
    undefined,
    'mpegts',
  );
  const frames = streams.open(hub, id, new AbortController().signal);
  try {
    expect((await frames.next()).value).toMatchObject({ width: 16, height: 8 });
    expect(media.mock.calls.filter(([url]) => url.endsWith('/live.ts'))).toHaveLength(2);
    expect(spawn).toHaveBeenCalledWith(
      'ffmpeg',
      expect.arrayContaining(['-live_start_index', '-1']),
      expect.anything(),
    );
  } finally {
    await frames.return(undefined);
    await streams.close();
    spawn.mockRestore();
  }
});

it('survives a transient lease release failure mid-stream and recovers', async () => {
  let failFirstRelease = true;
  let warmCalls = 0;
  const { streams } = fixture(true, async (active) => {
    if (active) warmCalls++;
    else if (failFirstRelease) {
      failFirstRelease = false;
      throw new Error('Transient release timeout.');
    }
  });
  const statuses: string[] = [];
  const frames = streams.open(hub, id, new AbortController().signal, (status) => {
    statuses.push(status);
  });
  try {
    expect((await frames.next()).done).toBe(false);
    expect((await frames.next()).done).toBe(false);
    expect(warmCalls).toBe(2);
    expect(statuses).toContain('reconnecting');
  } finally {
    await frames.return(undefined);
    await streams.close();
  }
});

it('remembers mid-view native failures across tab return and retries native after its cooldown', async () => {
  const media = vi.fn(async () => new Response(new Uint8Array([0x47])));
  const request = vi.fn(async () => ({
    warm: true,
    streamPath: `/api/cameras/${id}/live/index.m3u8`,
    nativeStreamPath: `/api/cameras/${id}/live.ts`,
  }));
  const create = vi.fn(() => ({ request, media, clear: vi.fn() }));
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
  const streams = new HostCameraStreams(new OneFrameMedia(), create, undefined, 'mpegts');
  const controller = new AbortController();
  const release = streams.hold(hub, id, controller.signal);
  const frames = streams.open(hub, id, controller.signal);
  let reopened: ReturnType<HostCameraStreams['open']> | undefined;
  try {
    for (let attempt = 0; attempt < 3; attempt++) expect((await frames.next()).done).toBe(false);
    expect(spawn.mock.calls[2]?.[1]).toContain('-live_start_index');
    await frames.return(undefined);
    reopened = streams.open(hub, id, controller.signal);
    expect((await reopened.next()).done).toBe(false);
    expect(spawn.mock.calls[3]?.[1]).toContain('-live_start_index');
    expect(create).toHaveBeenCalledOnce();
    clock.mockReturnValue(62_000);
    expect((await reopened.next()).done).toBe(false);
    expect(spawn.mock.calls[4]?.[1]).not.toContain('-live_start_index');
  } finally {
    controller.abort();
    release();
    await frames.return(undefined);
    await reopened?.return(undefined);
    await streams.close();
    spawn.mockRestore();
    clock.mockRestore();
  }
});

it('overlaps live.ts HTTP roundtrip with local FFmpeg startup', async () => {
  const responseGate = gate();
  let spawnObservedBeforeHeaders = false;
  let headersResolved = false;
  const media = vi.fn(async () => {
    await responseGate.promise;
    headersResolved = true;
    return new Response(new Uint8Array([0x47]), { headers: { 'Content-Type': 'video/mp2t' } });
  });
  const request = vi.fn(async () => ({
    warm: true,
    streamPath: `/api/cameras/${id}/live/index.m3u8`,
    nativeStreamPath: `/api/cameras/${id}/live.ts`,
  }));
  const baseSpawn = OneFrameMedia.prototype.spawn;
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn').mockImplementation(function (
    this: OneFrameMedia,
    ...args: Parameters<OneFrameMedia['spawn']>
  ) {
    if (!headersResolved) spawnObservedBeforeHeaders = true;
    responseGate.resolve();
    return baseSpawn.apply(this, args);
  });
  const streams = new HostCameraStreams(
    new OneFrameMedia(),
    () => ({ request, media, clear: vi.fn() }),
    undefined,
    'mpegts',
  );
  const frames = streams.open(hub, id, new AbortController().signal);
  try {
    expect((await frames.next()).value).toMatchObject({ width: 16, height: 8 });
    expect(spawnObservedBeforeHeaders).toBe(true);
    expect(spawn.mock.calls[0]?.[1]).toContain('-thread_type');
    expect(spawn.mock.calls[0]?.[1]).toContain('slice');
  } finally {
    responseGate.resolve();
    await frames.return(undefined);
    await streams.close();
    spawn.mockRestore();
  }
});
