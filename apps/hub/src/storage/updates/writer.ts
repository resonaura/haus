/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { DataSource } from 'typeorm';

// The database contains no tables. The OS releases the exclusive reservation
// even if the simulator dies between an intent and its corresponding write.
export async function reserveUpdateWriter(database: string) {
  const source = await new DataSource({
    type: 'better-sqlite3',
    database,
    timeout: 0,
    synchronize: false,
    migrationsRun: false,
    logging: false,
  }).initialize();
  try {
    await source.query('BEGIN IMMEDIATE');
    return () => source.destroy();
  } catch (error) {
    await source.destroy();
    throw error;
  }
}
