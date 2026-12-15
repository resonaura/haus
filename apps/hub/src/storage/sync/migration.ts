/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomInt } from 'node:crypto';
import { Table, TableIndex } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { int64Col, isPostgresSource } from '../dialect.js';

/** Frozen copy of the kinds this migration journals; a later list change needs a new migration. */
const KINDS = ['room', 'device', 'device_alias', 'scene', 'script', 'automation'] as const;
const kindList = KINDS.map((kind) => `'${kind}'`).join(', ');
const SOURCE = '"standalone_home_entries"';

/**
 * SQLite lets an outer statement's conflict clause (TypeORM upsert is INSERT ... ON CONFLICT)
 * override the one inside a trigger, so the triggers delete and re-insert instead of relying on
 * INSERT OR REPLACE.
 */
function sqliteTrigger(event: 'INSERT' | 'UPDATE' | 'DELETE'): string {
  const row = event === 'DELETE' ? 'OLD' : 'NEW';
  const when =
    event === 'UPDATE'
      ? `NEW."kind" IN (${kindList}) AND NEW."value" IS NOT OLD."value"`
      : `${row}."kind" IN (${kindList})`;
  const at =
    event === 'DELETE'
      ? `CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)`
      : 'NEW."updated_at"';
  const op = event === 'DELETE' ? 'delete' : 'upsert';
  return `CREATE TRIGGER "sync_config_${event.toLowerCase()}" AFTER ${event} ON ${SOURCE}
   WHEN ${when}
   BEGIN
     UPDATE "sync_state" SET "head" = "head" + 1 WHERE "stream" = 'config';
     DELETE FROM "sync_journal"
       WHERE "stream" = 'config' AND "record_id" = ${row}."kind" || ':' || ${row}."entry_id";
     INSERT INTO "sync_journal" ("stream", "record_id", "kind", "op", "seq", "at")
       SELECT 'config', ${row}."kind" || ':' || ${row}."entry_id", ${row}."kind", '${op}', "head", ${at}
       FROM "sync_state" WHERE "stream" = 'config';
   END`;
}

const sqliteTriggers = (['INSERT', 'UPDATE', 'DELETE'] as const).map(sqliteTrigger);

const postgresFunction = `CREATE OR REPLACE FUNCTION "haus_sync_config_journal"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_kind text;
  target_entry text;
  operation text;
  stamp bigint;
  next_seq bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_kind := OLD."kind";
    target_entry := OLD."entry_id";
    operation := 'delete';
    stamp := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  ELSE
    IF TG_OP = 'UPDATE' AND NEW."value" IS NOT DISTINCT FROM OLD."value" THEN
      RETURN NULL;
    END IF;
    target_kind := NEW."kind";
    target_entry := NEW."entry_id";
    operation := 'upsert';
    stamp := NEW."updated_at";
  END IF;
  IF target_kind NOT IN (${kindList}) THEN
    RETURN NULL;
  END IF;
  UPDATE "sync_state" SET "head" = "head" + 1 WHERE "stream" = 'config' RETURNING "head" INTO next_seq;
  IF next_seq IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO "sync_journal" ("stream", "record_id", "kind", "op", "seq", "at")
    VALUES ('config', target_kind || ':' || target_entry, target_kind, operation, next_seq, stamp)
    ON CONFLICT ("stream", "record_id")
    DO UPDATE SET "kind" = EXCLUDED."kind", "op" = EXCLUDED."op", "seq" = EXCLUDED."seq", "at" = EXCLUDED."at";
  RETURN NULL;
END $$`;

/**
 * Haus Sync Protocol config journal (Phase 78 §25). Database triggers record every write to the
 * journaled kinds, whichever code path makes it (home service, cluster merge, transfer, import),
 * in the writing transaction, so an incremental page can never miss a committed change. The
 * journal is seeded from existing rows so an upgraded Hub serves its current configuration.
 */
export class SyncJournal1797100000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    const pg = isPostgresSource(runner);
    const int64 = int64Col(pg);
    await runner.createTable(
      new Table({
        name: 'sync_state',
        columns: [
          { name: 'stream', type: 'text', isPrimary: true },
          { name: 'epoch', type: int64 },
          { name: 'head', type: int64 },
          { name: 'floor', type: int64 },
        ],
      }),
      true,
    );
    await runner.createTable(
      new Table({
        name: 'sync_journal',
        columns: [
          { name: 'stream', type: 'text', isPrimary: true },
          { name: 'record_id', type: 'text', isPrimary: true },
          { name: 'kind', type: 'text' },
          { name: 'op', type: 'text' },
          { name: 'seq', type: int64 },
          { name: 'at', type: int64 },
        ],
      }),
      true,
    );
    await runner.createIndex(
      'sync_journal',
      new TableIndex({ name: 'idx_sync_journal_seq', columnNames: ['stream', 'seq'] }),
    );
    await runner.query(
      `INSERT INTO "sync_journal" ("stream", "record_id", "kind", "op", "seq", "at")
       SELECT 'config', "kind" || ':' || "entry_id", "kind", 'upsert',
         ROW_NUMBER() OVER (ORDER BY "kind", "entry_id"), "updated_at"
       FROM ${SOURCE} WHERE "kind" IN (${kindList})`,
    );
    const rows: unknown = await runner.query(
      `SELECT COUNT(*) AS "count" FROM "sync_journal" WHERE "stream" = 'config'`,
    );
    const count = Array.isArray(rows) ? Number(Object(rows[0]).count) : 0;
    await runner.query(
      `INSERT INTO "sync_state" ("stream", "epoch", "head", "floor") VALUES ('config', ${pg ? '$1' : '?'}, ${pg ? '$2' : '?'}, 0)`,
      [randomInt(1, 2 ** 47), count],
    );
    if (pg) {
      await runner.query(postgresFunction);
      await runner.query(
        `CREATE TRIGGER "sync_config_journal" AFTER INSERT OR UPDATE OR DELETE ON ${SOURCE}
         FOR EACH ROW EXECUTE FUNCTION "haus_sync_config_journal"()`,
      );
      return;
    }
    for (const trigger of sqliteTriggers) await runner.query(trigger);
  }

  /** The journal is derived from configuration rows; dropping it loses no user data. */
  async down(runner: QueryRunner): Promise<void> {
    if (isPostgresSource(runner)) {
      await runner.query(`DROP TRIGGER IF EXISTS "sync_config_journal" ON ${SOURCE}`);
      await runner.query(`DROP FUNCTION IF EXISTS "haus_sync_config_journal"()`);
    } else {
      for (const name of ['insert', 'update', 'delete'])
        await runner.query(`DROP TRIGGER IF EXISTS "sync_config_${name}"`);
    }
    await runner.dropTable('sync_journal', true);
    await runner.dropTable('sync_state', true);
  }
}
