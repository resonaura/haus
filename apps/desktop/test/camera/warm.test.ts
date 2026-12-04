/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CameraWarmSessions } from '../../src/main/camera/warm.js';
import type { CameraWarmRequest } from '../../src/shared/camera.js';

const hub = 'https://warm.invalid',
  camera = 'camera.garden';
const first = '00000000-0000-0000-0000-000000000001',
  second = '00000000-0000-0000-0000-000000000002';
const command = (action: CameraWarmRequest['action'], id = first) => ({ id, camera, hub, action });
function fixture(retentionAllowed = true, canRetain = false) {
  const requests: boolean[] = [];
  const state = { hub, failRelease: false, failRenew: false };
  const request = vi.fn(async (input: unknown) => {
    if (
      !input ||
      typeof input !== 'object' ||
      !('data' in input) ||
      !input.data ||
      typeof input.data !== 'object' ||
      !('active' in input.data)
    )
      throw new Error('Invalid fixture request');
    const active = input.data.active === true;
    requests.push(active);
    if (!active && state.failRelease) throw new Error('Fixture release acknowledgement lost');
    if (active && state.failRenew && requests.length > 1) throw new Error('Fixture renewal failed');
    return { warm: active, retentionAllowed, streamPath: `/api/cameras/${camera}/live/index.m3u8` };
  });
  const viewer = { request, media: vi.fn(async () => new Response()), clear: vi.fn() };
  const createViewer = vi.fn(() => viewer),
    interrupted = vi.fn(),
    onError = vi.fn();
  const sessions = new CameraWarmSessions({
    currentHub: () => state.hub,
    canRetain: () => canRetain,
    createViewer,
    onInterrupted: interrupted,
    onError,
  });
  return { sessions, requests, state, viewer, createViewer, interrupted, onError };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('keeps one permitted warm owner across tab unmounts, then releases after the bounded grace period', async () => {
  const { sessions, requests, createViewer } = fixture(true, true);
  await sessions.request(command('open'));
  await sessions.request(command('play'));
  await sessions.request(command('close'));
  await vi.advanceTimersByTimeAsync(5_000);
  await sessions.request(command('open', second));
  await sessions.request(command('play', second));
  expect(createViewer).toHaveBeenCalledOnce();
  expect(requests).toEqual([true]);
  await sessions.request(command('close', second));
  await vi.advanceTimersByTimeAsync(29_999);
  expect(requests).not.toContain(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests.at(-1)).toBe(false);
  await sessions.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('retains one server owner through recordings and routes media/signalling to that viewer', async () => {
  const { sessions, requests, viewer, createViewer } = fixture();
  await sessions.request(command('open'));
  expect(requests).toEqual([]);
  expect(sessions.viewer(camera)).toBe(viewer);
  await sessions.request(command('play'));
  await sessions.media(`haus-media://streams/${first}/${camera}/index.m3u8`, null);
  expect(viewer.media).toHaveBeenCalledExactlyOnceWith(
    `haus-media://streams/${camera}/index.m3u8`,
    null,
    undefined,
  );
  await sessions.request(command('pause'));
  expect(requests).toEqual([true]);
  await sessions.request(command('play'));
  expect(createViewer).toHaveBeenCalledOnce();
  expect(requests).toEqual([true]);
  await sessions.request(command('close'));
  expect(requests).toEqual([true, false]);
  expect(viewer.clear).toHaveBeenCalledOnce();
  expect(sessions.viewer(camera)).toBeUndefined();
  expect(() => sessions.media(`haus-media://streams/${first}/${camera}/index.m3u8`, null)).toThrow(
    'unavailable',
  );
  await sessions.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('shares the same owner across two views and closes only after the final view', async () => {
  const { sessions, requests } = fixture();
  await sessions.request(command('open'));
  await sessions.request(command('open', second));
  await sessions.request(command('play'));
  await sessions.request(command('play', second));
  await sessions.request(command('close'));
  expect(requests).toEqual([true]);
  await sessions.request(command('close', second));
  expect(requests).toEqual([true, false]);
  await sessions.close();
});

it('does not retain a battery/legacy camera during history', async () => {
  const { sessions, requests } = fixture(false);
  await sessions.request(command('open'));
  await sessions.request(command('play'));
  await sessions.request(command('pause'));
  expect(requests).toEqual([true, false]);
  await sessions.request(command('play'));
  expect(requests).toEqual([true, false, true]);
  await sessions.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('waits for late acquisition before releasing a closed view', async () => {
  const { sessions, viewer, requests } = fixture();
  const handlers: {
    resolve?: (value: { warm: boolean; retentionAllowed: boolean; streamPath: string }) => void;
  } = {};
  const pending = new Promise<{ warm: boolean; retentionAllowed: boolean; streamPath: string }>(
    (resolve) => {
      handlers.resolve = resolve;
    },
  );
  if (!handlers.resolve) throw new Error('Fixture gate was not initialized');
  const ready = { promise: pending, resolve: handlers.resolve };
  viewer.request.mockImplementationOnce(async () => {
    requests.push(true);
    return ready.promise;
  });
  await sessions.request(command('open'));
  const play = expect(sessions.request(command('play'))).rejects.toMatchObject({
    name: 'AbortError',
  });
  await vi.waitFor(() => expect(requests).toEqual([true]));
  let closed = false;
  const close = sessions.request(command('close')).then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  ready.resolve({
    warm: true,
    retentionAllowed: true,
    streamPath: `/api/cameras/${camera}/live/index.m3u8`,
  });
  await play;
  await close;
  expect(requests).toEqual([true, false]);
  expect(viewer.clear).toHaveBeenCalledOnce();
  await sessions.close();
});

it('retains an unconfirmed owner and retires it before another play', async () => {
  const { sessions, requests, state, viewer, createViewer } = fixture();
  await sessions.request(command('open'));
  await sessions.request(command('play'));
  state.failRelease = true;
  await expect(sessions.request(command('close'))).rejects.toThrow('acknowledgement lost');
  expect(viewer.clear).not.toHaveBeenCalled();
  expect(() => sessions.viewer(camera)).toThrow('confirmed');
  await sessions.request(command('open', second));
  await expect(sessions.request(command('play', second))).rejects.toThrow('acknowledgement lost');
  expect(requests.filter(Boolean)).toHaveLength(1);
  expect(createViewer).toHaveBeenCalledOnce();
  state.failRelease = false;
  await expect(sessions.request(command('pause', second))).rejects.toThrow('acknowledgement lost');
  await sessions.request(command('play', second));
  expect(requests.at(-2)).toBe(false);
  expect(requests.at(-1)).toBe(true);
  await sessions.close();
});

it('interrupts a visible reader on failed renewal and permits recovery with its original owner', async () => {
  const { sessions, state, requests, interrupted, createViewer } = fixture();
  await sessions.request(command('open'));
  await sessions.request(command('play'));
  state.failRenew = true;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(interrupted).toHaveBeenCalledExactlyOnceWith(first);
  await sessions.request(command('pause'));
  state.failRenew = false;
  await sessions.request(command('play'));
  expect(requests).toEqual([true, true, false, true]);
  expect(createViewer).toHaveBeenCalledOnce();
  await sessions.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects stale-home acquisition, mismatched views and unknown play without allocating an owner', async () => {
  const { sessions, state, requests, createViewer } = fixture();
  await expect(sessions.request(command('play'))).rejects.toThrow('Open');
  await expect(sessions.request({ ...command('open'), id: '../escape' })).rejects.toThrow(
    'Invalid',
  );
  expect(createViewer).not.toHaveBeenCalled();
  await sessions.request(command('open'));
  await sessions.request(command('play'));
  state.hub = 'https://other.invalid';
  expect(() => sessions.media(`haus-media://streams/${first}/${camera}/index.m3u8`, null)).toThrow(
    'unavailable',
  );
  await expect(sessions.request(command('play'))).rejects.toThrow('home changed');
  await expect(sessions.request({ ...command('pause'), camera: 'camera.other' })).rejects.toThrow(
    'view changed',
  );
  await sessions.request(command('close'));
  expect(requests).toEqual([true, false]);
  await sessions.close();
});
