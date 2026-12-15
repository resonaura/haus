/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '../record.js';
import {
  SYNC_PAGE_DEFAULT,
  SYNC_PAGE_MAX,
  SYNC_PROTOCOL_VERSION,
  SYNC_RESYNC_REASONS,
  type SyncChange,
  type SyncChangesQuery,
  type SyncChangesResponse,
  type SyncGap,
  type SyncRecord,
  type SyncResyncReason,
  type SyncSnapshotPage,
} from './contract.js';
import { isSyncNodeId, isSyncStream, parseSyncCursor } from './cursor.js';

const MAX_KINDS = 16;
const kindPattern = /^[a-z][a-z0-9_]{0,47}$/;
const reasons = new Set<string>(SYNC_RESYNC_REASONS);

const counter = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function parseChange(value: unknown, previous: number): SyncChange | undefined {
  if (!isRecord(value)) return undefined;
  const { seq, id, kind, op, at } = value;
  if (!counter(seq) || seq <= previous) return undefined;
  if (typeof id !== 'string' || id.length === 0 || id.length > 256) return undefined;
  if (typeof kind !== 'string' || !kindPattern.test(kind)) return undefined;
  if (op !== 'upsert' && op !== 'delete') return undefined;
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  if (op === 'upsert' && !Object.hasOwn(value, 'value')) return undefined;
  return op === 'upsert'
    ? { seq, id, kind, op, at, value: value.value }
    : { seq, id, kind, op, at };
}

function parseGap(value: unknown): SyncGap | undefined {
  if (!isRecord(value) || !counter(value.fromSeq) || !counter(value.toSeq)) return undefined;
  return value.fromSeq <= value.toSeq ? { fromSeq: value.fromSeq, toSeq: value.toSeq } : undefined;
}

/**
 * Client-side validation of a `GET /api/sync/changes` response. Returns undefined for anything
 * malformed, including sequences that go backwards or a `next` cursor from another journal.
 */
export function parseSyncChangesResponse(value: unknown): SyncChangesResponse | undefined {
  if (!isRecord(value) || value.protocol !== SYNC_PROTOCOL_VERSION) return undefined;
  const { stream, nodeId, epoch, head } = value;
  if (!isSyncStream(stream) || !isSyncNodeId(nodeId) || !counter(epoch) || !counter(head))
    return undefined;
  const origin = { nodeId, epoch };
  if (value.status === 'resync_required') {
    const cursor = parseSyncCursor(value.cursor);
    if (typeof value.reason !== 'string' || !reasons.has(value.reason) || !cursor) return undefined;
    if (cursor.stream !== stream || cursor.nodeId !== nodeId || cursor.epoch !== epoch)
      return undefined;
    return {
      status: 'resync_required',
      protocol: SYNC_PROTOCOL_VERSION,
      stream,
      ...origin,
      reason: value.reason as SyncResyncReason,
      head,
      cursor: value.cursor as string,
    };
  }
  if (
    value.status !== 'ok' ||
    !Array.isArray(value.changes) ||
    value.changes.length > SYNC_PAGE_MAX
  )
    return undefined;
  const next = parseSyncCursor(value.next);
  if (!next || next.stream !== stream || next.nodeId !== nodeId || next.epoch !== epoch)
    return undefined;
  const changes: SyncChange[] = [];
  let previous = -1;
  for (const item of value.changes) {
    const change = parseChange(item, previous);
    if (!change) return undefined;
    changes.push(change);
    previous = change.seq;
  }
  if (changes.length > 0 && next.seq < previous) return undefined;
  if (next.seq > head || typeof value.hasMore !== 'boolean') return undefined;
  const gap = value.gap === undefined ? undefined : parseGap(value.gap);
  if (value.gap !== undefined && (!gap || stream !== 'history')) return undefined;
  return {
    status: 'ok',
    protocol: SYNC_PROTOCOL_VERSION,
    stream,
    ...origin,
    changes,
    next: value.next as string,
    head,
    hasMore: value.hasMore,
    ...(gap ? { gap } : {}),
  };
}

