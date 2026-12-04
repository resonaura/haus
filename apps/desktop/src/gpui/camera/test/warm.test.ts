/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { fixture, hub, id, OneFrameMedia } from './stream.js';

it('keeps one permitted server lease across recordings without keeping a decoder alive', async () => {
  const { streams, requests, createViewer } = fixture(true, undefined, false, true);
  const view = new AbortController();
  const stop = streams.hold(hub, id, view.signal);
  const spawn = vi.spyOn(OneFrameMedia.prototype, 'spawn');
  const first = streams.open(hub, id, new AbortController().signal);
  const second = streams.open(hub, id, new AbortController().signal);
  try {
    expect(requests).toEqual([]);
    expect((await first.next()).done).toBe(false);
    const decoder = spawn.mock.results[0]?.value;
    await first.return(undefined);
    expect(decoder?.kill).toHaveBeenCalled();
    expect(requests).toEqual([true]);
    expect(spawn).toHaveBeenCalledOnce();
    expect(createViewer.mock.results[0]?.value.clear).not.toHaveBeenCalled();
    expect((await second.next()).done).toBe(false);
    expect(requests).toEqual([true]);
    expect(createViewer).toHaveBeenCalledOnce();
    await second.return(undefined);
    view.abort();
    stop();
    await vi.waitFor(() => expect(requests).toEqual([true, false]));
    await vi.waitFor(() =>
      expect(createViewer.mock.results[0]?.value.clear).toHaveBeenCalledOnce(),
    );
  } finally {
    view.abort();
    stop();
    await first.return(undefined);
    await second.return(undefined);
    await streams.close();
    spawn.mockRestore();
  }
});

it('shares retention demand across views and releases when the final view dismisses', async () => {
  const { streams, requests } = fixture(true, undefined, false, true);
  const firstView = new AbortController(),
    secondView = new AbortController();
  streams.hold(hub, id, firstView.signal);
  streams.hold(hub, id, secondView.signal);
  const frames = streams.open(hub, id, new AbortController().signal);
  try {
    await frames.next();
    await frames.return(undefined);
    firstView.abort();
    await Promise.resolve();
    expect(requests).toEqual([true]);
    secondView.abort();
    await vi.waitFor(() => expect(requests).toEqual([true, false]));
  } finally {
    firstView.abort();
    secondView.abort();
    await frames.return(undefined);
    await streams.close();
  }
});

it('does not keep a visible battery/legacy source warm without Hub permission', async () => {
  const { streams, requests } = fixture();
  const view = new AbortController();
  streams.hold(hub, id, view.signal);
  const frames = streams.open(hub, id, new AbortController().signal);
  try {
    await frames.next();
    await frames.return(undefined);
    expect(requests).toEqual([true, false]);
  } finally {
    view.abort();
    await frames.return(undefined);
    await streams.close();
  }
});

it('retains an allowed owner briefly across tab dismissal while the window remains active', async () => {
  vi.useFakeTimers();
  const { streams, requests } = fixture(true, undefined, false, true);
  streams.setWindowActive(() => true);
  const view = new AbortController();
  streams.hold(hub, id, view.signal);
  const frames = streams.open(hub, id, new AbortController().signal);
  try {
    await frames.next();
    await frames.return(undefined);
    view.abort();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(requests.filter((active) => !active)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(requests.at(-1)).toBe(false);
  } finally {
    view.abort();
    await frames.return(undefined);
    await streams.close();
    vi.useRealTimers();
  }
});
