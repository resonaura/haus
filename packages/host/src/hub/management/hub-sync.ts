/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CapabilityNegotiator } from '@haus/core/capabilities';
import {
  parseSyncCursor,
  SyncEngine,
  type SyncReplica,
  type SyncReplicaStore,
} from '@haus/core/sync';
import { isRecord } from '../types.js';

/** GET a Hub path and return parsed JSON; transport errors carry the HTTP `status` when known. */
export type HubSyncGet = (path: string) => Promise<unknown>;

interface StreamHead {
  readonly stream: string;
  readonly nodeId: string;
  readonly epoch: number;
  readonly head: number;
}

/** One poll against a sync-capable Hub. */
export interface HubSyncTick {
  /** Every endpoint's current state from the `state` replica, shaped like `/api/states`. */
  readonly states: { readonly states: Record<string, Record<string, unknown>> };
  /** The config journal moved since the last committed tick (always true on the first). */
  readonly configChanged: boolean;
  readonly configRevision?: string;
  /** Records the config head as seen; call only after the registry refresh it triggered applied. */
  commit(): void;
}

import { readEmbeddedConfigRevision } from '@haus/core/hub';

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && Reflect.get(error, 'status') === 404;

function parseHeads(value: unknown): StreamHead[] {
  const streams = isRecord(value) && Array.isArray(value.streams) ? value.streams : undefined;
  if (!streams) throw new Error('invalid_sync_heads');
  return streams.flatMap((item): StreamHead[] =>
    isRecord(item) &&
    typeof item.stream === 'string' &&
    typeof item.nodeId === 'string' &&
    Number.isSafeInteger(item.epoch) &&
    Number.isSafeInteger(item.head)
      ? [
          {
            stream: item.stream,
            nodeId: item.nodeId,
            epoch: Number(item.epoch),
            head: Number(item.head),
          },
        ]
      : [],
  );
}

function statesOf(replica: SyncReplica): Record<string, Record<string, unknown>> {
  const states: Record<string, Record<string, unknown>> = {};
  for (const [id, record] of replica.records)
    if (!record.deleted && isRecord(record.value) && isRecord(record.value.state))
      states[id] = record.value.state;
  return states;
}

/**
 * Desktop and Web follower of the Hub's sync journals (Phase 78 §27). A poll costs one small
 * `/api/sync/heads` read; endpoint states are fetched as deltas only when the `state` head moved,
 * and a moved `config` head tells the caller to refresh the registry at once instead of waiting
 * for its staleness timer. Against a Hub without the sync protocol (404) it stands aside and the
 * caller keeps the REST reads. The device registry itself still comes from REST: its view adds
 * room-derived addresses that the journal does not carry.
 */
export interface HubStateSyncOptions {
  readonly store?: SyncReplicaStore;
  readonly capabilities?: CapabilityNegotiator;
}

export class HubStateSync {
  private mode: 'unknown' | 'sync' | 'legacy' = 'unknown';
  private readonly engine: SyncEngine;
  private readonly capabilities?: CapabilityNegotiator;
  private configKey?: string;
  private restored = false;

  constructor(
    private readonly get: HubSyncGet,
    options?: HubStateSyncOptions,
  ) {
    this.engine = new SyncEngine({ get, store: options?.store });
    this.capabilities = options?.capabilities;
  }

  async restore(): Promise<void> {
    if (this.restored) return;
    this.restored = true;
    await Promise.all([
      this.engine.restore(['config', 'state', 'history']),
      this.capabilities?.restore(),
    ]);
  }

  get active(): boolean {
    return this.mode === 'sync';
  }

  /** Undefined when this Hub (or this tick) has no state stream: use `/api/states`. */
  async tick(): Promise<HubSyncTick | undefined> {
    if (this.mode === 'legacy') return undefined;
    await this.restore();
    let heads: StreamHead[];
    let configRevision: string | undefined;
    try {
      const payload = await this.get('/api/sync/heads');
      heads = parseHeads(payload);
      configRevision = readEmbeddedConfigRevision(payload);
    } catch (error) {
      if (this.mode !== 'unknown' || !isMissing(error)) throw error;
      this.mode = 'legacy';
      return undefined;
    }
    this.mode = 'sync';
    const state = heads.find((head) => head.stream === 'state');
    if (!state) return undefined;
    if (!this.holds(state)) await this.engine.pull('state');
    const config = heads.find((head) => head.stream === 'config');
    const key = config ? `${config.nodeId}.${config.epoch}.${config.head}` : 'none';
    const configChanged = key !== this.configKey;
    if (configChanged) void this.capabilities?.refresh().catch(() => undefined);
    return {
      states: { states: statesOf(this.engine.replica('state')) },
      configChanged,
      configRevision,
      commit: () => {
        this.configKey = key;
      },
    };
  }

  private holds(head: StreamHead): boolean {
    const cursor = parseSyncCursor(this.engine.replica('state').cursor);
    return (
      cursor !== undefined &&
      cursor.nodeId === head.nodeId &&
      cursor.epoch === head.epoch &&
      cursor.seq === head.head
    );
  }
}
