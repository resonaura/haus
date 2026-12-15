/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomInt } from 'node:crypto';
import {
  SYNC_PROTOCOL_VERSION,
  formatSyncCursor,
  resolveSyncCursor,
  type SyncChange,
  type SyncChangesQuery,
  type SyncChangesResponse,
  type SyncJournalHead,
  type SyncSnapshotPage,
} from '@haus/core/sync';
import type { LiveStateChange } from '../home/readings.js';

/** What the live-state stream reads from the home domain. */
export interface LiveStateSource {
  getHomeRevision(): number;
  getStateChanges(sinceHomeRevision: number, limit: number): LiveStateChange[];
  /** Every endpoint id the home currently has. */
  endpointIds(): readonly string[];
  /** Full current state of an endpoint listed by `endpointIds`. */
  endpointState(endpointId: string): Record<string, unknown>;
}

const KIND = 'endpoint';

/**
 * Origin side of the `state` stream. Live state is not journaled durably: the epoch is drawn at
 * boot, so every cursor from a previous run gets `epoch_changed` and resyncs from a snapshot.
 * Ordering comes from the state cache (each endpoint once, at its latest home revision); values
 * are the home's full endpoint state, which the cache alone does not hold for unchanged fields.
 */
export class LiveStateJournal {
  readonly epoch = randomInt(1, 2 ** 47);

  constructor(
    private readonly source: LiveStateSource,
    private readonly nodeId: string,
  ) {}

  head(): SyncJournalHead {
    return {
      stream: 'state',
      nodeId: this.nodeId,
      epoch: this.epoch,
      head: this.source.getHomeRevision(),
      floor: 0,
    };
  }

  changes(query: SyncChangesQuery): SyncChangesResponse {
    const journal = this.head();
    const resolved = resolveSyncCursor(query.cursor, journal);
    if (!resolved.ok) return resolved.response;
    const limit = query.limit ?? 200;
    const kinds = query.kinds;
    const scanned =
      kinds && !kinds.includes(KIND) ? [] : this.source.getStateChanges(resolved.seq, limit + 1);
    const inRange = scanned.filter((entry) => entry.homeRevision <= journal.head);
    const hasMore = inRange.length > limit;
    const taken = inRange.slice(0, limit);
    const present = new Set(this.source.endpointIds());
    const changes = taken.map((entry): SyncChange => {
      const state = present.has(entry.endpointId)
        ? this.source.endpointState(entry.endpointId)
        : undefined;
      const base = {
        seq: entry.homeRevision,
        id: entry.endpointId,
        kind: KIND,
        at: entry.updatedAtMs,
      };
      return state === undefined
        ? { ...base, op: 'delete' }
        : { ...base, op: 'upsert', value: { state, availability: entry.availability } };
    });
    return {
      status: 'ok',
      protocol: SYNC_PROTOCOL_VERSION,
      stream: 'state',
      nodeId: this.nodeId,
      epoch: this.epoch,
      changes,
      next: formatSyncCursor({
        ...journal,
        seq: hasMore ? (taken.at(-1)?.homeRevision ?? resolved.seq) : journal.head,
      }),
      head: journal.head,
      hasMore,
    };
  }

  snapshot(after: string | undefined, limit: number): SyncSnapshotPage {
    const journal = this.head();
    const known = new Map(
      this.source
        .getStateChanges(0, Number.MAX_SAFE_INTEGER)
        .map((entry) => [entry.endpointId, entry] as const),
    );
    const ids = [...this.source.endpointIds()]
      .filter((id) => after === undefined || id > after)
      .sort();
    const page = ids.slice(0, limit);
    const records = page.map((id) => {
      const entry = known.get(id);
      const state = this.source.endpointState(id);
      return {
        id,
        kind: KIND,
        seq: Math.min(entry?.homeRevision ?? 0, journal.head),
        value: { state, ...(entry ? { availability: entry.availability } : {}) },
      };
    });
    const last = page.at(-1);
    return {
      status: 'ok',
      protocol: SYNC_PROTOCOL_VERSION,
      stream: 'state',
      nodeId: this.nodeId,
      epoch: this.epoch,
      cursor: formatSyncCursor({ ...journal, seq: journal.head }),
      records,
      ...(ids.length > limit && last ? { after: last } : {}),
    };
  }
}