/** Client-side validation of a `GET /api/sync/snapshot` page. */
export function parseSyncSnapshotPage(value: unknown): SyncSnapshotPage | undefined {
  if (!isRecord(value) || value.protocol !== SYNC_PROTOCOL_VERSION || value.status !== 'ok')
    return undefined;
  const { stream, nodeId, epoch, records, after } = value;
  if (!isSyncStream(stream) || !isSyncNodeId(nodeId) || !counter(epoch)) return undefined;
  const cursor = parseSyncCursor(value.cursor);
  if (!cursor || cursor.stream !== stream || cursor.nodeId !== nodeId || cursor.epoch !== epoch)
    return undefined;
  if (!Array.isArray(records) || records.length > SYNC_PAGE_MAX) return undefined;
  if (after !== undefined && (typeof after !== 'string' || after.length > 256)) return undefined;
  const parsed: SyncRecord[] = [];
  for (const item of records) {
    if (!isRecord(item) || !counter(item.seq) || !Object.hasOwn(item, 'value')) return undefined;
    const { id, kind } = item;
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) return undefined;
    if (typeof kind !== 'string' || !kindPattern.test(kind)) return undefined;
    parsed.push({ id, kind, seq: item.seq, value: item.value });
  }
  return {
    status: 'ok',
    protocol: SYNC_PROTOCOL_VERSION,
    stream,
    nodeId,
    epoch,
    cursor: value.cursor as string,
    records: parsed,
    ...(after !== undefined ? { after } : {}),
  };
}

export type SyncQueryResult =
  | { readonly ok: true; readonly query: SyncChangesQuery }
  | { readonly ok: false; readonly error: string };

/** Hub-side validation of query parameters; unknown or oversized input is rejected. */
export function parseSyncChangesQuery(query: Readonly<Record<string, unknown>>): SyncQueryResult {
  if (!isSyncStream(query.stream)) return { ok: false, error: 'stream' };
  let limit = SYNC_PAGE_DEFAULT;
  if (query.limit !== undefined) {
    const text = typeof query.limit === 'string' ? query.limit : '';
    if (!/^[1-9][0-9]{0,3}$/.test(text)) return { ok: false, error: 'limit' };
    limit = Math.min(Number(text), SYNC_PAGE_MAX);
  }
  let cursor: string | undefined;
  if (query.cursor !== undefined) {
    if (typeof query.cursor !== 'string' || query.cursor.length === 0)
      return { ok: false, error: 'cursor' };
    cursor = query.cursor;
  }
  let kinds: string[] | undefined;
  if (query.kinds !== undefined) {
    if (typeof query.kinds !== 'string') return { ok: false, error: 'kinds' };
    kinds = [...new Set(query.kinds.split(','))];
    if (kinds.length > MAX_KINDS || kinds.some((kind) => !kindPattern.test(kind)))
      return { ok: false, error: 'kinds' };
  }
  return {
    ok: true,
    query: {
      stream: query.stream,
      limit,
      ...(cursor ? { cursor } : {}),
      ...(kinds ? { kinds } : {}),
    },
  };
}

export interface SyncSnapshotQuery {
  readonly stream: SyncChangesQuery['stream'];
  readonly limit: number;
  readonly after?: string;
  readonly kinds?: readonly string[];
}

/** Hub-side validation of `GET /api/sync/snapshot` parameters. */
export function parseSyncSnapshotQuery(
  query: Readonly<Record<string, unknown>>,
):
  | { readonly ok: true; readonly query: SyncSnapshotQuery }
  | { readonly ok: false; readonly error: string } {
  const base = parseSyncChangesQuery({ ...query, cursor: undefined });
  if (!base.ok) return base;
  const { after } = query;
  if (
    after !== undefined &&
    (typeof after !== 'string' || after.length === 0 || after.length > 256)
  )
    return { ok: false, error: 'after' };
  return {
    ok: true,
    query: {
      stream: base.query.stream,
      limit: base.query.limit ?? SYNC_PAGE_DEFAULT,
      ...(after !== undefined ? { after } : {}),
      ...(base.query.kinds ? { kinds: base.query.kinds } : {}),
    },
  };
}
