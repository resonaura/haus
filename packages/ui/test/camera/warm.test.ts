/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CameraWarmStatus } from '@haus/core/transport';
import { CameraWarmLease, type CameraWarmPort } from '../../src/controls/camera/warm.js';

function gate<T>() {
  const handlers: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((resolve) => {
    handlers.resolve = resolve;
  });
  if (!handlers.resolve) throw new Error('Uninitialized fixture gate');
  return { promise, resolve: handlers.resolve };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('retains only the warm lease during history and reuses it when live returns', async () => {
  const touch = vi.fn(async (active: boolean) => ({ warm: active, retentionAllowed: true }));
  const lease = new CameraWarmLease({ touch }, { onError: vi.fn() });
  const view = new AbortController(),
    first = new AbortController(),
    second = new AbortController();
  lease.hold(view.signal);
  const live = await lease.acquire(first.signal);
  first.abort();
  await lease.flush();
  expect(live.signal.aborted).toBe(true);
  expect(touch.mock.calls.map(([active]) => active)).toEqual([true]);
  await lease.acquire(second.signal);
  expect(touch).toHaveBeenCalledOnce();
  second.abort();
  await lease.flush();
  await vi.advanceTimersByTimeAsync(30_000);
  await lease.flush();
  expect(touch.mock.calls.map(([active]) => active)).toEqual([true, true, false]);
  view.abort();
  await lease.close();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([false, undefined])(
  'does not retain a battery or legacy lease without explicit permission (%s)',
  async (retentionAllowed) => {
    const touch = vi.fn(async (active: boolean) => ({ warm: active, retentionAllowed }));
    const lease = new CameraWarmLease({ touch }, { onError: vi.fn() });
    const view = new AbortController(),
      live = new AbortController();
    lease.hold(view.signal);
    await lease.acquire(live.signal);
    live.abort();
    await lease.flush();
    expect(touch.mock.calls.map(([active]) => active)).toEqual([true, false]);
    view.abort();
    await lease.close();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it('finishes a pending acquisition before cancelling its exact warm owner', async () => {
  const entered = gate<void>(),
    ready = gate<CameraWarmStatus>();
  let requestSignal: AbortSignal | undefined;
  const touch = vi.fn<CameraWarmPort['touch']>(async (active, signal) => {
    if (!active) return { warm: false };
    requestSignal = signal;
    entered.resolve();
    return ready.promise;
  });
  const lease = new CameraWarmLease({ touch }, { onError: vi.fn() }),
    live = new AbortController();
  const result = expect(lease.acquire(live.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await entered.promise;
  live.abort();
  expect(requestSignal?.aborted).toBe(false);
  expect(touch.mock.calls.map(([active]) => active)).toEqual([true]);
  ready.resolve({ warm: true, retentionAllowed: true });
  await result;
  await lease.flush();
  expect(touch.mock.calls.map(([active]) => active)).toEqual([true, false]);
  await lease.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('requires release acknowledgement before opening another reader after a failed close', async () => {
  let confirmed = false;
  const touch = vi.fn(async (active: boolean) => {
    if (!active && !confirmed) throw new Error('Unconfirmed fixture release');
    return { warm: active };
  });
  const lease = new CameraWarmLease({ touch }, { onError: vi.fn() }),
    live = new AbortController();
  await lease.acquire(live.signal);
  live.abort();
  await expect(lease.flush()).rejects.toThrow('Unconfirmed fixture release');
  expect(lease.ownerPossible).toBe(true);
  await expect(lease.acquire(new AbortController().signal)).rejects.toThrow(
    'Unconfirmed fixture release',
  );
  expect(touch.mock.calls.filter(([active]) => active)).toHaveLength(1);
  confirmed = true;
  await lease.acquire(new AbortController().signal);
  expect(touch.mock.calls.filter(([active]) => active)).toHaveLength(2);
  await lease.close();
  expect(lease.ownerPossible).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('aborts playback on heartbeat failure and retires before allowing live to reopen', async () => {
  let renewals = 0;
  const touch = vi.fn(async (active: boolean) => {
    if (active && ++renewals === 2) throw new Error('Fixture heartbeat failed');
    return { warm: active, retentionAllowed: true };
  });
  const error = vi.fn(),
    lease = new CameraWarmLease({ touch }, { onError: error });
  const view = new AbortController();
  lease.hold(view.signal);
  const live = await lease.acquire(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(live.signal.aborted).toBe(true);
  expect(error).toHaveBeenCalledOnce();
  await lease.flush();
  expect(lease.ownerPossible).toBe(false);
  await lease.acquire(new AbortController().signal);
  expect(touch.mock.calls.map(([active]) => active)).toEqual([true, true, false, true]);
  view.abort();
  await lease.close();
  expect(vi.getTimerCount()).toBe(0);
});
