/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { HostCameraStreams } from '../../src/camera/streams.js';
import { fixture, gate, hub, id, OneFrameMedia } from './stream-fixture.js';

it('resolves a transient release failure with the same owner before reporting shutdown success', async () => {
  let releases = 0;
  const { streams, requests, createViewer } = fixture(true, async (active) => {
    if (!active && ++releases === 1) throw new Error('transient acknowledgement loss');
  });
  const frames = streams.open(hub, id, new AbortController().signal);
  expect((await frames.next()).done).toBe(false);
  await streams.close();
  expect(requests).toEqual([true, false, false]);
  expect(createViewer).toHaveBeenCalledOnce();
  expect(createViewer.mock.results[0]?.value.clear).toHaveBeenCalledOnce();
});

it('retains the original owner when shutdown cannot confirm a release and retries that owner', async () => {
  let allowed = false;
  const writes: [boolean, number][] = [];
  const { streams, createViewer } = fixture(true, async (active, owner) => {
    writes.push([active, owner]);
    if (!active && !allowed) throw new Error('release not acknowledged');
  });
  const frames = streams.open(hub, id, new AbortController().signal);
  expect((await frames.next()).done).toBe(false);
  await expect(frames.return(undefined)).rejects.toThrow('release not acknowledged');
  const viewer = createViewer.mock.results[0]?.value;
  expect(viewer).toBeDefined();
  try {
    await expect(streams.close()).rejects.toThrow('Camera shutdown could not be confirmed');
    expect(viewer?.clear).not.toHaveBeenCalled();
    expect(createViewer).toHaveBeenCalledOnce();
    expect(writes).toEqual([
      [true, 1],
      [false, 1],
      [false, 1],
    ]);
    allowed = true;
    await streams.close();
    expect(writes.at(-1)).toEqual([false, 1]);
    expect(viewer?.clear).toHaveBeenCalledOnce();
    await streams.close();
    expect(writes).toHaveLength(4);
  } finally {
    allowed = true;
    await streams.close();
  }
});

it('waits for an in-flight acquisition and its release before completing shutdown', async () => {
  const entered = gate(),
    acquire = gate(),
    releasing = gate(),
    release = gate();
  const { streams, requests, createViewer } = fixture(true, async (active) => {
    if (active) {
      entered.resolve();
      await acquire.promise;
    } else {
      releasing.resolve();
      await release.promise;
    }
  });
  const frames = streams.open(hub, id, new AbortController().signal);
  const opening = expect(frames.next()).rejects.toMatchObject({ name: 'AbortError' });
  await entered.promise;
  let stopped = false;
  const closing = streams.close().then(() => {
    stopped = true;
  });
  try {
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(requests).toEqual([true]);
    acquire.resolve();
    await releasing.promise;
    expect(stopped).toBe(false);
    expect(createViewer.mock.results[0]?.value.clear).not.toHaveBeenCalled();
    release.resolve();
    await closing;
    await opening;
    expect(requests).toEqual([true, false]);
    expect(createViewer.mock.results[0]?.value.clear).toHaveBeenCalledOnce();
  } finally {
    acquire.resolve();
    release.resolve();
    await closing;
  }
});

it('closes a recording suspended after a frame before its consumer asks for another frame', async () => {
  const clear = vi.fn();
  const runtime = new OneFrameMedia();
  const spawn = vi.spyOn(runtime, 'spawn');
  const streams = new HostCameraStreams(runtime, () => ({
    request: async () => ({}),
    media: async () => new Response(null, { status: 404 }),
    clear,
  }));
  const frames = streams.openRecording(
    hub,
    '00000000-0000-0000-0000-000000000040',
    new AbortController().signal,
  );
  expect((await frames.next()).done).toBe(false);
  const child = spawn.mock.results[0]?.value;
  expect(clear).not.toHaveBeenCalled();
  await streams.close();
  expect(child?.kill).toHaveBeenCalled();
  expect(clear).toHaveBeenCalledOnce();
  expect((await frames.next()).done).toBe(true);
});

it('does not report a later shutdown as successful after an unconfirmed recording cleanup', async () => {
  const streams = new HostCameraStreams(new OneFrameMedia(), () => ({
    request: async () => ({}),
    media: async () => new Response(null, { status: 404 }),
    clear: () => {
      throw new Error('fixture cleanup failed');
    },
  }));
  const frames = streams.openRecording(
    hub,
    '00000000-0000-0000-0000-000000000040',
    new AbortController().signal,
  );
  expect((await frames.next()).done).toBe(false);
  await expect(streams.close()).rejects.toThrow('Camera shutdown could not be confirmed');
  await expect(streams.close()).rejects.toThrow('Camera shutdown could not be confirmed');
});
