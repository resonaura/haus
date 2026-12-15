/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { formatSyncCursor, resolveSyncCursor } from '@haus/core/sync';
import {
  createInitialHubRefreshState,
  fetchHubRefreshPayloads,
} from '../../../src/hub/management/hub-live-state.js';
import { HubRequestError } from '../../../src/hub/transport.js';

/*
 * Phase 78 §27: Desktop and Web poll one small heads read, pull state deltas only when the state
 * journal moved, refresh the registry when the config journal moved, and fall back to REST on a
 * Hub without the sync protocol.
 */

class FakeHub {
  readonly requests: string[] = [];
  lamp = { on: false };
  stateHead = 1;
  configHead = 4;
  sync = true;

  readonly get = async (path: string): Promise<unknown> => {
    this.requests.push(path);
    if (path.startsWith('/api/sync/') && !this.sync)
      throw new HubRequestError('The Hub request failed (404).', 404);
    const query = new URL(path, 'http://hub').searchParams;
    const journal = {
      stream: 'state',
      nodeId: 'hub-1',
      epoch: 3,
      head: this.stateHead,
      floor: 0,
    } as const;
    const origin = { status: 'ok', protocol: 1, stream: 'state', nodeId: 'hub-1', epoch: 3 };
    const cursor = formatSyncCursor({ ...journal, seq: this.stateHead });
    const record = { id: 'lamp_ep', kind: 'endpoint', value: { state: this.lamp } };
    if (path === '/api/sync/heads')
      return {
        protocol: 1,
        streams: [
          { stream: 'config', nodeId: 'hub-1', epoch: 7, head: this.configHead },
          { stream: 'state', nodeId: 'hub-1', epoch: 3, head: this.stateHead },
        ],
      };
    if (path.startsWith('/api/sync/snapshot'))
      return { ...origin, cursor, records: [{ ...record, seq: this.stateHead }] };
    if (path.startsWith('/api/sync/changes')) {
      const resolved = resolveSyncCursor(query.get('cursor') ?? undefined, journal);
      if (!resolved.ok) return resolved.response;
      return {
        ...origin,
        head: this.stateHead,
        hasMore: false,
        next: cursor,
        changes:
          resolved.seq < this.stateHead
            ? [{ ...record, seq: this.stateHead, op: 'upsert', at: 0 }]
            : [],
      };
    }
    if (path === '/api/states') return { states: { lamp_ep: this.lamp } };
    if (path === '/api/devices') return { devices: [] };
    if (path === '/api/rooms') return { rooms: [] };
    return {};
  };
}

const rules = { fetchIfStale: async () => undefined };

describe('fetchHubRefreshPayloads with a sync follower', () => {
  it('reads heads only while nothing changed and refreshes the registry when config moves', async () => {
    const hub = new FakeHub();
    const state = createInitialHubRefreshState();
    const first = await fetchHubRefreshPayloads(hub.get, rules, false, state);
    expect(first[2]).toEqual({ states: { lamp_ep: { on: false } } });
    expect(first[0]).toEqual({ devices: [] });
    expect(hub.requests).not.toContain('/api/states');

    hub.requests.length = 0;
    const idle = await fetchHubRefreshPayloads(hub.get, rules, false, state);
    expect(hub.requests).toEqual(['/api/sync/heads']);
    expect(idle[0]).toBeUndefined();
    expect(idle[2]).toEqual({ states: { lamp_ep: { on: false } } });

    hub.lamp = { on: true };
    hub.stateHead += 1;
    hub.requests.length = 0;
    const moved = await fetchHubRefreshPayloads(hub.get, rules, false, state);
    expect(moved[2]).toEqual({ states: { lamp_ep: { on: true } } });
    expect(hub.requests).toHaveLength(2);
    expect(hub.requests[1]).toMatch(/^\/api\/sync\/changes\?stream=state/);

    hub.configHead += 1;
    hub.requests.length = 0;
    const config = await fetchHubRefreshPayloads(hub.get, rules, false, state);
    expect(config[0]).toEqual({ devices: [] });
    expect(hub.requests).toContain('/api/devices');
  });

  it('keeps the config change pending when the registry refresh fails', async () => {
    const hub = new FakeHub();
    const state = createInitialHubRefreshState();
    await fetchHubRefreshPayloads(hub.get, rules, false, state);
    hub.configHead += 1;
    const failing = async (path: string) => {
      if (path === '/api/devices') throw new Error('offline');
      return hub.get(path);
    };
    await expect(fetchHubRefreshPayloads(failing, rules, false, state)).rejects.toThrow('offline');
    hub.requests.length = 0;
    await fetchHubRefreshPayloads(hub.get, rules, false, state);
    expect(hub.requests).toContain('/api/devices');
  });

  it('falls back to /api/states on a Hub without the sync protocol', async () => {
    const hub = new FakeHub();
    hub.sync = false;
    const state = createInitialHubRefreshState();
    const first = await fetchHubRefreshPayloads(hub.get, rules, false, state);
    expect(first[2]).toEqual({ states: { lamp_ep: { on: false } } });
    hub.requests.length = 0;
    await fetchHubRefreshPayloads(hub.get, rules, false, state);
    expect(hub.requests).toEqual(['/api/states']);
    expect(state.sync?.active).toBe(false);
  });
});
