/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { join } from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type {
  SyncAck,
  SyncChangesQuery,
  SyncChangesResponse,
  SyncSnapshotPage,
  SyncSnapshotQuery,
} from '@haus/core/sync';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService, LiveSyncHead } from '../live/types.js';
import { HUB_DATA_DIRECTORY } from '../platform/data.js';
import { CATALOG_TRANSACTIONS } from '../storage/storage.module.js';
import type { Transactions } from '../storage/transactions.js';
import { ConfigJournal } from './config.js';
import { HistoryJournal, type HistoryAckResult, type HistoryEventInput } from './history.js';
import { ServedWatermark, syncNodeId } from './origin.js';
import { LiveStateJournal } from './state.js';

interface IdentitySource {
  getIdentity(): { readonly hubId: string };
}

export class SyncStreamUnavailable extends Error {
  constructor(readonly stream: string) {
    super('sync_stream_unavailable');
  }
}

const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const HEADS_DEBOUNCE_MS = 100;

/**
 * Haus Sync Protocol origin for this Hub (Phase 78 §25): the durable `config` stream, the
 * per-boot `state` stream, and live head notices so clients fetch changes instead of polling.
 * The `history` stream is not served yet and answers `sync_stream_unavailable`.
 */
@Injectable()
export class SyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('SyncService');
  private readonly config: ConfigJournal;
  private readonly state?: LiveStateJournal;
  private readonly history: HistoryJournal;
  private pruneTimer?: NodeJS.Timeout;
  private headsTimer?: NodeJS.Timeout;
  private stopCommits?: () => void;
  private lastHeads = '';

  constructor(
    @Inject(CATALOG_TRANSACTIONS) private readonly transactions: Transactions,
    @Inject(HUB_AUTH_SERVICE) identity: IdentitySource,
    @Optional() @Inject(STANDALONE_HOME_SERVICE) home?: StandaloneHomeService,
    @Optional() @Inject(LIVE_SERVICE) private readonly live?: LiveService,
    @Optional() @Inject(HUB_DATA_DIRECTORY) dataDir?: string,
  ) {
    const nodeId = syncNodeId(identity.getIdentity().hubId);
    const mark = new ServedWatermark(dataDir ? join(dataDir, 'sync-origin.json') : undefined);
    this.config = new ConfigJournal(transactions, nodeId, mark);
    this.history = new HistoryJournal(nodeId);
    if (home)
      this.state = new LiveStateJournal(
        {
          getHomeRevision: () => home.network.getHomeRevision(),
          getStateChanges: (since, limit) => home.network.getStateChanges(since, limit),
          endpointIds: () =>
            home.listDevices().flatMap((device) => device.endpoints.map((item) => item.id)),
          endpointState: (id) => home.getEndpointState(id),
        },
        nodeId,
      );
  }

  async onModuleInit(): Promise<void> {
    const journal = await this.config.open();
    this.logger.log(`config journal epoch ${journal.epoch} at ${journal.head}`);
    await this.prune();
    this.pruneTimer = setInterval(() => void this.prune(), PRUNE_INTERVAL_MS);
    this.pruneTimer.unref();
    this.stopCommits = this.transactions.onCommit(() => this.scheduleHeads());
  }

  onModuleDestroy(): void {
    this.stopCommits?.();
    clearInterval(this.pruneTimer);
    clearTimeout(this.headsTimer);
  }

  changes(query: SyncChangesQuery): Promise<SyncChangesResponse> | SyncChangesResponse {
    if (query.stream === 'config') return this.config.changes(query);
    if (query.stream === 'state' && this.state) return this.state.changes(query);
    if (query.stream === 'history') return this.history.changes(query);
    throw new SyncStreamUnavailable(query.stream);
  }

  snapshot(query: SyncSnapshotQuery): Promise<SyncSnapshotPage> | SyncSnapshotPage {
    if (query.stream === 'config')
      return this.config.snapshot(query.after, query.limit, query.kinds);
    if (query.stream === 'state' && this.state)
      return this.state.snapshot(query.after, query.limit);
    if (query.stream === 'history')
      return this.history.snapshot(query.after, query.limit, query.kinds);
    throw new SyncStreamUnavailable(query.stream);
  }

  recordHistoryEvent(event: HistoryEventInput): void {
    this.history.append(event);
  }

  ack(ack: SyncAck): HistoryAckResult {
    return this.history.ack(ack);
  }

  async heads(): Promise<LiveSyncHead[]> {
    const { floor: _floor, ...config } = await this.config.head();
    const heads: LiveSyncHead[] = [config];
    if (this.state) {
      const { floor: _stateFloor, ...state } = this.state.head();
      heads.push(state);
    }
    const hist = this.history.head();
    heads.push({ stream: hist.stream, nodeId: hist.nodeId, epoch: hist.epoch, head: hist.head });
    return heads;
  }

  private async prune(): Promise<void> {
    try {
      const removed = await this.config.prune();
      if (removed > 0) this.logger.log(`pruned ${removed} expired config delete markers`);
    } catch (error) {
      if (error instanceof Error && error.message === 'storage_closed') return;
      this.logger.warn(`config journal prune failed: ${String(error)}`);
    }
  }

  /** Coalesces commits into one `sync` live notice carrying the current heads. */
  private scheduleHeads(): void {
    if (!this.live || this.headsTimer) return;
    this.headsTimer = setTimeout(() => {
      this.headsTimer = undefined;
      void this.publishHeads();
    }, HEADS_DEBOUNCE_MS);
    this.headsTimer.unref();
  }

  private async publishHeads(): Promise<void> {
    try {
      const heads = await this.heads();
      const key = JSON.stringify(heads.filter((head) => head.stream === 'config'));
      if (key === this.lastHeads) return;
      this.lastHeads = key;
      this.live?.publish('sync', { syncHeads: heads });
    } catch (error) {
      if (error instanceof Error && error.message === 'storage_closed') return;
      this.logger.warn(`sync head notice failed: ${String(error)}`);
    }
  }
}
