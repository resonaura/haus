/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  SYNC_CURSOR_MAX_LENGTH,
  SYNC_PROTOCOL_VERSION,
  SYNC_STREAMS,
  type SyncCursor,
  type SyncOrigin,
  type SyncStream,
} from './contract.js';

/** Node ids travel inside cursors and event ids, so they are restricted to a URL-safe alphabet. */
const nodePattern = /^[A-Za-z0-9_-]{1,64}$/;
const streams = new Set<string>(SYNC_STREAMS);

export function isSyncStream(value: unknown): value is SyncStream {
  return typeof value === 'string' && streams.has(value);
}

export function isSyncNodeId(value: unknown): value is string {
  return typeof value === 'string' && nodePattern.test(value);
}

function counter(text: string | undefined): number | undefined {
  if (text === undefined || !/^(?:0|[1-9][0-9]{0,15})$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

function checkOrigin(origin: SyncOrigin, seq: number): void {
  if (!isSyncNodeId(origin.nodeId)) throw new Error('invalid sync node id');
  if (!Number.isSafeInteger(origin.epoch) || origin.epoch < 0)
    throw new Error('invalid sync epoch');
  if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('invalid sync sequence');
}

/** Cursor text: `s1.<stream>.<nodeId>.<epoch>.<seq>`. Opaque to clients, stable on the wire. */
export function formatSyncCursor(cursor: Omit<SyncCursor, 'v'>): string {
  checkOrigin(cursor, cursor.seq);
  if (!isSyncStream(cursor.stream)) throw new Error('invalid sync stream');
  return `s${SYNC_PROTOCOL_VERSION}.${cursor.stream}.${cursor.nodeId}.${cursor.epoch}.${cursor.seq}`;
}

export function parseSyncCursor(text: unknown): SyncCursor | undefined {
  if (typeof text !== 'string' || text.length === 0 || text.length > SYNC_CURSOR_MAX_LENGTH)
    return undefined;
  const parts = text.split('.');
  if (parts.length !== 5 || parts[0] !== `s${SYNC_PROTOCOL_VERSION}`) return undefined;
  const [, stream, nodeId, epochText, seqText] = parts;
  const epoch = counter(epochText);
  const seq = counter(seqText);
  if (!isSyncStream(stream) || !isSyncNodeId(nodeId) || epoch === undefined || seq === undefined)
    return undefined;
  return { v: SYNC_PROTOCOL_VERSION, stream, nodeId, epoch, seq };
}

/**
 * Stable identity of one history event (§53.3): origin node, journal epoch and sequence. Two
 * events with the same timestamp still get distinct ids, and a redelivered event keeps its id,
 * so ingestion is idempotent and a duplicate is never mistaken for a second physical action.
 */
export interface HistoryEventId extends SyncOrigin {
  readonly seq: number;
}

export function formatHistoryEventId(id: HistoryEventId): string {
  checkOrigin(id, id.seq);
  return `h1.${id.nodeId}.${id.epoch}.${id.seq}`;
}

export function parseHistoryEventId(text: unknown): HistoryEventId | undefined {
  if (typeof text !== 'string' || text.length > 128) return undefined;
  const parts = text.split('.');
  if (parts.length !== 4 || parts[0] !== 'h1') return undefined;
  const [, nodeId, epochText, seqText] = parts;
  const epoch = counter(epochText);
  const seq = counter(seqText);
  if (!isSyncNodeId(nodeId) || epoch === undefined || seq === undefined) return undefined;
  return { nodeId, epoch, seq };
}
