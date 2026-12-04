/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Like, type EntityManager, type MigrationInterface, type QueryRunner } from 'typeorm';
import { cameraAddressAliases, formatAddress, parseAddress } from '@haus/core/identity';
import { isRecord } from '@haus/core/record';
import { AddressEntity, PrimaryEntity } from '../entities/address.js';
import { StandaloneHomeEntryEntity } from '../standalone/entities.js';

function canonical(address: string): string {
  const parsed = parseAddress(address);
  if (!parsed) throw Error('invalid_camera_address');
  return formatAddress(parsed);
}

/** Adds aliases before selecting new primaries. Durable IDs, media and pairing rows stay intact. */
export class CameraAddress1796285400000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    const manager = runner.manager;
    for (const row of await manager.find(AddressEntity, {
      where: { address: Like('cameras::%') },
    })) {
      const address = canonical(row.address);
      const previous = await manager.findOneBy(AddressEntity, { home: row.home, address });
      if (previous && previous.identityId !== row.identityId)
        throw Error('camera_address_conflict');
      if (!previous) await manager.insert(AddressEntity, { ...row, address });
    }
    for (const row of await manager.find(PrimaryEntity, {
      where: { address: Like('cameras::%') },
    })) {
      const address = canonical(row.address);
      const alias = await manager.findOneBy(AddressEntity, { home: row.home, address });
      if (alias?.identityId !== row.identityId) throw Error('camera_address_not_reserved');
      await manager.update(
        PrimaryEntity,
        { home: row.home, identityId: row.identityId },
        { address },
      );
    }
    for (const row of await manager.find(StandaloneHomeEntryEntity, {
      where: { kind: 'device_alias', entryId: Like('cameras::%') },
    })) {
      const value: unknown = JSON.parse(row.value);
      if (!isRecord(value) || typeof value.canonicalId !== 'string')
        throw Error('invalid_camera_alias');
      await this.aliases(manager, row.entryId, value.canonicalId);
    }
    for (const row of await manager.findBy(StandaloneHomeEntryEntity, { kind: 'device' })) {
      const value: unknown = JSON.parse(row.value);
      if (!isRecord(value)) throw Error('invalid_stored_device');
      const device = { ...value };
      let changed = false;
      if (typeof device.address === 'string' && device.address.startsWith('cameras::')) {
        await this.aliases(manager, device.address, row.entryId);
        device.address = canonical(device.address);
        changed = true;
      }
      if (Array.isArray(device.endpoints)) {
        const endpoints: unknown[] = [];
        for (const endpoint of device.endpoints) {
          if (
            !isRecord(endpoint) ||
            typeof endpoint.address !== 'string' ||
            !endpoint.address.startsWith('cameras::')
          ) {
            endpoints.push(endpoint);
            continue;
          }
          if (typeof endpoint.id !== 'string') throw Error('invalid_stored_camera_endpoint');
          await this.aliases(manager, endpoint.address, endpoint.id);
          changed = true;
          endpoints.push({ ...endpoint, address: canonical(endpoint.address) });
        }
        device.endpoints = endpoints;
      }
      if (changed)
        await manager.update(
          StandaloneHomeEntryEntity,
          { kind: row.kind, entryId: row.entryId },
          { value: JSON.stringify(device) },
        );
    }
  }

  private async aliases(
    manager: EntityManager,
    address: string,
    canonicalId: string,
  ): Promise<void> {
    for (const entryId of cameraAddressAliases(address)) {
      const existing = await manager.findOneBy(StandaloneHomeEntryEntity, {
        kind: 'device_alias',
        entryId,
      });
      if (existing) {
        const value: unknown = JSON.parse(existing.value);
        if (!isRecord(value) || value.canonicalId !== canonicalId)
          throw Error('camera_address_conflict');
      } else {
        await manager.insert(StandaloneHomeEntryEntity, {
          kind: 'device_alias',
          entryId,
          value: JSON.stringify({ canonicalId }),
          updatedAt: Date.now(),
        });
      }
    }
  }

  async down(): Promise<void> {
    throw Error('camera_address_rollback_requires_explicit_backup_restore');
  }
}
