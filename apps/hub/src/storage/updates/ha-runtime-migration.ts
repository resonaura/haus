/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Table, TableIndex } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Stores resumable Home Assistant Core runtime update operations. */
export class HaRuntimeUpdates1796400000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (await runner.hasTable('ha_runtime_updates')) throw Error('ha_runtime_updates_table_exists');
    await runner.createTable(
      new Table({
        name: 'ha_runtime_updates',
        columns: [
          { name: 'operation_id', type: 'text', isPrimary: true },
          { name: 'owner_hub_id', type: 'text' },
          { name: 'target_version', type: 'text' },
          { name: 'previous_version', type: 'text' },
          { name: 'expected_entry_ids', type: 'text' },
          { name: 'status', type: 'text' },
          { name: 'phase', type: 'text' },
          { name: 'error_code', type: 'text', isNullable: true },
          { name: 'active_key', type: 'text', isNullable: true },
          { name: 'revision', type: 'integer', default: 1 },
          { name: 'started_at', type: 'text' },
          { name: 'updated_at', type: 'text' },
        ],
      }),
    );
    await runner.createIndex(
      'ha_runtime_updates',
      new TableIndex({
        name: 'ha_runtime_updates_active_idx',
        columnNames: ['active_key'],
        isUnique: true,
      }),
    );
    await runner.createIndex(
      'ha_runtime_updates',
      new TableIndex({
        name: 'ha_runtime_updates_owner_idx',
        columnNames: ['owner_hub_id', 'started_at'],
      }),
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ha_runtime_updates'))) return;
    const rows = (await runner.query(
      'SELECT COUNT(*) AS count FROM "ha_runtime_updates"',
    )) as Array<{ count: number | string }>;
    if (Number(rows[0]?.count ?? 0) > 0)
      throw Error('ha_runtime_updates_rollback_requires_explicit_operation_recovery');
    await runner.dropTable('ha_runtime_updates');
  }
}
