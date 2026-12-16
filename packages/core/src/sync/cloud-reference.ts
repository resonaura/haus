/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { SyncChange, SyncOrigin, SyncStream } from './contract.js';

export interface CloudRelayRecord {
  readonly origin: SyncOrigin;
  readonly stream: SyncStream;
  readonly change: SyncChange;
}

/**
 * Minimal local-only reference Cloud Sync relay for Phase 78 §28 multi-Hub / Mobile / Desktop
 * convergence tests. Strictly preserves origin-scoped `(nodeId, epoch, seq)` ordering and
 * deduplicates idempotently so neither Cloud nor clients ever become a conflicting authority.
 */
export class CloudSyncReferenceService {
  private readonly logs = new Map<string, Map<number, SyncChange>>();
  private readonly epochs = new Map<string, number>();

  private bucketKey(nodeId: string, stream: SyncStream): string {
    return `${nodeId}:${stream}`;
  }

  ingest(origin: SyncOrigin, stream: SyncStream, changes: readonly SyncChange[]): number {
    const key = this.bucketKey(origin.nodeId, stream);
    const knownEpoch = this.epochs.get(key);
    if (knownEpoch !== undefined && origin.epoch < knownEpoch) {
      return 0; // Stale origin epoch cannot overwrite newer authoritative epoch!
    }
    if (knownEpoch !== origin.epoch) {
      this.epochs.set(key, origin.epoch);
      this.logs.set(key, new Map());
    }
    let log = this.logs.get(key);
    if (!log) {
      log = new Map();
      this.logs.set(key, log);
    }
    let added = 0;
    for (const change of changes) {
      if (!log.has(change.seq)) {
        log.set(change.seq, change);
        added += 1;
      }
    }
    return added;
  }

  pull(
    nodeId: string,
    stream: SyncStream,
    sinceSeq = 0,
  ): {
    readonly epoch: number;
    readonly changes: readonly SyncChange[];
  } {
    const key = this.bucketKey(nodeId, stream);
    const epoch = this.epochs.get(key) ?? 0;
    const log = this.logs.get(key);
    if (!log) return { epoch, changes: [] };
    const changes = [...log.values()].filter((c) => c.seq > sinceSeq).sort((a, b) => a.seq - b.seq);
    return { epoch, changes };
  }
}
