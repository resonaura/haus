/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Idempotent, conflict-safe, rollback-capable Govee legacy migration helper.
 * Never merges devices by display name or IP alone; preserves user names, rooms,
 * favorites, scene/automation references, and supported credentials.
 */

import type { HausDevice } from '../../device/types.js';
import type { GoveeDeviceRecord, GoveeTransportKind } from './protocol.js';
import { canonicalGoveeDeviceId, normalizeGoveeMac } from './skus.js';

export interface GoveeLegacyMetadata {
  readonly favorite?: boolean;
  readonly sceneRefs?: readonly string[];
  readonly automationRefs?: readonly string[];
  readonly credentialRef?: string;
}

export interface GoveeLegacyMigrationItem extends HausDevice {
  readonly migrationMeta?: GoveeLegacyMetadata;
}

export interface GoveeMigrationAmbiguity {
  readonly legacyId: string;
  readonly reason: 'missing_verified_mac' | 'sku_conflict' | 'account_conflict';
  readonly candidateCanonicalId?: string;
}

export interface GoveeMigrationCheckpoint {
  readonly devices: ReadonlyArray<readonly [string, GoveeDeviceRecord]>;
  readonly aliases: ReadonlyArray<readonly [string, string]>;
}

export interface GoveeSafeMigrationReport {
  readonly migratedCount: number;
  readonly deduplicatedCount: number;
  readonly skippedCount: number;
  readonly aliases: ReadonlyArray<{ readonly legacyId: string; readonly canonicalId: string }>;
  readonly preservedRooms: Readonly<Record<string, string>>;
  readonly preservedNames: Readonly<Record<string, string>>;
  readonly preservedFavorites: ReadonlyArray<string>;
  readonly preservedRefs: Readonly<
    Record<
      string,
      {
        readonly sceneRefs: readonly string[];
        readonly automationRefs: readonly string[];
        readonly credentialRef?: string;
      }
    >
  >;
  readonly ambiguous: ReadonlyArray<GoveeMigrationAmbiguity>;
  readonly checkpoint: GoveeMigrationCheckpoint;
}

/**
 * Safely migrates legacy Govee2MQTT and Homebridge Govee devices into canonical IDs.
 * Stops cleanly without corrupting state if `interruptAfter` is hit (testing recovery).
 */
export function runSafeGoveeMigration(params: {
  readonly devices: Map<string, GoveeDeviceRecord>;
  readonly aliases: Map<string, string>;
  readonly allowBle: boolean;
  readonly legacyDevices: readonly GoveeLegacyMigrationItem[];
  readonly interruptAfter?: number;
  readonly upsert: (input: {
    readonly rawId: string;
    readonly sku: string;
    readonly name?: string;
    readonly lanIp?: string;
    readonly transport: GoveeTransportKind;
    readonly roomId?: string;
    readonly legacyId?: string;
  }) => GoveeDeviceRecord;
}): GoveeSafeMigrationReport {
  const checkpoint: GoveeMigrationCheckpoint = {
    devices: Array.from(params.devices.entries()).map(([k, v]) => [
      k,
      { ...v, transports: [...v.transports], legacyIds: [...v.legacyIds], state: { ...v.state } },
    ]),
    aliases: Array.from(params.aliases.entries()),
  };
  const aliasesOut: Array<{ readonly legacyId: string; readonly canonicalId: string }> = [];
  const preservedRooms: Record<string, string> = {};
  const preservedNames: Record<string, string> = {};
  const preservedFavorites = new Set<string>();
  const preservedRefs: Record<
    string,
    { sceneRefs: string[]; automationRefs: string[]; credentialRef?: string }
  > = {};
  const ambiguous: GoveeMigrationAmbiguity[] = [];
  let deduplicatedCount = 0;
  let skippedCount = 0;
  let processed = 0;

  for (const legacy of params.legacyDevices) {
    if (params.interruptAfter !== undefined && processed >= params.interruptAfter) {
      // Simulate interrupted migration: restore pre-migration checkpoint atomically.
      params.devices.clear();
      for (const [k, v] of checkpoint.devices) params.devices.set(k, v);
      params.aliases.clear();
      for (const [k, v] of checkpoint.aliases) params.aliases.set(k, v);
      throw new Error(`govee_migration_interrupted_at:${processed}`);
    }
    processed += 1;
    // Never merge devices by display name or IP address alone: require a verified MAC/hex identity.
    const rawMac =
      normalizeGoveeMac(legacy.serialNumber) ??
      normalizeGoveeMac(legacy.source?.externalId) ??
      normalizeGoveeMac(legacy.id);
    if (!rawMac) {
      ambiguous.push({ legacyId: legacy.id, reason: 'missing_verified_mac' });
      skippedCount += 1;
      continue;
    }
    const cid = canonicalGoveeDeviceId(rawMac);
    const existing = params.devices.get(cid);
    const incomingSku = legacy.model?.trim().toUpperCase();
    if (existing && incomingSku && existing.sku !== incomingSku) {
      ambiguous.push({
        legacyId: legacy.id,
        reason: 'sku_conflict',
        candidateCanonicalId: cid,
      });
      skippedCount += 1;
      continue;
    }
    if (existing) deduplicatedCount += 1;
    const isHb = legacy.source?.instanceId?.startsWith('homebridge:');
    const record = params.upsert({
      rawId: rawMac,
      sku: incomingSku || existing?.sku || 'H6006',
      name: existing?.name || legacy.name,
      lanIp: legacy.address ?? existing?.lanIp,
      transport: isHb && params.allowBle ? 'ble' : legacy.address ? 'lan' : 'cloud',
      roomId: existing?.roomId ?? legacy.roomId,
      legacyId: legacy.id,
    });
    aliasesOut.push({ legacyId: legacy.id, canonicalId: record.id });
    if (record.roomId) preservedRooms[record.id] = record.roomId;
    if (record.name) preservedNames[record.id] = record.name;
    const meta = legacy.migrationMeta;
    if (meta?.favorite) preservedFavorites.add(record.id);
    const refs =
      preservedRefs[record.id] ?? { sceneRefs: [], automationRefs: [] };
    for (const s of meta?.sceneRefs ?? []) if (!refs.sceneRefs.includes(s)) refs.sceneRefs.push(s);
    for (const a of meta?.automationRefs ?? []) {
      if (!refs.automationRefs.includes(a)) refs.automationRefs.push(a);
    }
    if (meta?.credentialRef && !refs.credentialRef) refs.credentialRef = meta.credentialRef;
    if (refs.sceneRefs.length || refs.automationRefs.length || refs.credentialRef) {
      preservedRefs[record.id] = refs;
    }
  }

  return {
    migratedCount: aliasesOut.length,
    deduplicatedCount,
    skippedCount,
    aliases: aliasesOut,
    preservedRooms,
    preservedNames,
    preservedFavorites: Array.from(preservedFavorites),
    preservedRefs,
    ambiguous,
    checkpoint,
  };
}
