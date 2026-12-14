/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  applySyncPage,
  emptySyncReplica,
  formatHistoryEventId,
  formatSyncCursor,
  parseHistoryEventId,
  parseSyncChangesQuery,
  parseSyncChangesResponse,
  parseSyncCursor,
  type SyncChangesPage,
} from '../../src/sync/index.js';

const origin = { nodeId: 'hub-a1', epoch: 3 };
const cursor = (seq: number, epoch = 3) =>
  formatSyncCursor({ stream: 'config', nodeId: 'hub-a1', epoch, seq });

function page(changes: SyncChangesPage['changes'], next: number, extra = {}): unknown {
  return {
    status: 'ok',
    protocol: 1,
    stream: 'config',
    ...origin,
    changes,
    next: cursor(next),
    head: 10,
    hasMore: false,
    ...extra,
  };
}

describe('sync cursor and event identity', () => {
  it('round-trips and rejects hostile text', () => {
    expect(parseSyncCursor(cursor(7))).toEqual({ v: 1, stream: 'config', ...origin, seq: 7 });
    for (const bad of [
      '',
      's1.config.hub.3',
      's2.config.hub.3.7',
      's1.config.a.b.3.7',
      's1.x.h.3.7',
    ])
      expect(parseSyncCursor(bad)).toBeUndefined();
    expect(parseSyncCursor('s1.config.hub.01.7')).toBeUndefined();
    expect(parseSyncCursor(`s1.config.hub.3.${'9'.repeat(20)}`)).toBeUndefined();
    expect(() => formatSyncCursor({ stream: 'config', nodeId: 'a.b', epoch: 1, seq: 1 })).toThrow();
  });

  it('gives same-timestamp history events distinct, stable ids', () => {
    const a = formatHistoryEventId({ ...origin, seq: 41 });
    const b = formatHistoryEventId({ ...origin, seq: 42 });
    expect(a).not.toBe(b);
    expect(parseHistoryEventId(a)).toEqual({ ...origin, seq: 41 });
    expect(parseHistoryEventId('h1.hub.3')).toBeUndefined();
  });
});

describe('sync response validation', () => {
  it('accepts a contiguous page and rejects reordering or foreign cursors', () => {
    const changes = [
      { seq: 5, id: 'room:r1', kind: 'room', op: 'upsert' as const, at: 1, value: { name: 'A' } },
      { seq: 6, id: 'scene:s1', kind: 'scene', op: 'delete' as const, at: 2 },
    ];
    expect(parseSyncChangesResponse(page(changes, 6))?.status).toBe('ok');
    expect(parseSyncChangesResponse(page([...changes].reverse(), 6))).toBeUndefined();
    expect(parseSyncChangesResponse(page(changes, 5))).toBeUndefined();
    expect(
      parseSyncChangesResponse({ ...(page(changes, 6) as object), next: cursor(6, 4) }),
    ).toBeUndefined();
    expect(
      parseSyncChangesResponse(page(changes, 6, { gap: { fromSeq: 1, toSeq: 2 } })),
    ).toBeUndefined();
  });

  it('accepts resync_required only for the same journal', () => {
    const body = { status: 'resync_required', protocol: 1, stream: 'config', ...origin, head: 9 };
    expect(
      parseSyncChangesResponse({ ...body, reason: 'epoch_changed', cursor: cursor(9) }),
    ).toMatchObject({
      reason: 'epoch_changed',
    });
    expect(
      parseSyncChangesResponse({ ...body, reason: 'whatever', cursor: cursor(9) }),
    ).toBeUndefined();
    expect(
      parseSyncChangesResponse({ ...body, reason: 'epoch_changed', cursor: cursor(9, 2) }),
    ).toBeUndefined();
  });

  it('bounds query parameters', () => {
    expect(
      parseSyncChangesQuery({ stream: 'history', limit: '9999', kinds: 'state_change' }),
    ).toEqual({
      ok: true,
      query: { stream: 'history', limit: 500, kinds: ['state_change'] },
    });
    expect(parseSyncChangesQuery({ stream: 'cluster' })).toEqual({ ok: false, error: 'stream' });
    expect(parseSyncChangesQuery({ stream: 'config', limit: '0' })).toEqual({
      ok: false,
      error: 'limit',
    });
    expect(parseSyncChangesQuery({ stream: 'config', kinds: 'Bad Kind' })).toEqual({
      ok: false,
      error: 'kinds',
    });
  });
});

describe('sync replica', () => {
  const upsert = (seq: number, id: string) =>
    ({ seq, id, kind: 'room', op: 'upsert', at: seq, value: { seq } }) as const;

  it('applies pages idempotently and keeps tombstones', () => {
    const first = parseSyncChangesResponse(page([upsert(1, 'room:a'), upsert(2, 'room:b')], 2));
    const second = parseSyncChangesResponse(
      page([{ seq: 3, id: 'room:a', kind: 'room', op: 'delete', at: 3 }], 3),
    );
    if (first?.status !== 'ok' || second?.status !== 'ok') throw new Error('fixture');
    const one = applySyncPage(emptySyncReplica(), first);
    if (!one.ok) throw new Error('first page refused');
    const again = applySyncPage(one.replica, first);
    expect(again.ok && again.applied).toBe(0);
    const two = applySyncPage(one.replica, second);
    expect(two.ok && two.replica.records.get('room:a')).toMatchObject({ deleted: true, seq: 3 });
  });

  it('refuses pages that skip sequences or come from another epoch', () => {
    const start = parseSyncChangesResponse(page([upsert(1, 'room:a')], 1));
    const skip = parseSyncChangesResponse(page([upsert(4, 'room:c')], 4));
    if (start?.status !== 'ok' || skip?.status !== 'ok') throw new Error('fixture');
    const one = applySyncPage(emptySyncReplica(), start);
    if (!one.ok) throw new Error('refused');
    expect(applySyncPage(one.replica, skip)).toEqual({ ok: false, reason: 'not_contiguous' });
    expect(applySyncPage(one.replica, { ...skip, epoch: 4 })).toEqual({
      ok: false,
      reason: 'origin_mismatch',
    });
  });
});
