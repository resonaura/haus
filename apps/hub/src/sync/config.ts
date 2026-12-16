/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomInt } from 'node:crypto';
import { Between, In, LessThan, MoreThan, type EntityManager } from 'typeorm';
import {
  SYNC_PROTOCOL_VERSION,
  formatSyncCursor,
  resolveSyncCursor,
  type SyncChange,
  type SyncChangesQuery,
  type SyncChangesResponse,
  type SyncJournalHead,
  type SyncRecord,
  type SyncSnapshotPage,
} from '@haus/core/sync';
import { StandaloneHomeEntryEntity } from '../storage/standalone/entities.js';
import {
  SYNC_CONFIG_KINDS,
  SyncJournalEntity,
  SyncStateEntity,
  type SyncJournalRow,
} from '../storage/sync/entities.js';
import type { Transactions } from '../storage/transactions.js';
import type { ServedWatermark } from './origin.js';

/** Delete markers older than this are pruned; a cursor that predates them gets `cursor_too_old`. */
export const SYNC_TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const STREAM = 'config';

function decode(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    process.emitWarning('sync_config_record_unreadable');
    return null;
  }
}

/**
 * Origin side of the `config` stream. The journal itself is written by database triggers in the
 * writing transaction (storage/sync/migration.ts); this class reads it. Every read takes the head
 * first and bounds rows by it, so a page never claims a position whose changes it did not scan,
 * also under PostgreSQL READ COMMITTED where reads are separate statements.
 */
