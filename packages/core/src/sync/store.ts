/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { SyncGap, SyncStream } from './contract.js';
import type { SyncReplicaStore } from './engine.js';
import { emptySyncReplica, type SyncReplica, type SyncReplicaRecord } from './replica.js';

export interface KeyValuePersistence {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

interface SerializedReplica {
  readonly v: 1;
  readonly cursor?: string;
  readonly records: ReadonlyArray<readonly [string, SyncReplicaRecord]>;
  readonly gaps: readonly SyncGap[];
  readonly savedAtMs: number;
}

/**
 * Durable SyncReplicaStore backed by any key-value store (Mobile MMKV/AsyncStorage, Desktop
 * JSON/SQLite file, Web localStorage/IndexedDB). Survives app restarts, rejects corrupt payloads
 * cleanly by returning undefined (triggering a clean snapshot resync), and records `savedAtMs`
 * for offline staleness indication (§19).
 */
export class KvSyncReplicaStore implements SyncReplicaStore {
  private readonly savedAt = new Map<SyncStream, number>();

  constructor(
    private readonly kv: KeyValuePersistence,
    private readonly prefix = 'haus.sync.v1',
    private readonly now: () => number = Date.now,
  ) {}

  private key(stream: SyncStream): string {
    return `${this.prefix}:${stream}`;
  }

  lastSavedAt(stream: SyncStream): number | undefined {
    return this.savedAt.get(stream);
  }

  async load(stream: SyncStream): Promise<SyncReplica | undefined> {
    const raw = await this.kv.getItem(this.key(stream));
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as Partial<SerializedReplica>;
      if (parsed.v !== 1 || !Array.isArray(parsed.records) || !Array.isArray(parsed.gaps)) {
        return undefined;
      }
      const records = new Map<string, SyncReplicaRecord>();
      for (const entry of parsed.records) {
        if (
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          entry[1] &&
          typeof entry[1] === 'object'
        ) {
          records.set(entry[0], entry[1]);
        }
      }
      if (typeof parsed.savedAtMs === 'number') this.savedAt.set(stream, parsed.savedAtMs);
      return {
        ...emptySyncReplica(),
        cursor: typeof parsed.cursor === 'string' ? parsed.cursor : undefined,
        records,
        gaps: parsed.gaps,
      };
    } catch {
      return undefined;
    }
  }

  async save(stream: SyncStream, replica: SyncReplica): Promise<void> {
    const savedAtMs = this.now();
    const payload: SerializedReplica = {
      v: 1,
      ...(replica.cursor !== undefined ? { cursor: replica.cursor } : {}),
      records: [...replica.records.entries()],
      gaps: replica.gaps,
      savedAtMs,
    };
    await this.kv.setItem(this.key(stream), JSON.stringify(payload));
    this.savedAt.set(stream, savedAtMs);
  }

  async clear(stream: SyncStream): Promise<void> {
    await this.kv.removeItem(this.key(stream));
    this.savedAt.delete(stream);
  }
}
