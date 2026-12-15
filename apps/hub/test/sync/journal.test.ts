/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, describe, expect, it } from 'vitest';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { DataSource } from 'typeorm';
import {
  applySyncPage,
  formatSyncCursor,
  replicaFromSnapshot,
  type SyncChangesPage,
  type SyncChangesResponse,
} from '@haus/core/sync';
import { openCatalog } from '../../src/storage/source.js';
import { Transactions } from '../../src/storage/transactions.js';
import { StandaloneHomeEntryEntity } from '../../src/storage/standalone/entities.js';
import { SyncJournalEntity, SyncStateEntity } from '../../src/storage/sync/entities.js';
import { StandaloneHomePersistence } from '../../src/home/home.persistence.js';
import { ConfigJournal, SYNC_TOMBSTONE_RETENTION_MS } from '../../src/sync/config.js';
import { ServedWatermark } from '../../src/sync/origin.js';

/*
 * Phase 78 §25: the config stream is journaled by database triggers, so every write path is
 * covered, and the origin answers resync_required whenever it cannot prove a page is complete.
 * Runs on SQLite, and on PostgreSQL when HAUS_TEST_PG_CATALOG_URL names a disposable server.
 */

const PG_URL = process.env.HAUS_TEST_PG_CATALOG_URL?.trim();
const targets = PG_URL ? (['sqlite', 'postgres'] as const) : (['sqlite'] as const);
const cleanups: Array<() => Promise<void>> = [];
let databases = 0;

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function admin(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: PG_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A fresh catalog target: a temporary SQLite file or a throwaway PostgreSQL database. */
async function target(kind: (typeof targets)[number]): Promise<{ url: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'haus-sync-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  if (kind === 'sqlite') return { url: join(dir, 'haus.sqlite'), dir };
  const name = `haus_sync_${process.pid}_${(databases += 1)}`;
  await admin(`CREATE DATABASE "${name}"`);
  cleanups.push(() => admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
  const url = new URL(PG_URL ?? '');
  url.pathname = `/${name}`;
  return { url: url.toString(), dir };
}

interface Opened {
  source: DataSource;
  transactions: Transactions;
  persistence: StandaloneHomePersistence;
  journal: ConfigJournal;
}

async function open(url: string, mark?: string, now?: () => number): Promise<Opened> {
  const source = await openCatalog(url);
  const transactions = new Transactions(source);
  const persistence = new StandaloneHomePersistence(transactions);
  const journal = new ConfigJournal(transactions, 'hub-test', new ServedWatermark(mark), now);
  cleanups.push(async () => {
    persistence.close();
    if (source.isInitialized) await source.destroy();
  });
  return { source, transactions, persistence, journal };
}

function ok(response: SyncChangesResponse): SyncChangesPage {
  if (response.status !== 'ok') throw Error(`unexpected ${response.reason}`);
  return response;
}

describe.each(targets)('config sync journal on %s (Phase 78 §25)', (kind) => {
  it('journals every write path and serves complete, idempotent pages', async () => {
    const { url, dir } = await target(kind);
    const { transactions, persistence, journal } = await open(url);
    await journal.open();
    await persistence.save('room', 'kitchen', { id: 'kitchen', name: 'Kitchen' });
    await persistence.save('device', 'lamp', { id: 'lamp', name: 'Lamp' });
    await persistence.save('tuya_credentials', 'acct', { secret: 'never-synced' });
    await persistence.flush();
    expect((await journal.head()).head).toBe(2);

    const bootstrap = await journal.changes({ stream: 'config' });
    expect(bootstrap).toMatchObject({ status: 'resync_required', reason: 'cursor_missing' });
    const snapshot = await journal.snapshot(undefined, 500);
    expect(snapshot.records.map((record) => [record.id, record.value])).toEqual([
      ['device:lamp', { id: 'lamp', name: 'Lamp' }],
      ['room:kitchen', { id: 'kitchen', name: 'Kitchen' }],
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('never-synced');

    // A writer that bypasses the home persistence (cluster merge, transfer) is journaled too.
    await transactions.run((manager) =>
      manager.upsert(
        StandaloneHomeEntryEntity,
        { kind: 'scene', entryId: 'night', value: '{"id":"night"}', updatedAt: 5 },
        ['kind', 'entryId'],
      ),
    );
    await persistence.save('room', 'kitchen', { id: 'kitchen', name: 'Kitchen' });
    await persistence.flush();
    expect((await journal.head()).head).toBe(3);
    await persistence.save('room', 'kitchen', { id: 'kitchen', name: 'Cuisine' });
    await persistence.remove('device', 'lamp');

    const page = ok(await journal.changes({ stream: 'config', cursor: snapshot.cursor }));
    expect(page.changes.map((change) => [change.seq, change.id, change.op])).toEqual([
      [3, 'scene:night', 'upsert'],
      [4, 'room:kitchen', 'upsert'],
      [5, 'device:lamp', 'delete'],
    ]);
    expect(page.changes[1]?.value).toEqual({ id: 'kitchen', name: 'Cuisine' });
    expect(page).toMatchObject({ head: 5, hasMore: false });

    const replica = replicaFromSnapshot([snapshot]);
    expect(replica).toBeDefined();
    if (!replica) return;
    const applied = applySyncPage(replica, page);
    const again = applied.ok ? applySyncPage(applied.replica, page) : applied;
    expect(again).toMatchObject({ ok: true, applied: 0 });
    if (!again.ok) return;
    expect(again.replica.records.get('device:lamp')?.deleted).toBe(true);
    expect(again.replica.records.get('room:kitchen')?.value).toEqual({
      id: 'kitchen',
      name: 'Cuisine',
    });

    const rooms = ok(
      await journal.changes({ stream: 'config', cursor: snapshot.cursor, kinds: ['room'] }),
    );
    expect(rooms.changes.map((change) => change.id)).toEqual(['room:kitchen']);
    expect(rooms.next).toBe(page.next);

    const first = ok(await journal.changes({ stream: 'config', cursor: snapshot.cursor, limit: 2 }));
    expect(first).toMatchObject({ hasMore: true });
    expect(first.changes.map((change) => change.seq)).toEqual([3, 4]);
    const second = ok(await journal.changes({ stream: 'config', cursor: first.next, limit: 2 }));
    expect(second.changes.map((change) => change.seq)).toEqual([5]);
    expect(second).toMatchObject({ hasMore: false, next: page.next });

    // A backup export (VACUUM INTO, or the PostgreSQL-to-SQLite copy) keeps the exact journal.
    await transactions.snapshotDatabase(join(dir, 'export.sqlite'));
    const exported = await open(join(dir, 'export.sqlite'));
    expect(await exported.journal.head()).toEqual(await journal.head());
    expect(await exported.source.manager.find(SyncJournalEntity, { order: { seq: 'ASC' } })).toEqual(
      await transactions.read((manager) =>
        manager.find(SyncJournalEntity, { order: { seq: 'ASC' } }),
      ),
    );

    const paged = await journal.snapshot(undefined, 1);
    expect(paged.after).toBe('room:kitchen');
    const rest = await journal.snapshot(paged.after, 1);
    expect(rest.records.map((record) => record.id)).toEqual(['scene:night']);
    expect(rest.after).toBeUndefined();
  });

  it('refuses cursors it cannot vouch for and prunes expired delete markers', async () => {
    const { url } = await target(kind);
    let now = Date.now();
    const { persistence, journal } = await open(url, undefined, () => now);
    const { epoch } = await journal.open();
    await persistence.save('room', 'hall', { id: 'hall' });
    await persistence.save('room', 'attic', { id: 'attic' });
    await persistence.flush();
    await persistence.remove('room', 'attic');
    const at = (seq: number, over = {}) =>
      formatSyncCursor({ stream: 'config', nodeId: 'hub-test', epoch, seq, ...over });

    expect(await journal.changes({ stream: 'config', cursor: at(1, { nodeId: 'hub-other' }) })).toMatchObject({ reason: 'node_changed' });
    expect(await journal.changes({ stream: 'config', cursor: at(9) })).toMatchObject({ reason: 'cursor_ahead' });
    expect(await journal.changes({ stream: 'config', cursor: at(1, { epoch: epoch + 1 }) })).toMatchObject({ reason: 'epoch_changed' });

    expect(await journal.prune()).toBe(0);
    now += SYNC_TOMBSTONE_RETENTION_MS + 60_000;
    expect(await journal.prune()).toBe(1);
    expect(await journal.head()).toMatchObject({ head: 3, floor: 3 });
    expect(await journal.changes({ stream: 'config', cursor: at(2) })).toMatchObject({ reason: 'cursor_too_old' });
    expect(ok(await journal.changes({ stream: 'config', cursor: at(3) })).changes).toEqual([]);
  });

  it('seeds the journal from configuration that predates it', async () => {
    const { url } = await target(kind);
    const { source, journal } = await open(url);
    await source.undoLastMigration({ transaction: 'all' });
    await source.manager.insert(StandaloneHomeEntryEntity, [
      { kind: 'room', entryId: 'den', value: '{"id":"den"}', updatedAt: 1 },
      { kind: 'automation', entryId: 'dusk', value: '{"id":"dusk"}', updatedAt: 2 },
      { kind: 'homekit_pairing', entryId: 'p1', value: '{"ltsk":"x"}', updatedAt: 3 },
    ]);
    await source.runMigrations({ transaction: 'all' });
    expect(await source.manager.count(SyncJournalEntity)).toBe(2);
    expect(await source.manager.findOneByOrFail(SyncStateEntity, { stream: 'config' })).toMatchObject({ head: 2, floor: 0 });
    const snapshot = await journal.snapshot(undefined, 500);
    expect(snapshot.records.map((record) => record.id)).toEqual(['automation:dusk', 'room:den']);
  });
});

describe('config journal epochs', () => {
  it('keeps its epoch across restarts and starts a new one when the catalog goes back', async () => {
    const { url, dir } = await target('sqlite');
    const mark = join(dir, 'sync-origin.json');
    const first = await open(url, mark);
    const { epoch } = await first.journal.open();
    await first.persistence.save('room', 'one', { id: 'one' });
    await first.persistence.flush();
    await first.transactions.snapshotDatabase(join(dir, 'backup.sqlite'));
    await first.persistence.save('room', 'two', { id: 'two' });
    await first.persistence.save('room', 'three', { id: 'three' });
    await first.persistence.flush();
    const served = ok(
      await first.journal.changes({
        stream: 'config',
        cursor: formatSyncCursor({ stream: 'config', nodeId: 'hub-test', epoch, seq: 0 }),
      }),
    );
    expect(served.head).toBe(3);
    await first.source.destroy();

    const restarted = await open(url, mark);
    expect((await restarted.journal.open()).epoch).toBe(epoch);
    await restarted.source.destroy();

    await rm(url);
    await copyFile(join(dir, 'backup.sqlite'), url);
    const restored = await open(url, mark);
    const reopened = await restored.journal.open();
    expect(reopened.epoch).not.toBe(epoch);
    expect(reopened.head).toBe(1);
    expect(await restored.journal.changes({ stream: 'config', cursor: served.next })).toMatchObject({
      status: 'resync_required',
      reason: 'epoch_changed',
    });
  });
});
