/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { EntitySchema } from 'typeorm';

/**
 * Configuration kinds the `config` sync stream carries (Phase 78 §25). Only kinds the REST API
 * already returns to clients belong here; credentials, pairings and integration secrets never do.
 * The SyncJournal migration installs triggers for exactly this list: changing it needs a new
 * migration that recreates them.
 */
export const SYNC_CONFIG_KINDS = [
  'room',
  'device',
  'device_alias',
  'scene',
  'script',
  'automation',
] as const;

export interface SyncStateRow {
  stream: string;
  /** Journal epoch: random, replaced whenever the journal cannot vouch for served cursors. */
  epoch: number;
  head: number;
  /** Highest sequence the journal can no longer replay (pruned tombstones). */
  floor: number;
}

/** Compacted journal: one row per record holding the sequence of its latest change. */
export interface SyncJournalRow {
  stream: string;
  recordId: string;
  kind: string;
  op: 'upsert' | 'delete';
  seq: number;
  at: number;
}

export const SyncStateEntity = new EntitySchema<SyncStateRow>({
  name: 'SyncState',
  tableName: 'sync_state',
  columns: {
    stream: { type: 'text', primary: true },
    epoch: { type: 'integer' },
    head: { type: 'integer' },
    floor: { type: 'integer' },
  },
});

export const SyncJournalEntity = new EntitySchema<SyncJournalRow>({
  name: 'SyncJournal',
  tableName: 'sync_journal',
  columns: {
    stream: { type: 'text', primary: true },
    recordId: { type: 'text', primary: true, name: 'record_id' },
    kind: { type: 'text' },
    op: { type: 'text' },
    seq: { type: 'integer' },
    at: { type: 'integer' },
  },
  indices: [{ name: 'idx_sync_journal_seq', columns: ['stream', 'seq'] }],
});

export const syncEntities = [SyncStateEntity, SyncJournalEntity];
