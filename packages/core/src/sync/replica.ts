/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { SyncChangesPage, SyncGap, SyncSnapshotPage } from './contract.js';
import { parseSyncCursor } from './cursor.js';

/**
 * Replica bookkeeping shared by Mobile, Desktop, Web and cluster storage providers. Records are
 * keyed by stable id; deletes stay as tombstones so an older replica cannot resurrect them.
 */
export interface SyncReplicaRecord {
  readonly kind: string;
  readonly seq: number;
  readonly deleted: boolean;
  readonly value?: unknown;
}

export interface SyncReplica {
  readonly cursor: string | undefined;
  readonly records: ReadonlyMap<string, SyncReplicaRecord>;
  /** History intervals the origin evicted before this replica fetched them. */
  readonly gaps: readonly SyncGap[];
}

export type SyncApplyResult =
  | { readonly ok: true; readonly replica: SyncReplica; readonly applied: number }
  | { readonly ok: false; readonly reason: 'origin_mismatch' | 'not_contiguous' };

export const emptySyncReplica = (): SyncReplica => ({
  cursor: undefined,
  records: new Map(),
  gaps: [],
});

/**
 * Applies one validated page. A page from another node or epoch, or one that does not continue
 * from the replica's cursor, is refused: the caller must resync instead of merging journals.
 * Re-applying a page is a no-op (idempotent replay).
 */
export function applySyncPage(replica: SyncReplica, page: SyncChangesPage): SyncApplyResult {
  const next = parseSyncCursor(page.next);
  if (!next) return { ok: false, reason: 'not_contiguous' };
  const current = replica.cursor === undefined ? undefined : parseSyncCursor(replica.cursor);
  if (current) {
    if (current.nodeId !== page.nodeId || current.epoch !== page.epoch)
      return { ok: false, reason: 'origin_mismatch' };
    const first = page.changes[0]?.seq;
    const gapStart = page.gap?.fromSeq;
    if (first !== undefined && first > current.seq + 1 && gapStart !== current.seq + 1)
      return { ok: false, reason: 'not_contiguous' };
  }
  const floor = current?.seq ?? -1;
  const records = new Map(replica.records);
  let applied = 0;
  for (const change of page.changes) {
    if (change.seq <= floor) continue;
    const previous = records.get(change.id);
    if (previous && previous.seq >= change.seq) continue;
    records.set(
      change.id,
      change.op === 'delete'
        ? { kind: change.kind, seq: change.seq, deleted: true }
        : { kind: change.kind, seq: change.seq, deleted: false, value: change.value },
    );
    applied += 1;
  }
  const cursor = current && next.seq < current.seq ? replica.cursor : page.next;
  return {
    ok: true,
    applied,
    replica: { cursor, records, gaps: page.gap ? [...replica.gaps, page.gap] : replica.gaps },
  };
}

/**
 * Builds a replica from every page of one snapshot (same origin and cursor). Records the snapshot
 * does not contain are dropped, so deletes the replica never saw cannot come back.
 */
export function replicaFromSnapshot(pages: readonly SyncSnapshotPage[]): SyncReplica | undefined {
  const first = pages[0];
  if (!first) return undefined;
  const records = new Map<string, SyncReplicaRecord>();
  for (const page of pages) {
    if (page.nodeId !== first.nodeId || page.epoch !== first.epoch) return undefined;
    if (page.stream !== first.stream || page.cursor !== first.cursor) return undefined;
    for (const record of page.records)
      records.set(record.id, {
        kind: record.kind,
        seq: record.seq,
        deleted: false,
        value: record.value,
      });
  }
  if (pages.at(-1)?.after !== undefined) return undefined;
  return { cursor: first.cursor, records, gaps: [] };
}
