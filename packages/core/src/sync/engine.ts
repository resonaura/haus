/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { SYNC_PAGE_MAX, type SyncSnapshotPage, type SyncStream } from './contract.js';
import { parseSyncChangesResponse, parseSyncSnapshotPage } from './parse.js';
import {
  applySyncPage,
  emptySyncReplica,
  replicaFromSnapshot,
  type SyncReplica,
} from './replica.js';

/** GET a Hub path and return its parsed JSON; throws on transport or HTTP errors. */
export type SyncGet = (path: string) => Promise<unknown>;

/** Durable replica storage. Saved after every applied page, so an interrupted pull resumes. */
export interface SyncReplicaStore {
  load(stream: SyncStream): Promise<SyncReplica | undefined>;
  save(stream: SyncStream, replica: SyncReplica): Promise<void>;
}

export interface SyncEngineOptions {
  readonly get: SyncGet;
  readonly store?: SyncReplicaStore;
  /** Server-side filter per stream; a replica only ever holds these kinds. */
  readonly kinds?: Partial<Record<SyncStream, readonly string[]>>;
  readonly pageSize?: number;
  /** Upper bound on pages per pull, so a misbehaving origin cannot keep a client busy forever. */
  readonly maxPages?: number;
}

export class SyncProtocolError extends Error {
  constructor(readonly stream: SyncStream) {
    super('sync_protocol_error');
  }
}

/**
 * Client side of the Haus Sync Protocol shared by Mobile, Desktop and Web (Phase 78 §26–§27).
 * `pull` brings one stream's replica up to the origin head: incremental pages while the cursor is
 * valid, a complete snapshot when the origin answers `resync_required` or a page does not
 * continue the replica. Concurrent pulls of one stream coalesce; a pull requested while one runs
 * starts again once it ends, so a change announced mid-pull is never missed.
 */
export class SyncEngine {
  private readonly replicas = new Map<SyncStream, SyncReplica>();
  private readonly running = new Map<SyncStream, Promise<boolean>>();
  private readonly again = new Set<SyncStream>();

  constructor(private readonly options: SyncEngineOptions) {}

  replica(stream: SyncStream): SyncReplica {
    return this.replicas.get(stream) ?? emptySyncReplica();
  }

  /** Restores persisted replicas; call once before the first pull. */
  async restore(streams: readonly SyncStream[]): Promise<void> {
    for (const stream of streams) {
      const saved = await this.options.store?.load(stream);
      if (saved && !this.replicas.has(stream)) this.replicas.set(stream, saved);
    }
  }

  /** Resolves true when the replica changed. Rejects on transport or protocol failure. */
  pull(stream: SyncStream, signal?: AbortSignal): Promise<boolean> {
    const current = this.running.get(stream);
    if (current) {
      this.again.add(stream);
      return current;
    }
    const run = (async () => {
      let changed = false;
      try {
        do {
          this.again.delete(stream);
          changed = (await this.catchUp(stream, signal)) || changed;
        } while (this.again.has(stream) && !signal?.aborted);
      } finally {
        this.running.delete(stream);
      }
      return changed;
    })();
    this.running.set(stream, run);
    return run;
  }

  private query(stream: SyncStream): string {
    const kinds = this.options.kinds?.[stream];
    const limit = Math.min(this.options.pageSize ?? 200, SYNC_PAGE_MAX);
    return `stream=${stream}&limit=${limit}${kinds?.length ? `&kinds=${kinds.join(',')}` : ''}`;
  }

  private async catchUp(stream: SyncStream, signal?: AbortSignal): Promise<boolean> {
    const maxPages = this.options.maxPages ?? 1_000;
    let changed = false;
    let snapshots = 0;
    let rebuild = false;
    for (let pages = 0; pages < maxPages && !signal?.aborted; pages += 1) {
      const replica = this.replica(stream);
      if (rebuild || replica.cursor === undefined) {
        rebuild = false;
        if ((snapshots += 1) > 2) throw new SyncProtocolError(stream);
        await this.snapshot(stream, signal);
        changed = true;
        continue;
      }
      const page = parseSyncChangesResponse(
        await this.options.get(
          `/api/sync/changes?${this.query(stream)}&cursor=${encodeURIComponent(replica.cursor)}`,
        ),
      );
      if (!page || page.stream !== stream) throw new SyncProtocolError(stream);
      if (page.status === 'resync_required') {
        rebuild = true;
        continue;
      }
      const applied = applySyncPage(replica, page);
      if (!applied.ok) {
        rebuild = true;
        continue;
      }
      if (applied.applied > 0) changed = true;
      if (applied.replica.cursor !== replica.cursor || applied.applied > 0)
        await this.commit(stream, applied.replica);
      if (!page.hasMore) return changed;
    }
    return changed;
  }

  private async snapshot(stream: SyncStream, signal?: AbortSignal): Promise<void> {
    const pages: SyncSnapshotPage[] = [];
    let after: string | undefined;
    const seen = new Set<string>();
    do {
      if (signal?.aborted) return;
      const page = parseSyncSnapshotPage(
        await this.options.get(
          `/api/sync/snapshot?${this.query(stream)}${after ? `&after=${encodeURIComponent(after)}` : ''}`,
        ),
      );
      if (!page || page.stream !== stream) throw new SyncProtocolError(stream);
      pages.push(page);
      after = page.after;
      if (after !== undefined) {
        if (!after || seen.has(after)) throw new SyncProtocolError(stream);
        seen.add(after);
      }
    } while (after !== undefined && pages.length < (this.options.maxPages ?? 1_000));
    if (signal?.aborted) return;
    if (after !== undefined) throw new SyncProtocolError(stream);
    const replica = replicaFromSnapshot(pages);
    if (!replica) throw new SyncProtocolError(stream);
    await this.commit(stream, replica);
  }

  private async commit(stream: SyncStream, replica: SyncReplica): Promise<void> {
    this.replicas.set(stream, replica);
    await this.options.store?.save(stream, replica);
  }
}
