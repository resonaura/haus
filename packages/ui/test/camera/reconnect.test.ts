/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CameraQrSession,
  type CameraReconnectPort,
} from '../../src/components/cameras/reconnect/session.js';
import type { CameraReconnectRequest } from '@haus/core/transport';

const sessions: CameraQrSession[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  vi.useRealTimers();
});
function fixture(
  override?: CameraReconnectPort['request'],
  connected = vi.fn<() => Promise<void>>(async () => {}),
) {
  const calls: CameraReconnectRequest[] = [];
  const port: CameraReconnectPort = {
    info: async () => ({
      cameraId: 'camera.front',
      name: 'Front',
      available: false,
      options: ['retry', 'qr'],
    }),
    request: async (input, signal) => {
      calls.push(input);
      signal.throwIfAborted();
      if (override) return override(input, signal);
      if (input.action === 'qr-state')
        return {
          loggedIn: false,
          region: 'us',
          regions: [
            { id: 'us', name: 'America' },
            { id: 'eu', name: 'Europe' },
          ],
        };
      if (input.action === 'qr-start')
        return { token: `private-${input.region}`, qrPayload: `payload-${input.region}` };
      return { loggedIn: true };
    },
    encodeQr: (payload) => ({ size: 29, path: payload }),
  };
  const session = new CameraQrSession(port, connected);
  sessions.push(session);
  return { session, calls, connected };
}
describe('shared camera QR ownership and recovery', () => {
  it('exposes a matrix but never the token or original payload as view state', async () => {
    const f = fixture();
    await f.session.open();
    expect(f.session.snapshot().phase).toBe('waiting');
    expect(f.calls.map((call) => call.action)).toEqual(['qr-state', 'qr-start']);
    expect(JSON.stringify(f.session.snapshot())).not.toContain('private-');
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.connected).toHaveBeenCalledTimes(1);
    expect(f.session.snapshot().qr).toBeUndefined();
    const count = f.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.calls).toHaveLength(count);
  });
  it('ignores a challenge that arrives after closing', async () => {
    const pending = Promise.withResolvers<unknown>();
    const f = fixture(async () => pending.promise);
    const opening = f.session.open('us');
    f.session.close();
    pending.resolve({ token: 'private-closed', qrPayload: 'payload-closed' });
    await opening;
    expect(f.session.snapshot().qr).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.calls).toHaveLength(1);
    expect(f.connected).not.toHaveBeenCalled();
  });
  it('prevents the previous region from replacing a newer QR challenge', async () => {
    const old = Promise.withResolvers<unknown>();
    const f = fixture(async (input) =>
      input.action === 'qr-start' && input.region === 'eu'
        ? old.promise
        : { token: 'private-us', qrPayload: 'payload-us' },
    );
    const first = f.session.open('eu');
    await f.session.open('us');
    old.resolve({ token: 'private-eu', qrPayload: 'payload-eu' });
    await first;
    expect(f.session.snapshot().region).toBe('us');
    expect(f.session.snapshot().qr?.path).toBe('payload-us');
  });
  it('bounds transient polls without automatically replaying QR start', async () => {
    const f = fixture(async (input) => {
      if (input.action === 'qr-state') return { loggedIn: false, region: 'us', regions: [] };
      if (input.action === 'qr-start') return { token: 'private-us', qrPayload: 'payload-us' };
      throw Error('The Hub request failed (502).');
    });
    await f.session.open();
    await vi.advanceTimersByTimeAsync(8000);
    expect(f.calls.filter((call) => call.action === 'qr-start')).toHaveLength(1);
    expect(f.calls.filter((call) => call.action === 'qr-poll')).toHaveLength(4);
    expect(f.session.snapshot().phase).toBe('error');
    const count = f.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.calls).toHaveLength(count);
  });
  it('recognizes an already saved login after a lost poll acknowledgement', async () => {
    let stateReads = 0;
    const f = fixture(async (input) => {
      if (input.action === 'qr-state')
        return { loggedIn: ++stateReads > 1, region: 'us', regions: [] };
      if (input.action === 'qr-start') return { token: 'private-us', qrPayload: 'payload-us' };
      throw Error('Request timed out');
    });
    await f.session.open();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.connected).toHaveBeenCalledTimes(1);
    expect(f.session.snapshot().phase).toBe('connected');
  });
  it('does not replay a failed camera refresh or start another login automatically', async () => {
    const connected = vi.fn<() => Promise<void>>(async () => {
      throw Error('refresh failed');
    });
    const f = fixture(undefined, connected);
    await f.session.open();
    await vi.advanceTimersByTimeAsync(10000);
    expect(connected).toHaveBeenCalledTimes(1);
    expect(f.session.snapshot().phase).toBe('error');
    expect(f.calls.filter((call) => call.action === 'qr-start')).toHaveLength(1);
  });
});