export class ConfigJournal {
  constructor(
    private readonly transactions: Transactions,
    private readonly nodeId: string,
    private readonly watermark: ServedWatermark,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Keeps the epoch only when the served watermark proves this catalog is the journal clients
   * read from and has not gone back; otherwise (restore, copy, first start) starts a new epoch.
   */
  async open(): Promise<SyncJournalHead> {
    const mark = await this.watermark.load();
    const journal = await this.head();
    if (
      !this.watermark.wasCorrupted &&
      mark &&
      mark.epoch === journal.epoch &&
      mark.seq <= journal.head
    )
      return journal;
    if (!this.watermark.wasCorrupted && !mark && journal.head === 0) return journal;
    const epoch = randomInt(1, 2 ** 47);
    await this.transactions.run((manager) =>
      manager.update(SyncStateEntity, { stream: STREAM }, { epoch }),
    );
    await this.watermark.advance({ epoch, seq: journal.head });
    return { ...journal, epoch };
  }

  head(): Promise<SyncJournalHead> {
    return this.transactions.read((manager) => this.readHead(manager));
  }

  async changes(query: SyncChangesQuery): Promise<SyncChangesResponse> {
    const limit = query.limit ?? 200;
    const page = await this.transactions.read(async (manager): Promise<SyncChangesResponse> => {
      const journal = await this.readHead(manager);
      const resolved = resolveSyncCursor(query.cursor, journal);
      if (!resolved.ok) return resolved.response;
      const rows = await manager.find(SyncJournalEntity, {
        where: {
          stream: STREAM,
          seq: Between(resolved.seq + 1, journal.head),
          ...(query.kinds ? { kind: In([...query.kinds]) } : {}),
        },
        order: { seq: 'ASC' },
        take: limit + 1,
      });
      const hasMore = rows.length > limit;
      const taken = rows.slice(0, limit);
      const values = await this.values(manager, taken);
      const changes = taken.map((row): SyncChange => {
        const value = values.get(row.recordId);
        if (row.op === 'delete' || value === undefined)
          return { seq: row.seq, id: row.recordId, kind: row.kind, op: 'delete', at: row.at };
        return { seq: row.seq, id: row.recordId, kind: row.kind, op: 'upsert', at: row.at, value };
      });
      const nextSeq = hasMore ? (taken.at(-1)?.seq ?? resolved.seq) : journal.head;
      return {
        status: 'ok',
        protocol: SYNC_PROTOCOL_VERSION,
        stream: 'config',
        nodeId: journal.nodeId,
        epoch: journal.epoch,
        changes,
        next: formatSyncCursor({ ...journal, seq: nextSeq }),
        head: journal.head,
        hasMore,
      };
    });
    await this.watermark.advance({ epoch: page.epoch, seq: page.head });
    return page;
  }

  async snapshot(
    after: string | undefined,
    limit: number,
    kinds?: readonly string[],
  ): Promise<SyncSnapshotPage> {
    const page = await this.transactions.read(
      async (manager): Promise<SyncSnapshotPage & { readonly head: number }> => {
        const journal = await this.readHead(manager);
        const rows = await manager.find(SyncJournalEntity, {
          where: {
            stream: STREAM,
            op: 'upsert',
            ...(after ? { recordId: MoreThan(after) } : {}),
            ...(kinds ? { kind: In([...kinds]) } : {}),
          },
          order: { recordId: 'ASC' },
          take: limit + 1,
        });
        const taken = rows.slice(0, limit);
        const values = await this.values(manager, taken);
        const records: SyncRecord[] = [];
        for (const row of taken) {
          const value = values.get(row.recordId);
          // Deleted after the head was read: its delete marker lies past the snapshot cursor.
          if (value !== undefined)
            records.push({ id: row.recordId, kind: row.kind, seq: row.seq, value });
        }
        const last = taken.at(-1);
        return {
          status: 'ok',
          protocol: SYNC_PROTOCOL_VERSION,
          stream: 'config',
          nodeId: journal.nodeId,
          epoch: journal.epoch,
          cursor: formatSyncCursor({ ...journal, seq: journal.head }),
          records,
          ...(rows.length > limit && last ? { after: last.recordId } : {}),
          head: journal.head,
        };
      },
    );
    await this.watermark.advance({ epoch: page.epoch, seq: page.head });
    const { head: _head, ...snapshot } = page;
    return snapshot;
  }

  /** Drops expired delete markers and raises the floor so older cursors resync (§25.3). */
  prune(): Promise<number> {
    const cutoff = this.now() - SYNC_TOMBSTONE_RETENTION_MS;
    return this.transactions.run(async (manager) => {
      const expired = await manager.find(SyncJournalEntity, {
        where: { stream: STREAM, op: 'delete', at: LessThan(cutoff) },
        order: { seq: 'DESC' },
        select: { recordId: true, seq: true },
      });
      const highest = expired[0]?.seq;
      if (highest === undefined) return 0;
      const state = await manager.findOneByOrFail(SyncStateEntity, { stream: STREAM });
      await manager.update(
        SyncStateEntity,
        { stream: STREAM },
        { floor: Math.max(state.floor, highest) },
      );
      await manager.delete(SyncJournalEntity, {
        stream: STREAM,
        op: 'delete',
        at: LessThan(cutoff),
        seq: LessThan(highest + 1),
      });
      return expired.length;
    });
  }

  private async readHead(manager: EntityManager): Promise<SyncJournalHead> {
    const state = await manager.findOneByOrFail(SyncStateEntity, { stream: STREAM });
    return {
      stream: 'config',
      nodeId: this.nodeId,
      epoch: state.epoch,
      head: state.head,
      floor: state.floor,
    };
  }

  /** Current values, read from the same rows the REST API serves. */
  private async values(
    manager: EntityManager,
    rows: readonly SyncJournalRow[],
  ): Promise<Map<string, unknown>> {
    const byKind = new Map<string, string[]>();
    for (const row of rows) {
      if (row.op !== 'upsert') continue;
      const entryId = row.recordId.slice(row.kind.length + 1);
      byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), entryId]);
    }
    const values = new Map<string, unknown>();
    for (const [kind, ids] of byKind) {
      if (!(SYNC_CONFIG_KINDS as readonly string[]).includes(kind)) continue;
      const entries = await manager.find(StandaloneHomeEntryEntity, {
        where: { kind, entryId: In(ids) },
      });
      for (const entry of entries) values.set(`${kind}:${entry.entryId}`, decode(entry.value));
    }
    return values;
  }
}
