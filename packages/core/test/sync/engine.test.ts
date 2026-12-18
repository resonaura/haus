/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  SyncEngine,
  formatSyncCursor,
  resolveSyncCursor,
  type SyncReplica,
  type SyncStream,
} from '../../src/sync/index.js';

/** Minimal origin with the Hub's rules: compacted journal, head-bounded pages, explicit resync. */
class Origin {
  epoch = 1;
  head = 0;
  readonly rows = new Map<string, { seq: number; kind: string; value?: unknown }>();
  requests: string[] = [];

  put(id: string, value: unknown) {
    this.rows.set(id, { seq: (this.head += 1), kind: id.split(':')[0] ?? 'x', value });
  }
  drop(id: string) {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { seq: (this.head += 1), kind: row.kind });
  }
  restart() {
    this.epoch += 1;
  }

  get = async (path: string): Promise<unknown> => {
    this.requests.push(path);
    const url = new URL(path, 'http://hub');
    const limit = Number(url.searchParams.get('limit'));
    const journal = {
      stream: 'config' as const,
      nodeId: 'hub-a',
      epoch: this.epoch,
      head: this.head,
      floor: 0,
    };
    const origin = {
      status: 'ok',
      protocol: 1,
      stream: 'config',
      nodeId: 'hub-a',
      epoch: this.epoch,
    };
    const sorted = [...this.rows].sort((a, b) => a[1].seq - b[1].seq);
    if (url.pathname.endsWith('/snapshot')) {
      const after = url.searchParams.get('after') ?? '';
      const live = [...this.rows].filter(([id, row]) => 'value' in row && id > after).sort();
      const page = live.slice(0, limit);
      return {
        ...origin,
        cursor: formatSyncCursor({ ...journal, seq: this.head }),
        records: page.map(([id, row]) => ({ id, kind: row.kind, seq: row.seq, value: row.value })),
        ...(live.length > limit ? { after: page.at(-1)?.[0] } : {}),
      };
    }
    const resolved = resolveSyncCursor(url.searchParams.get('cursor') ?? undefined, journal);
    if (!resolved.ok) return resolved.response;
    const rows = sorted.filter(([, row]) => row.seq > resolved.seq);
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    return {
      ...origin,
      head: this.head,
      hasMore,
      next: formatSyncCursor({
        ...journal,
        seq: hasMore ? (page.at(-1)?.[1].seq ?? 0) : this.head,
      }),
      changes: page.map(([id, row]) =>
        'value' in row
          ? { seq: row.seq, id, kind: row.kind, op: 'upsert', at: 0, value: row.value }
          : { seq: row.seq, id, kind: row.kind, op: 'delete', at: 0 },
      ),
    };
  };
}

const values = (replica: SyncReplica) =>
  Object.fromEntries(
    [...replica.records]
      .filter(([, record]) => !record.deleted)
      .map(([id, record]) => [id, record.value]),
  );

describe('SyncEngine (Phase 78 §26)', () => {
  it('bootstraps from a snapshot, then follows incremental pages', async () => {
    const origin = new Origin();
    origin.put('room:a', 1);
    origin.put('room:b', 2);
    origin.put('room:c', 3);
    const saved: SyncReplica[] = [];
    const engine = new SyncEngine({
      get: origin.get,
      pageSize: 2,
      store: {
        load: async () => undefined,
        save: async (_stream, replica) => void saved.push(replica),
      },
    });
    expect(await engine.pull('config')).toBe(true);
    expect(values(engine.replica('config'))).toEqual({ 'room:a': 1, 'room:b': 2, 'room:c': 3 });
    expect(origin.requests.filter((path) => path.includes('snapshot'))).toHaveLength(2);

    origin.put('room:a', 10);
    origin.drop('room:b');
    origin.put('room:d', 4);
    origin.requests = [];
    expect(await engine.pull('config')).toBe(true);
    expect(values(engine.replica('config'))).toEqual({ 'room:a': 10, 'room:c': 3, 'room:d': 4 });
    expect(engine.replica('config').records.get('room:b')?.deleted).toBe(true);
    expect(origin.requests.every((path) => path.startsWith('/api/sync/changes?'))).toBe(true);
    expect(saved.at(-1)).toBe(engine.replica('config'));
    expect(await engine.pull('config')).toBe(false);
  });

  it('rebuilds from a snapshot after an epoch change and forgets records it never saw deleted', async () => {
    const origin = new Origin();
    origin.put('scene:x', 'x');
    origin.put('scene:y', 'y');
    const engine = new SyncEngine({ get: origin.get });
    await engine.pull('config');
    origin.rows.delete('scene:x'); // pruned while the client was away
    origin.restart();
    expect(await engine.pull('config')).toBe(true);
    expect(values(engine.replica('config'))).toEqual({ 'scene:y': 'y' });
    expect(engine.replica('config').records.has('scene:x')).toBe(false);
  });

  it('coalesces concurrent pulls and repeats once for a change announced mid-pull', async () => {
    const origin = new Origin();
    origin.put('room:a', 1);
    const engine = new SyncEngine({ get: origin.get });
    await engine.pull('config');
    origin.put('room:b', 2);
    const first = engine.pull('config');
    origin.put('room:c', 3);
    const second = engine.pull('config');
    expect(second).toBe(first);
    await first;
    expect(values(engine.replica('config'))).toEqual({ 'room:a': 1, 'room:b': 2, 'room:c': 3 });
  });

  it('sends the kinds filter and restores persisted replicas', async () => {
    const origin = new Origin();
    origin.put('room:a', 1);
    let stored: SyncReplica | undefined;
    const store = {
      load: async (_stream: SyncStream) => stored,
      save: async (_stream: SyncStream, replica: SyncReplica) => void (stored = replica),
    };
    await new SyncEngine({ get: origin.get, store, kinds: { config: ['room'] } }).pull('config');
    expect(origin.requests[0]).toContain('kinds=room');
    origin.requests = [];
    const restored = new SyncEngine({ get: origin.get, store });
    await restored.restore(['config']);
    expect(await restored.pull('config')).toBe(false);
    expect(origin.requests.every((path) => path.includes('/changes'))).toBe(true);
  });
});

it('keeps the last complete cut through a broken or cyclic recovery snapshot', async () => {
  const origin = new Origin();
  origin.put('room:a', { name: 'First' });
  let broken = false;
  const engine = new SyncEngine({
    pageSize: 1,
    get: async (path) => {
      const page = await origin.get(path);
      if (broken && path.includes('/snapshot') && page && typeof page === 'object')
        return { ...page, after: 'repeated' };
      return page;
    },
  });
  await engine.pull('config');
  const saved = engine.replica('config');
  origin.restart();
  origin.drop('room:a');
  origin.put('room:b', { name: 'Second' });
  broken = true;
  await expect(engine.pull('config')).rejects.toThrow('sync_protocol_error');
  expect(engine.replica('config')).toBe(saved);
  broken = false;
  await engine.pull('config');
  expect([...engine.replica('config').records.keys()]).toEqual(['room:b']);
});
