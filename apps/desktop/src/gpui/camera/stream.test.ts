/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { MediaRuntime } from '@haus/media/pipeline';
import { expect, it, vi } from 'vitest';
import { GpuiCameraStreams } from './stream.js';

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: async (_delay: number, _value: undefined, { signal }: { signal: AbortSignal }) => {
    signal.throwIfAborted();
  },
}));

const id = 'camera.fixture';
const hub = 'http://hub.test';

it('shares a bounded authenticated thumbnail cache across poster/strip readers and rejects stale or invalid requests', async () => {
  const media = vi.fn(
    async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        headers: { 'content-type': 'image/jpeg' },
      }),
  );
  const clear = vi.fn(),
    create = vi.fn(() => ({ request: async () => ({}), media, clear }));
  const streams = new GpuiCameraStreams(new MediaRuntime(), create);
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

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

class OneFrameMedia extends MediaRuntime {
  override spawn(..._args: Parameters<MediaRuntime['spawn']>): ChildProcess {
    const child = new ChildProcess();
    const output = new PassThrough();
    child.stdout = output;
    output.once('end', () => {
      Object.defineProperty(child, 'exitCode', { value: 0 });
      child.emit('close', 0);
    });
    vi.spyOn(child, 'kill').mockImplementation(() => {
      child.emit('close', null, 'SIGKILL');
      return true;
    });
    const header = Buffer.alloc(54);
    header.write('BM');
    header.writeUInt32LE(54 + 16 * 8 * 4, 2);
    header.writeUInt32LE(54, 10);
    header.writeUInt32LE(40, 14);
    header.writeInt32LE(16, 18);
    header.writeInt32LE(8, 22);
    header.writeUInt16LE(1, 26);
    header.writeUInt16LE(32, 28);
    output.end(Buffer.concat([header, Buffer.alloc(16 * 8 * 4)]));
    return child;
  }
}

function fixture(
  warm = true,
  onWarm?: (active: boolean, owner: number, signal: AbortSignal) => Promise<void>,
  native = false,
) {
  const requests: boolean[] = [];
  let viewers = 0;
  const createViewer = vi.fn((_hub: string) => {
    const owner = ++viewers;
    return {
      request: async (input: unknown, signal: AbortSignal) => {
        expect(input).toMatchObject({ method: 'POST', path: `/api/cameras/${id}/warm` });
        if (!input || typeof input !== 'object' || !('data' in input))
          throw new Error('Missing data');
        const { data } = input;
        if (
          !data ||
          typeof data !== 'object' ||
          !('active' in data) ||
          typeof data.active !== 'boolean'
        ) {
          throw new Error('Missing activity');
        }
        requests.push(data.active);
        await onWarm?.(data.active, owner, signal);
        return {
          warm: warm && data.active,
          streamPath: `/api/cameras/${id}/live/index.m3u8`,
          ...(native ? { nativeStreamPath: `/api/cameras/${id}/live.ts` } : {}),
        };
      },
      media: async () => new Response(null, { status: 404 }),
      clear: vi.fn(),
    };
  });
  return {
    requests,
    createViewer,
    streams: new GpuiCameraStreams(new OneFrameMedia(), createViewer),
  };
}

it('bounds repeated decoder exits and renews the same warm owner', async () => {
  const { createViewer, requests, streams } = fixture();
  const status = vi.fn();
  const frames = streams.open(hub, id, new AbortController().signal, status);
  for (let i = 0; i < 4; i++) expect((await frames.next()).done).toBe(false);
  await expect(frames.next()).rejects.toThrow('The live camera stream ended.');
  expect(status.mock.calls.map(([value]) => value)).toEqual([
    'playing',
    'reconnecting',
    'playing',
    'reconnecting',
    'playing',
    'reconnecting',
    'playing',
  ]);
  expect(createViewer).toHaveBeenCalledOnce();
  expect(requests).toEqual([true, false, true, false, true, false, true, false]);
  await streams.close();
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
    expect(spawn.mock.calls[0]?.flat()).toContain('-re');
  } finally {
    await frames.return(undefined);
    await streams.close();
    spawn.mockRestore();
  }
  expect(requests).toEqual([true, false]);
});

it('prefers continuous original video, leaves out HLS buffering and releases its owner', async () => {
  const media = vi.fn(
    async () => new Response(new Uint8Array([0x47]), { headers: { 'Content-Type': 'video/mp2t' } }),
  );
  const request = vi.fn(async () => ({
    warm: true,
    streamPath: `/api/cameras/${id}/live/index.m3u8`,
    nativeStreamPath: `/api/cameras/${id}/live.ts`,
  }));
  const clear = vi.fn();
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
  const streams = new GpuiCameraStreams(new OneFrameMedia(), () => ({ request, media, clear }));
  const frames = streams.open(hub, id, new AbortController().signal);
  try {
    expect((await frames.next()).value).toMatchObject({ width: 16, height: 8 });
    expect(media).toHaveBeenCalledWith(
      `haus-media://streams/${id}/live.ts`,
      null,
      expect.any(AbortSignal),
    );
    const args = spawn.mock.calls[0]?.[1];
    expect(args).not.toContain('-live_start_index');
    expect(args).not.toContain('-re');
    expect(args).toContain('vflip,showinfo=checksum=0');
  } finally {
    await frames.return(undefined);
    await streams.close();
    spawn.mockRestore();
  }
  expect(request.mock.calls).toHaveLength(2);
  expect(clear).toHaveBeenCalledOnce();
});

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

it('leaves failed initial negotiation to the manual Retry control', async () => {
  const { requests, streams } = fixture(false);
  const status = vi.fn();
  const frames = streams.open(hub, id, new AbortController().signal, status);
  await expect(frames.next()).rejects.toThrow('Haus Hub did not provide an HLS camera stream.');
  expect(status).not.toHaveBeenCalled();
  expect(requests).toEqual([true, false]);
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

it('confirms release with the previous owner before opening a fresh viewer after a lost acknowledgement', async () => {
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
      [true, 2],
    ]);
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

it('validates recording UUIDs and tears down relay and viewer cleanly on openRecording', async () => {
  const clear = vi.fn();
  const media = vi.fn(async () => new Response(null, { status: 404 }));
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
  const runtime = new OneFrameMedia();
  const streams = new GpuiCameraStreams(runtime, () => ({
    request: async () => ({}),
    media,
    clear,
  }));

  const bad = streams.openRecording(hub, 'not-a-uuid', new AbortController().signal);
  await expect(bad.next()).rejects.toThrow('Invalid recording.');

  const validId = '12345678-1234-1234-1234-1234567890ab';
  const status = vi.fn();
  const frames = streams.openRecording(hub, validId, new AbortController().signal, {
    original: true,
    startSeconds: 4.5,
    onStatus: status,
  });
  try {
    expect((await frames.next()).done).toBe(false);
    expect(status).toHaveBeenCalledWith('playing');
    expect(spawn).toHaveBeenCalledWith(
      'ffmpeg',
      expect.arrayContaining(['-ss', '4.5']),
      expect.anything(),
    );
  } finally {
    await frames.return(undefined);
    expect(clear).toHaveBeenCalledTimes(1);
    await streams.close();
    spawn.mockRestore();
  }
});
