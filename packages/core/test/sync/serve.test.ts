/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { UnifiedDeviceStateCache } from '../../src/scheduler/state-cache.js';
import {
  formatSyncCursor,
  parseSyncChangesResponse,
  parseSyncSnapshotPage,
  replicaFromSnapshot,
  resolveSyncCursor,
  type SyncJournalHead,
} from '../../src/sync/index.js';

const journal: SyncJournalHead = {
  stream: 'config',
  nodeId: 'hub-a1',
  epoch: 7,
  head: 40,
  floor: 12,
};
const at = (seq: number, over: Partial<SyncJournalHead> = {}) =>
  formatSyncCursor({ ...journal, ...over, seq });

describe('origin cursor resolution (Phase 78 §25.1)', () => {
  it('serves a cursor of this stream, node and epoch inside the replayable window', () => {
    expect(resolveSyncCursor(at(12), journal)).toEqual({ ok: true, seq: 12 });
    expect(resolveSyncCursor(at(40), journal)).toEqual({ ok: true, seq: 40 });
  });

  it.each([
    [undefined, 'cursor_missing'],
    ['', 'cursor_missing'],
    ['s1.config.hub-a1.7', 'cursor_invalid'],
    [formatSyncCursor({ ...journal, stream: 'state', seq: 3 }), 'cursor_invalid'],
    [at(3, { nodeId: 'hub-b2' }), 'node_changed'],
    [at(3, { epoch: 6 }), 'epoch_changed'],
    [at(41), 'cursor_ahead'],
    [at(11), 'cursor_too_old'],
  ])('answers %s with resync_required (%s) and the current head', (text, reason) => {
    const result = resolveSyncCursor(text, journal);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response).toMatchObject({ status: 'resync_required', reason, head: 40 });
    expect(result.response.cursor).toBe(at(40));
    expect(parseSyncChangesResponse(result.response)).toEqual(result.response);
  });

  it('lets next move past compacted or filtered records but never below the last change', () => {
    const base = { status: 'ok', protocol: 1, stream: 'config', nodeId: 'hub-a1', epoch: 7 };
    const change = { seq: 20, id: 'room:a', kind: 'room', op: 'upsert', at: 1, value: {} };
    const page = (next: number) => ({
      ...base,
      changes: [change],
      next: at(next),
      head: 40,
      hasMore: false,
    });
    expect(parseSyncChangesResponse(page(40))?.status).toBe('ok');
    expect(parseSyncChangesResponse(page(19))).toBeUndefined();
  });
});

describe('snapshot pages', () => {
  const page = (records: unknown[], after?: string) => ({
    status: 'ok',
    protocol: 1,
    stream: 'config',
    nodeId: 'hub-a1',
    epoch: 7,
    cursor: at(40),
    records,
    ...(after ? { after } : {}),
  });

  it('builds a replica only from a complete snapshot and drops records it does not list', () => {
    const first = parseSyncSnapshotPage(
      page([{ id: 'room:a', kind: 'room', seq: 3, value: { n: 1 } }], 'room:a'),
    );
    const last = parseSyncSnapshotPage(
      page([{ id: 'scene:b', kind: 'scene', seq: 9, value: null }]),
    );
    expect(first && last).toBeTruthy();
    if (!first || !last) return;
    expect(replicaFromSnapshot([first])).toBeUndefined();
    const replica = replicaFromSnapshot([first, last]);
    expect(replica?.cursor).toBe(at(40));
    expect([...(replica?.records.keys() ?? [])]).toEqual(['room:a', 'scene:b']);
    expect(replicaFromSnapshot([first, { ...last, epoch: 8 }])).toBeUndefined();
  });

  it('rejects malformed pages', () => {
    expect(
      parseSyncSnapshotPage(page([{ id: 'room:a', kind: 'Room', seq: 1, value: 1 }])),
    ).toBeUndefined();
    expect(parseSyncSnapshotPage(page([{ id: 'room:a', kind: 'room', seq: 1 }]))).toBeUndefined();
    expect(parseSyncSnapshotPage({ ...page([]), cursor: at(40, { epoch: 1 }) })).toBeUndefined();
  });
});

describe('compacted live-state stream', () => {
  it('lists each endpoint once at its latest home revision, oldest first', () => {
    const cache = new UnifiedDeviceStateCache({ now: () => 1_000 });
    cache.applyReported('lamp', { on_off: true });
    cache.applyReported('plug', { on_off: false });
    cache.applyReported('lamp', { brightness: 40 });
    cache.setAvailability('plug', 'offline');
    expect(cache.getHomeRevision()).toBe(4);
    expect(cache.changedSince(0, 10)).toEqual([
      {
        endpointId: 'lamp',
        homeRevision: 3,
        availability: expect.any(String),
        updatedAtMs: 1_000,
        state: { on_off: true, brightness: 40 },
      },
      {
        endpointId: 'plug',
        homeRevision: 4,
        availability: 'offline',
        updatedAtMs: 1_000,
        state: { on_off: false },
      },
    ]);
    expect(cache.changedSince(3, 10).map((entry) => entry.endpointId)).toEqual(['plug']);
    expect(cache.changedSince(0, 1).map((entry) => entry.endpointId)).toEqual(['lamp']);
    expect(cache.changedSince(4, 10)).toEqual([]);
  });
});
