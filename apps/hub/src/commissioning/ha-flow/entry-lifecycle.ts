/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { Logger } from '@nestjs/common';
import type { HaFlowRuntime } from '@haus/kitsune';
import type { HubIntegrationEntryService } from '../entries.js';
import type { PersistedIntegrationEntry } from '../entries.js';
import type { EncryptedHaSecretsStore } from './helpers.js';
import type { HaIntegrationEntities } from './entities.js';
import type { HaClusterIntegrationSync } from './cluster-sync.js';
import type { HaFlowRuntimeMaintenance } from './runtime-maintenance.js';

export class HaFlowEntryLifecycle {
  private stateSyncTimer?: NodeJS.Timeout;

  constructor(
    private readonly options: {
      readonly entries: HubIntegrationEntryService;
      readonly secrets: EncryptedHaSecretsStore;
      readonly entities: HaIntegrationEntities;
      readonly cluster: HaClusterIntegrationSync;
      readonly maintenance: HaFlowRuntimeMaintenance;
      readonly getRuntime: () => HaFlowRuntime | undefined;
      readonly hasBridge: () => boolean;
      readonly syncAllState: () => Promise<void>;
      readonly logger: Logger;
    },
  ) {}

  register(): void {
    this.options.entries.setHaFlowHooks({
      onEntryPersisted: (entry, rawData, rawOptions) =>
        this.persistEntry(entry, rawData, rawOptions),
      onEntryRemoved: (entryId) => this.removeEntry(entryId),
      onEntryUpdated: async (entry) => {
        this.options.cluster.scheduleSync('config', `ha:${entry.entry_id}`);
        if (this.options.hasBridge()) await this.options.syncAllState();
      },
      onEntryReloaded: (entry) => this.reloadEntry(entry),
      getRuntimeEntryPayload: (entryId) => this.options.secrets.getEntryPayload(entryId),
    });
  }

  dispose(): void {
    this.cancelPendingSync();
  }

  cancelPendingSync(): void {
    clearTimeout(this.stateSyncTimer);
    this.stateSyncTimer = undefined;
  }

  private async persistEntry(
    entry: PersistedIntegrationEntry,
    rawData?: Readonly<Record<string, unknown>>,
    rawOptions?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (entry.domain === 'tuya' || entry.source === 'app') return;
    const previous = await this.options.secrets.getEntryPayload(entry.entry_id);
    await this.options.secrets.saveEntryPayload(
      entry.entry_id,
      rawData ? { ...previous?.data, ...rawData } : (previous?.data ?? entry.data),
      rawOptions ? { ...previous?.options, ...rawOptions } : (previous?.options ?? entry.options),
    );
    this.options.entities.forceRetryEntry(entry.entry_id);
    this.options.cluster.scheduleSync('credential', `ha:${entry.entry_id}`);
    this.stateSyncTimer ??= setTimeout(() => {
      this.stateSyncTimer = undefined;
      void this.options
        .syncAllState()
        .catch(() => this.options.logger.warn('Integration state synchronization unavailable.'));
    }, 100);
    this.stateSyncTimer.unref();
  }

  private async removeEntry(entryId: string): Promise<void> {
    await this.options.secrets.deleteEntryPayload(entryId);
    this.options.cluster.scheduleSync('config', `ha:${entryId}`);
    await this.options.maintenance.runWhenAvailable(async () => {
      await this.options
        .getRuntime()
        ?.removeEntry(entryId)
        .catch(() => undefined);
    });
  }

  private async reloadEntry(entry: PersistedIntegrationEntry): Promise<void> {
    this.options.entities.forceRetryEntry(entry.entry_id);
    await this.options.maintenance.runWhenAvailable(async () => {
      await this.options
        .getRuntime()
        ?.unloadEntry(entry.entry_id)
        .catch(() => undefined);
    });
    if (this.options.hasBridge()) await this.options.syncAllState();
  }
}
