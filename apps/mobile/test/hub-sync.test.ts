/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, expect, it, vi } from 'vitest';
import { formatSyncCursor, resolveSyncCursor } from '@haus/core/sync';
import {
  openMobileHubHome,
  type MobileHubFetch,
  type MobileHubSessionPort,
} from '../src/home/hub-home';
import type { LiveSocketLike } from '../src/home/hub-live';
import { createMobileDashboardProjection } from '../src/home/mobile-dashboard';

/*
 * Phase 78 §26.1: against a sync-capable Hub, Mobile follows deltas announced on the live socket
 * and polls only while that socket is down.
 */

const lamp = {
  id: 'bed-lamp',
  name: 'Bedside Lamp',
  roomId: 'bedroom',
  availability: 'online',
  endpoints: [{ id: 'bed_lamp_ep', name: 'Bedside Lamp', capabilities: [{ id: 'on_off' }] }],
};

class FakeHub {
  state = { on: false };
  stateSeq = 1;
  requests: string[] = [];
  socket?: LiveSocketLike;
  headers?: Readonly<Record<string, string>>;

  fetch: MobileHubFetch = async (url) => {
    const path = url.slice(url.indexOf('/api/'));
    this.requests.push(path);
    const json = (payload: unknown, status = 200) => ({
      ok: status < 300,
      status,
      json: async () => payload,
    });
    const query = new URL(path, 'http://hub').searchParams;
    const stream = query.get('stream') === 'state' ? 'state' : 'config';
    const head = stream === 'state' ? this.stateSeq : 2;
    const journal = { stream, nodeId: 'hub-1', epoch: 9, head, floor: 0 } as const;
    const origin = { status: 'ok', protocol: 1, stream, nodeId: 'hub-1', epoch: 9 };
    const cursor = formatSyncCursor({ ...journal, seq: head });
    if (path.startsWith('/api/sync/snapshot'))
      return json({
        ...origin,
        cursor,
        records:
          stream === 'state'
            ? [{ id: 'bed_lamp_ep', kind: 'endpoint', seq: head, value: { state: this.state } }]
            : [
                { id: 'device:bed-lamp', kind: 'device', seq: 1, value: lamp },
                {
                  id: 'room:bedroom',
                  kind: 'room',
                  seq: 2,
                  value: { id: 'bedroom', name: 'Bedroom' },
                },
              ],
      });
    if (path.startsWith('/api/sync/changes')) {
      const resolved = resolveSyncCursor(query.get('cursor') ?? undefined, journal);
      if (!resolved.ok) return json(resolved.response);
      const changed = stream === 'state' && resolved.seq < head;
      return json({
        ...origin,
        head,
        hasMore: false,
        next: cursor,
        changes: changed
          ? [
              {
                seq: head,
                id: 'bed_lamp_ep',
                kind: 'endpoint',
                op: 'upsert',
                at: 0,
                value: { state: this.state },
              },
            ]
          : [],
      });
    }
    if (path === '/api/auth/identity') return json({ hub: { name: 'Hub', homeName: 'Home' } });
    return json({}, 404);
  };

  open = (_url: string, headers: Readonly<Record<string, string>>): LiveSocketLike => {
    this.headers = headers;
    const socket: LiveSocketLike = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      close: () => undefined,
    };
    this.socket = socket;
    return socket;
  };

  announce(topic: string) {
    this.socket?.onmessage?.({ data: JSON.stringify({ protocol: 1, topic, sequence: 1 }) });
  }
}

const manager: MobileHubSessionPort = {
  bearer: () => ({ url: 'http://hub.test:8790', token: 'mob-token' }),
  getSession: () => null,
  reconnect: async () => true,
  logout: async () => {},
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

it('follows live-announced deltas instead of polling while the socket is healthy', async () => {
  const hub = new FakeHub();
  const runtime = await openMobileHubHome(manager, 'Home', {
    fetchFn: hub.fetch,
    pollIntervalMs: 20,
    openLiveSocket: hub.open,
  });
  dispose = () => runtime.dispose();
  const project = createMobileDashboardProjection();
  const row = () =>
    project(runtime.store.getState().snapshot).find((section) => section.key === 'bedroom')
      ?.data[0];
  expect(row()).toMatchObject({ name: 'Bedside Lamp', state: 'Off' });
  expect(hub.requests.some((path) => path === '/api/devices' || path === '/api/states')).toBe(
    false,
  );
  expect(hub.headers).toMatchObject({ Authorization: 'Bearer mob-token', 'X-Haus-Client': '1' });

  hub.announce('heartbeat');
  await new Promise((resolve) => setTimeout(resolve, 10));
  hub.requests = [];
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(hub.requests).toEqual([]);

  hub.state = { on: true };
  hub.stateSeq += 1;
  hub.announce('devices');
  await vi.waitFor(() => expect(row()).toMatchObject({ state: 'On' }));
  expect(hub.requests.every((path) => path.startsWith('/api/sync/changes?stream=state'))).toBe(
    true,
  );

  hub.socket?.onclose?.();
  hub.requests = [];
  await vi.waitFor(() => expect(hub.requests.length).toBeGreaterThan(0));
  expect(hub.requests.some((path) => path.startsWith('/api/sync/changes'))).toBe(true);
});
