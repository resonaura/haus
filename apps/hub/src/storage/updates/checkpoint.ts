/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdtemp, open, rename, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { LockEntity } from '../entities/lock.js';
import { VaultLock } from '../vault/entities.js';
import type { CatalogLifetime } from '../lifetime.js';
import { snapshotCatalog } from '../snapshot.js';
import { storageVersion } from '../version.js';

export interface UpdateCheckpoint {
  readonly path: string;
  readonly catalog: string;
  readonly vault: string;
}

function closed(lifetime: CatalogLifetime) {
  const { source } = lifetime;
  if (
    lifetime.state !== 'closed' ||
    source.isInitialized ||
    source.options.type !== 'better-sqlite3' ||
    source.options.database === ':memory:'
  )
    throw Error('update_requires_closed_local_store');
  return source.options.database;
}
function connection(database: string, readonly: boolean) {
  return new DataSource({
    type: 'better-sqlite3',
    database,
    readonly,
    timeout: 0,
    fileMustExist: true,
    entities: [LockEntity, VaultLock],
    synchronize: false,
    migrationsRun: false,
    logging: false,
  }).initialize();
}

async function verify(path: string, type: 'catalog' | 'vault') {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('invalid_update_store');
  const db = await connection(path, true);
  try {
    const marker = type === 'catalog' ? LockEntity : VaultLock;
    const rows = await db.query<{ quick_check: string }[]>('PRAGMA quick_check');
    if (
      rows.length !== 1 ||
      rows[0].quick_check !== 'ok' ||
      (await db.manager.findOneBy(marker, { id: 1 }))?.version !==
        (type === 'catalog' ? storageVersion : 1)
    )
      throw Error('incompatible_update_store');
  } finally {
    await db.destroy();
  }
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}
async function sync(path: string) {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function publish(parent: string, stage: string, expected?: UpdateCheckpoint) {
  const catalog = join(stage, 'catalog.sqlite'),
    vault = join(stage, 'vault.sqlite');
  await chmod(catalog, 0o600);
  await chmod(vault, 0o600);
  const hashes = { catalog: await verify(catalog, 'catalog'), vault: await verify(vault, 'vault') };
  if (expected && (expected.catalog !== hashes.catalog || expected.vault !== hashes.vault))
    throw Error('checkpoint_digest_mismatch');
  for (const file of [catalog, vault, stage]) await sync(file);
  const path = join(parent, randomUUID());
  await rename(stage, path);
  await sync(parent);
  return { path, ...hashes };
}

// The external supervisor must have fenced the service and stopped its writers.
// Both locks span the last snapshot and the durable pointer change. Do not
// start the next process until this function has returned.
export async function checkpointBeforeSwitch(
  catalog: CatalogLifetime,
  vault: CatalogLifetime,
  parent: string,
  select: (checkpoint: UpdateCheckpoint) => Promise<void>,
) {
  const sources = [closed(catalog), closed(vault)];
  const locks: DataSource[] = [];
  const stage = await mkdtemp(join(parent, '.checkpoint-'));
  try {
    let required = 0;
    for (const path of sources) {
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1) throw Error('invalid_update_store');
      const db = await connection(path, false);
      locks.push(db);
      await db.query('BEGIN IMMEDIATE');
      const [count] = await db.query<{ page_count: number }[]>('PRAGMA page_count');
      const [page] = await db.query<{ page_size: number }[]>('PRAGMA page_size');
      required += count.page_count * page.page_size;
    }
    const free = await statfs(stage);
    if (!Number.isSafeInteger(required) || required * 2 > free.bavail * free.bsize)
      throw Error('insufficient_checkpoint_space');
    await snapshotCatalog(sources[0], join(stage, 'catalog.sqlite'));
    await snapshotCatalog(sources[1], join(stage, 'vault.sqlite'));
    const checkpoint = await publish(parent, stage);
    await select(checkpoint);
    return checkpoint;
  } finally {
    // Closing every connection releases the read snapshot and writer reservation.
    await Promise.all([
      ...locks.map((db) => db.destroy()),
      rm(stage, { recursive: true, force: true }),
    ]);
  }
}

// The supervisor supplies hashes from protected state. Never overwrite the only
// copy of either database. The previous binary must open this isolated pair and
// prove credential readability before the supervisor declares rollback healthy.
export async function materializePreviousPair(parent: string, checkpoint: UpdateCheckpoint) {
  const stage = await mkdtemp(join(parent, '.restore-'));
  try {
    for (const item of ['catalog.sqlite', 'vault.sqlite']) {
      const source = join(checkpoint.path, item);
      if (!(await lstat(source)).isFile()) throw Error('invalid_checkpoint_file');
      await copyFile(source, join(stage, item));
    }
    return await publish(parent, stage, checkpoint);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
