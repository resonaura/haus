/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { DataSource, type DataSourceOptions } from 'typeorm';
import { IdentityEntity, AliasEntity } from './entities/identity.js';
import { AddressEntity, PrimaryEntity } from './entities/address.js';
import { LockEntity } from './entities/lock.js';
import { Identity1793793227000 } from './migrations/identity.js';
import { Control1793798000000 } from './migrations/control.js';
import { StorageSnake1793951000000 } from './migrations/snake.js';
import { SessionEntity } from './entities/session.js';
import { ReceiptEntity } from './entities/receipt.js';
import {
  ClusterLocationEntity,
  ClusterMediaEntity,
  ClusterNodeEntity,
  BackupEntity,
  BackupRetryEntity,
  HomeKitIdentityEntity,
  SharedConfigEntity,
} from './entities/domains.js';
import { haEntities } from './ha/entities.js';
import { HaCatalog1793959000000 } from './ha/migration.js';
import { storageVersion } from './version.js';
import { HubDomains1793954000000 } from './migrations/domains.js';
import { BackupCatalog1793955000000 } from './migrations/backups.js';
import { ServicePolicy1793956000000 } from './policy/migration.js';
import { KitsunePluginEntity, ServicePolicyEntity } from './policy/entities.js';
import { PreparationAttemptEntity } from './retention/entities.js';
import { Retention1793958000000 } from './retention/migration.js';
import {
  CameraAvailabilityEntity,
  EventArchiveEntity,
  EventArchiveLocationEntity,
  EventArchiveStateEntity,
  RecordingEventEntity,
  RecordingMigrationEntity,
  RecordingSettingEntity,
} from './events/entities.js';
import { Recording1793953000000 } from './events/migration.js';
import { cameraEntities } from './cameras/entities.js';
import { CameraCatalog1793957000000 } from './cameras/migration.js';
import { standaloneEntities } from './standalone/entities.js';
import { StandaloneCatalog1793960000000 } from './standalone/migration.js';
import { createMqttRetainedEntity, MqttRetainedEntity } from './mqtt/entities.js';
import { MqttRetention1794220000000 } from './mqtt/migration.js';
import { MqttClaims1794239000000 } from './mqtt/claims.js';
import { clusterEntities } from './cluster/entities.js';
import { ClusterCoordination1794700000000 } from './cluster/migration.js';
import { StorageIndexes1794690000000 } from './migrations/pg-indexes.js';
import { CameraAddress1796285400000 } from './migrations/camera-address.js';
import { HaRuntimeUpdateEntity } from './updates/ha-runtime-entities.js';
import { HaRuntimeUpdates1796400000000 } from './updates/ha-runtime-migration.js';
import { activityIntelligenceEntities } from './activity/entities.js';
import { ActivityIntelligence1796500000000 } from './activity/migration.js';
import { syncEntities } from './sync/entities.js';
import { SyncJournal1797100000000 } from './sync/migration.js';
import { configurePgTypeParsers, createPostgresPoolExtra, isPostgresUrl } from './dialect.js';

export async function openCatalog(database: string): Promise<DataSource> {
  const isPg = isPostgresUrl(database);
  if (isPg) configurePgTypeParsers();

  const entities = [
    IdentityEntity,
    AliasEntity,
    AddressEntity,
    PrimaryEntity,
    LockEntity,
    SessionEntity,
    ReceiptEntity,
    SharedConfigEntity,
    ClusterNodeEntity,
    ClusterLocationEntity,
    ClusterMediaEntity,
    BackupEntity,
    BackupRetryEntity,
    HomeKitIdentityEntity,
    ServicePolicyEntity,
    KitsunePluginEntity,
    PreparationAttemptEntity,
    RecordingSettingEntity,
    RecordingEventEntity,
    CameraAvailabilityEntity,
    EventArchiveEntity,
    EventArchiveLocationEntity,
    EventArchiveStateEntity,
    RecordingMigrationEntity,
    ...cameraEntities,
    ...haEntities,
    ...standaloneEntities,
    ...clusterEntities,
    isPg ? createMqttRetainedEntity(true) : MqttRetainedEntity,
    HaRuntimeUpdateEntity,
    ...activityIntelligenceEntities,
    ...syncEntities,
  ];
  const migrations = [
    Identity1793793227000,
    Control1793798000000,
    StorageSnake1793951000000,
    Recording1793953000000,
    HubDomains1793954000000,
    BackupCatalog1793955000000,
    ServicePolicy1793956000000,
    CameraCatalog1793957000000,
    Retention1793958000000,
    HaCatalog1793959000000,
    StandaloneCatalog1793960000000,
    MqttRetention1794220000000,
    MqttClaims1794239000000,
    StorageIndexes1794690000000,
    ClusterCoordination1794700000000,
    CameraAddress1796285400000,
    HaRuntimeUpdates1796400000000,
    ActivityIntelligence1796500000000,
    SyncJournal1797100000000,
  ];

  const options: DataSourceOptions = isPg
    ? {
        type: 'postgres',
        url: database,
        synchronize: false,
        logging: false,
        migrationsRun: false,
        migrationsTableName: 'haus_platform_migrations',
        extra: createPostgresPoolExtra('catalog'),
        entities,
        migrations,
      }
    : {
        type: 'better-sqlite3',
        database,
        enableWAL: true,
        timeout: 5000,
        synchronize: false,
        logging: false,
        migrationsRun: false,
        migrationsTableName: 'haus_platform_migrations',
        entities,
        migrations,
      };

  const source = new DataSource(options);
  await source.initialize();
  try {
    if (!isPg) {
      await source.query('PRAGMA synchronous = NORMAL');
      await source.query('PRAGMA temp_store = MEMORY');
      await source.query('PRAGMA cache_size = -16000');
      await source.query('PRAGMA wal_autocheckpoint = 1000');
    }
    const runner = source.createQueryRunner();
    try {
      if ((await runner.hasTable('haus-vault-lock')) || (await runner.hasTable('haus_vault_lock')))
        throw Error('catalog_requires_separate_database');
      const oldMigrationLedger = await runner.hasTable('haus-platform-migrations');
      const migrationLedger = await runner.hasTable('haus_platform_migrations');
      if (oldMigrationLedger && migrationLedger) throw Error('storage_migration_ledger_conflict');
      if (oldMigrationLedger)
        await runner.renameTable('haus-platform-migrations', 'haus_platform_migrations');
    } finally {
      await runner.release();
    }
    await source.runMigrations({ transaction: 'all' });
    if ((await source.manager.findOneBy(LockEntity, { id: 1 }))?.version !== storageVersion)
      throw Error('unsupported_platform_storage_version');
    return source;
  } catch (error) {
    await source.destroy();
    throw error;
  }
}
