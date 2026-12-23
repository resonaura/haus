/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CloudActionOutcome } from '../cloud.js';
import type { GoveeMigrationAmbiguity, GoveeMigrationCheckpoint } from './migration.js';
import type { GoveeCommand, GoveeTransportKind } from './protocol.js';

export interface GoveeLanDiscoveryEvent {
  readonly ip: string;
  readonly device: string;
  readonly sku: string;
  readonly bleVersionHard?: string;
  readonly wifiVersionHard?: string;
}

export interface GoveeLanPort {
  start(): Promise<void>;
  stop(): Promise<void>;
  scan(): Promise<readonly GoveeLanDiscoveryEvent[]>;
  sendCommand(ip: string, payload: Record<string, unknown>): Promise<boolean>;
  queryStatus?(ip: string): Promise<Record<string, unknown> | undefined>;
}

export interface GoveeCloudDeviceRecord {
  readonly device: string;
  readonly sku: string;
  readonly deviceName?: string;
  readonly capabilities?: ReadonlyArray<Record<string, unknown>>;
}

export interface GoveeBlePort {
  sendCommand(mac: string, sku: string, command: GoveeCommand): Promise<boolean>;
}

export interface GoveeCommandResult {
  readonly ok: boolean;
  readonly outcome?: CloudActionOutcome;
  readonly transportUsed?: GoveeTransportKind;
  readonly requiresInternet: boolean;
  readonly deduped?: boolean;
  readonly retryAfterMs?: number;
  readonly error?: string;
}

export interface GoveeMigrationReport {
  readonly migratedCount: number;
  readonly deduplicatedCount: number;
  readonly skippedCount?: number;
  readonly aliases: ReadonlyArray<{ readonly legacyId: string; readonly canonicalId: string }>;
  readonly preservedRooms: Readonly<Record<string, string>>;
  readonly preservedNames?: Readonly<Record<string, string>>;
  readonly preservedFavorites?: ReadonlyArray<string>;
  readonly ambiguous?: ReadonlyArray<GoveeMigrationAmbiguity>;
  readonly checkpoint?: GoveeMigrationCheckpoint;
}

export interface HausGoveeCoreOptions {
  readonly allowBle?: boolean;
  readonly allowInsecureLoopback?: boolean;
  readonly apiKey?: string;
  readonly cloudBaseUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly lan?: GoveeLanPort;
  readonly ble?: GoveeBlePort;
  readonly dailyCloudQuota?: number;
  readonly minCloudCommandGapMs?: number;
  readonly sleepFn?: (ms: number) => Promise<void>;
}
