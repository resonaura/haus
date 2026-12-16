/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  CloudSyncReferenceService,
  KvSyncReplicaStore,
  SyncEngine,
  SYNC_PROTOCOL_VERSION,
  formatSyncCursor,
} from '../../src/sync/index.js';

describe('Persistent client sync replica & Cloud reference relay (Stage I)', () => {
  it('persists cursors and records across restarts and recovers cleanly from corrupt cache', async () => {
    const backing = new Map<string, string>();
    const kv = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
      removeItem: (k: string) => {
        backing.delete(k);
      },
    };

    const cursor1 = formatSyncCursor({
      stream: 'config',
      nodeId: 'nano-1',
      epoch: 1,
      seq: 2,
    });
    const get = async (path: string): Promise<unknown> => {
      if (path.startsWith('/api/sync/snapshot')) {
        return {
          status: 'ok',
          protocol: SYNC_PROTOCOL_VERSION,
          stream: 'config',
          nodeId: 'nano-1',
          epoch: 1,
          cursor: cursor1,
          records: [
            { id: 'room:living', kind: 'room', seq: 2, value: { id: 'living', name: 'Living' } },
          ],
        };
      }
      return {
        status: 'ok',
        protocol: SYNC_PROTOCOL_VERSION,
        stream: 'config',
        nodeId: 'nano-1',
        epoch: 1,
        changes: [],
        next: cursor1,
        head: 2,
        hasMore: false,
      };
    };

    const store1 = new KvSyncReplicaStore(kv);
    const engine1 = new SyncEngine({ get, store: store1 });
    await engine1.pull('config');
    expect(engine1.replica('config').records.get('room:living')?.value).toEqual({
      id: 'living',
      name: 'Living',
    });

    // Cold restart restores persisted replica without needing another snapshot!
    const store2 = new KvSyncReplicaStore(kv);
    const engine2 = new SyncEngine({ get, store: store2 });
    await engine2.restore(['config']);
    expect(engine2.replica('config').cursor).toBe(cursor1);
    expect(engine2.replica('config').records.size).toBe(1);

    // Corrupt storage entry returns undefined so SyncEngine triggers clean snapshot recovery.
    backing.set('haus.sync.v1:config', '{corrupt json');
    expect(await store2.load('config')).toBeUndefined();
  });

  it('converges multi-origin Cloud reference relay without allowing stale epochs to overwrite', () => {
    const cloud = new CloudSyncReferenceService();
    const added = cloud.ingest({ nodeId: 'nano-1', epoch: 2 }, 'config', [
      {
        seq: 1,
        id: 'room:kitchen',
        kind: 'room',
        op: 'upsert',
        at: 1000,
        value: { name: 'Kitchen' },
      },
      { seq: 2, id: 'room:bath', kind: 'room', op: 'upsert', at: 1001, value: { name: 'Bath' } },
    ]);
    expect(added).toBe(2);
    // Duplicate delivery is idempotent.
    expect(
      cloud.ingest({ nodeId: 'nano-1', epoch: 2 }, 'config', [
        {
          seq: 1,
          id: 'room:kitchen',
          kind: 'room',
          op: 'upsert',
          at: 1000,
          value: { name: 'Kitchen' },
        },
      ]),
    ).toBe(0);
    // Older epoch from stale replica cannot overwrite newer authoritative epoch!
    expect(
      cloud.ingest({ nodeId: 'nano-1', epoch: 1 }, 'config', [
        { seq: 1, id: 'room:old', kind: 'room', op: 'upsert', at: 500, value: { name: 'Old' } },
      ]),
    ).toBe(0);
    const pulled = cloud.pull('nano-1', 'config', 1);
    expect(pulled.epoch).toBe(2);
    expect(pulled.changes.map((c) => c.id)).toEqual(['room:bath']);
  });
});
