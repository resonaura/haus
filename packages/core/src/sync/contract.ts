/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Haus Sync Protocol wire contract (Phase 78 §25). One contract for every Hub (Nano, Mini, Full
 * Hub), every client (Mobile, Desktop, Web) and the optional Cloud reference service.
 *
 * Revisions are origin-specific: a journal belongs to one node and one journal epoch. A sequence
 * number only orders changes inside that (nodeId, epoch) pair; it is never compared across nodes.
 * When the Hub loses or resets its journal it starts a new epoch, and every cursor from the old
 * epoch gets `resync_required` instead of a silently incomplete page. Wall-clock time (`at`) is
 * informational and never used to order or deduplicate changes.
 */

/** Logical streams. Cluster coordination (leases, fencing) never rides on this eventual path. */
export const SYNC_STREAMS = ['config', 'state', 'history'] as const;
export type SyncStream = (typeof SYNC_STREAMS)[number];

export const SYNC_PROTOCOL_VERSION = 1;
export const SYNC_PAGE_DEFAULT = 200;
export const SYNC_PAGE_MAX = 500;
/** A cursor is opaque to clients; the bound keeps hostile query strings cheap to reject. */
export const SYNC_CURSOR_MAX_LENGTH = 512;

/** The journal a sequence number belongs to. */
export interface SyncOrigin {
  /** Stable Hub/node identity (never a hostname or address). */
  readonly nodeId: string;
  /** Journal epoch: bumps whenever the journal is recreated, restored or truncated unsafely. */
  readonly epoch: number;
}

/** Decoded cursor: the last sequence the holder has durably applied in one origin journal. */
export interface SyncCursor extends SyncOrigin {
  readonly v: typeof SYNC_PROTOCOL_VERSION;
  readonly stream: SyncStream;
  readonly seq: number;
}

/** Upsert carries the full current value of the record; delete is a tombstone. */
export type SyncOperation = 'upsert' | 'delete';

export interface SyncChange {
  /** Position in the origin journal; strictly increasing inside one (nodeId, epoch). */
  readonly seq: number;
  /**
   * Stable record identity inside the stream: `kind:entryId` for config, the endpoint id for
   * live state, and a {@link HistoryEventId} for history.
   */
  readonly id: string;
  /** Record kind, e.g. `room`, `scene`, `automation`, `endpoint`, `state_change`. */
  readonly kind: string;
  readonly op: SyncOperation;
  /** Milliseconds since the Unix epoch on the origin; informational only. */
  readonly at: number;
  /** Present for upserts; absent for deletes. Shape is defined by `kind`. */
  readonly value?: unknown;
}

/** Records skipped because the origin journal evicted them (history only). */
export interface SyncGap {
  readonly fromSeq: number;
  readonly toSeq: number;
}

export interface SyncChangesPage extends SyncOrigin {
  readonly status: 'ok';
  readonly protocol: typeof SYNC_PROTOCOL_VERSION;
  readonly stream: SyncStream;
  readonly changes: readonly SyncChange[];
  /**
   * Cursor to send next. Never below the last change in the page; it may move past records the
   * journal compacted away or the `kinds` filter skipped, and equals the request cursor when
   * nothing was scanned.
   */
  readonly next: string;
  /** Latest sequence in the origin journal when the page was built. */
  readonly head: number;
  /** More changes are ready now; fetch again with `next` before treating the replica as current. */
  readonly hasMore: boolean;
  /**
   * History only: the journal evicted part of the requested range. The page continues after the
   * gap and the client must mark the interval as missing instead of assuming it was empty.
   */
  readonly gap?: SyncGap;
}

export const SYNC_RESYNC_REASONS = [
  'cursor_missing',
  'cursor_invalid',
  'cursor_too_old',
  'epoch_changed',
  'node_changed',
  'cursor_ahead',
] as const;
export type SyncResyncReason = (typeof SYNC_RESYNC_REASONS)[number];

/**
 * The journal cannot prove the replica is complete. The client must fetch a fresh snapshot and
 * restart from `cursor`, which is the head of the current epoch at snapshot time.
 */
export interface SyncResyncRequired extends SyncOrigin {
  readonly status: 'resync_required';
  readonly protocol: typeof SYNC_PROTOCOL_VERSION;
  readonly stream: SyncStream;
  readonly reason: SyncResyncReason;
  readonly head: number;
  readonly cursor: string;
}

export type SyncChangesResponse = SyncChangesPage | SyncResyncRequired;

/** One current record in a snapshot; `seq` is the journal position of its latest change. */
export interface SyncRecord {
  readonly id: string;
  readonly kind: string;
  readonly seq: number;
  readonly value: unknown;
}

/**
 * `GET /api/sync/snapshot`: current records of one stream, paged by record id. `cursor` is the
 * journal head read before the first record, so changes made while the client pages are replayed
 * by `/api/sync/changes` from that cursor; a replica must drop records absent from a complete
 * snapshot instead of keeping them (no resurrection of deletes it never saw).
 */
export interface SyncSnapshotPage extends SyncOrigin {
  readonly status: 'ok';
  readonly protocol: typeof SYNC_PROTOCOL_VERSION;
  readonly stream: SyncStream;
  readonly cursor: string;
  readonly records: readonly SyncRecord[];
  /** Record id to pass as `after` for the next page; absent on the last page. */
  readonly after?: string;
}

/** Request parameters for `GET /api/sync/changes`. */
export interface SyncChangesQuery {
  readonly stream: SyncStream;
  /** Omit to bootstrap: the Hub answers `resync_required` with `cursor_missing`. */
  readonly cursor?: string;
  readonly limit?: number;
  /** Server-side filter by record kind; at most 16 kinds. */
  readonly kinds?: readonly string[];
}

/**
 * Durable acknowledgement (`POST /api/sync/ack`). Only a storage provider that has committed the
 * changes to durable storage sends one; the origin may then release journal space under its
 * retention policy (§53.4). A client replica never acknowledges on behalf of a storage provider.
 */
export interface SyncAck {
  readonly stream: SyncStream;
  readonly cursor: string;
  /** Identity of the acknowledging storage provider (cluster node id). */
  readonly providerId: string;
  /** Storage-provider transfer generation, so stale providers cannot release journal space. */
  readonly generation: number;
}
