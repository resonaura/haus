/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { DataSource } from 'typeorm';
import { Addresses } from '@haus/core/identity';
import { openCatalog, OrmAddresses, Transactions } from '../../src/storage/index.js';
import { AddressEntity, PrimaryEntity } from '../../src/storage/entities/address.js';
import { IdentityEntity } from '../../src/storage/entities/identity.js';
import { HomeKitIdentityEntity } from '../../src/storage/entities/domains.js';
import { RecordingSettingEntity } from '../../src/events/recording.entities.js';
import { StandaloneHomeEntryEntity } from '../../src/storage/standalone/entities.js';

const migration = 'CameraAddress1796285400000',
  legacy = 'cameras::porch:front-camera',
  canonical = 'camera::porch:front-camera';
const sources: DataSource[] = [],
  roots: string[] = [];
afterEach(async () => {
  for (const source of sources.splice(0)) if (source.isInitialized) await source.destroy();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function open(path: string) {
  const db = await openCatalog(path);
  sources.push(db);
  return db;
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'haus-camera-address-'));
  roots.push(root);
  const path = join(root, 'catalog.sqlite'),
    db = await open(path);
  await db.manager.insert(IdentityEntity, [
    { id: 'installed-camera', home: 'house', kind: 'device', source: 'bridge', external: 'serial' },
    { id: 'other-camera', home: 'house', kind: 'device', source: 'bridge', external: 'other' },
  ]);
  await db.manager.insert(AddressEntity, {
    home: 'house',
    identityId: 'installed-camera',
    address: legacy,
  });
  await db.manager.insert(PrimaryEntity, {
    home: 'house',
    identityId: 'installed-camera',
    address: legacy,
  });
  await db.manager.insert(StandaloneHomeEntryEntity, {
    kind: 'device',
    entryId: 'installed-camera',
    updatedAt: 123,
    value: JSON.stringify({
      id: 'installed-camera',
      name: 'Front Camera',
      category: 'cameras',
      address: legacy,
      endpoints: [{ id: 'installed-video', mediaId: 'camera.front', address: legacy + ':video' }],
      source: { instanceId: 'bridge', externalId: 'serial' },
    }),
  });
  await db.manager.insert(HomeKitIdentityEntity, {
    cameraId: 'camera.front',
    value: 'fixture-pairing-identity',
  });
  await db.manager.insert(RecordingSettingEntity, {
    id: 'camera.front',
    value: '{"enabled":true}',
  });
  await db
    .createQueryBuilder()
    .delete()
    .from('haus_platform_migrations')
    .where('name = :name', { name: migration })
    .execute();
  return { db, path };
}
it('migrates persisted primaries and home addresses, retains aliases and leaves media/HomeKit untouched', async () => {
  const { db, path } = await fixture();
  const pairing = await db.manager.find(HomeKitIdentityEntity),
    recording = await db.manager.find(RecordingSettingEntity);
  await db.destroy();
  const next = await open(path),
    addresses = new Addresses(new OrmAddresses(new Transactions(next)));
  for (const address of [legacy, canonical])
    expect(await addresses.resolve('house', address)).toBe('installed-camera');
  expect(
    await next.manager.findOneBy(PrimaryEntity, { home: 'house', identityId: 'installed-camera' }),
  ).toMatchObject({ address: canonical });
  const row = await next.manager.findOneByOrFail(StandaloneHomeEntryEntity, {
    kind: 'device',
    entryId: 'installed-camera',
  });
  expect(JSON.parse(row.value)).toMatchObject({
    id: 'installed-camera',
    address: canonical,
    endpoints: [{ id: 'installed-video', mediaId: 'camera.front', address: canonical + ':video' }],
  });
  for (const address of [legacy, canonical, legacy + ':video', canonical + ':video'])
    expect(
      await next.manager.findOneByOrFail(StandaloneHomeEntryEntity, {
        kind: 'device_alias',
        entryId: address,
      }),
    ).toMatchObject({
      value: JSON.stringify({
        canonicalId: address.endsWith(':video') ? 'installed-video' : 'installed-camera',
      }),
    });
  expect(await next.manager.find(HomeKitIdentityEntity)).toEqual(pairing);
  expect(await next.manager.find(RecordingSettingEntity)).toEqual(recording);
  const aliases = await next.manager.find(StandaloneHomeEntryEntity, {
    where: { kind: 'device_alias' },
    order: { entryId: 'ASC' },
  });
  await next.destroy();
  expect(
    await (
      await open(path)
    ).manager.find(StandaloneHomeEntryEntity, {
      where: { kind: 'device_alias' },
      order: { entryId: 'ASC' },
    }),
  ).toEqual(aliases);
});
it('rolls back every migrated row when a persisted namespace is owned by another identity', async () => {
  const { db, path } = await fixture();
  await db.manager.insert(StandaloneHomeEntryEntity, {
    kind: 'device_alias',
    entryId: canonical,
    value: JSON.stringify({ canonicalId: 'other-camera' }),
    updatedAt: 123,
  });
  await db.destroy();
  await expect(openCatalog(path)).rejects.toThrow('camera_address_conflict');
  const raw = new DataSource({
    type: 'better-sqlite3',
    database: path,
    entities: [AddressEntity, PrimaryEntity, IdentityEntity, StandaloneHomeEntryEntity],
    synchronize: false,
    logging: false,
  });
  sources.push(raw);
  await raw.initialize();
  expect(await raw.manager.count(AddressEntity)).toBe(1);
  expect(
    await raw.manager.findOneByOrFail(PrimaryEntity, {
      home: 'house',
      identityId: 'installed-camera',
    }),
  ).toMatchObject({ address: legacy });
  expect(
    JSON.parse(
      (
        await raw.manager.findOneByOrFail(StandaloneHomeEntryEntity, {
          kind: 'device',
          entryId: 'installed-camera',
        })
      ).value,
    ).address,
  ).toBe(legacy);
});
