/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, expect, it, vi } from 'vitest';
import { formatSyncCursor, resolveSyncCursor } from '@haus/core/sync';
import type { LiveSocketLike } from '@haus/client/session';
import { openMobileHub, type MobileHubFetch, type MobileHubSessionPort } from '../src/home/hub';
import type { MobileHome } from '../src/home/contract';

/*
 * Phase 78 §26.1: against a sync-capable Hub, Mobile follows deltas announced on the live socket
 * and polls only while that socket is down.
 */

const lamp = {
  id: 'bed-lamp',
  name: 'Bedside Lamp',
  roomId: 'bedroom',
  availability: 'online',
  endpoints: [
    {
      id: 'bed_lamp_ep',
      name: 'Bedside Lamp',
      capabilities: [{ id: 'on_off', kind: 'binary', operations: ['get', 'set'] }],
    },
  ],
};

class FakeHub {
  state = { on_off: false };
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
    if (path === '/api/sync/heads')
      return json({
        protocol: 1,
        streams: [
          { stream: 'config', nodeId: 'hub-1', epoch: 9, head: 2, floor: 0 },
          { stream: 'state', nodeId: 'hub-1', epoch: 9, head: this.stateSeq, floor: 0 },
        ],
      });
    if (path === '/api/devices') return json({ devices: [lamp] });
    if (path === '/api/rooms') return json({ rooms: [{ id: 'bedroom', name: 'Bedroom' }] });
    if (path === '/api/preferences') return json({ revision: 'r1', value: {} });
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
  getSession: () => ({
    sessionId: 's1',
    hubUrl: 'http://hub.test:8790',
    hubId: 'hub-1',
    homeId: 'home-1',
    clientId: 'phone',
    clientName: 'Phone',
    clientRole: 'admin',
    issuedAt: 0,
    expiresAt: 0,
    state: 'active',
  }),
  reconnect: async () => true,
  logout: async () => {},
};

let home: MobileHome | undefined;
afterEach(() => {
  home?.close();
  home = undefined;
});

const lampState = () =>
  home?.home.getSnapshot().snapshot?.states.find(({ entity_id }) => entity_id.includes('bed_lamp'))
    ?.state;

async function open(hub: FakeHub) {
  home = openMobileHub(manager, 'Home', {
    fetchFn: hub.fetch,
    pollIntervalMs: 20,
    openLiveSocket: hub.open,
  });
  await home.open();
  home.setActive(true);
  hub.announce('heartbeat');
  await vi.waitFor(() => expect(lampState()).toBe('off'));
}

it('follows live-announced deltas instead of polling while the socket is healthy', async () => {
  const hub = new FakeHub();
  await open(hub);
  expect(hub.headers).toMatchObject({ Authorization: 'Bearer mob-token' });

  // Let what the opening started settle, then nothing more is asked for.
  await new Promise((resolve) => setTimeout(resolve, 60));
  const quiet = hub.requests.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(hub.requests.length).toBe(quiet);

  hub.state = { on_off: true };
  hub.stateSeq += 1;
  hub.announce('devices');
  await vi.waitFor(() => expect(lampState()).toBe('on'));
  expect(hub.requests.slice(quiet).some((path) => path.startsWith('/api/sync/changes'))).toBe(true);
});

it('polls while the socket is down and stops in the background', async () => {
  const hub = new FakeHub();
  await open(hub);
  hub.socket?.onclose?.();
  hub.state = { on_off: true };
  hub.stateSeq += 1;
  await vi.waitFor(() => expect(lampState()).toBe('on'));

  home?.setActive(false);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const paused = hub.requests.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(hub.requests.length).toBe(paused);
});
