/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HaFlowRuntime } from '@haus/kitsune';
import type { Logger } from '@nestjs/common';
import type { StandaloneHomeService } from '../../home/home.service.js';
import type { HubIntegrationEntryService } from '../entries.js';
import { HaClusterIntegrationSync, type HaEntrySyncBindings } from './cluster-sync.js';
import type { HaIntegrationEntities } from './entities.js';
import type { HaEntryImporter } from './entry-importer.js';
import { buildHaSyncEntries, collectHaAreaNames } from './runtime-operations.js';
import { EncryptedHaSecretsStore, resolveFrontendBase } from './helpers.js';

export async function syncHaFlowState(options: {
  readonly runtime?: HaFlowRuntime;
  readonly destroyed: boolean;
  readonly skipEntitySync?: boolean;
  readonly entries: HubIntegrationEntryService;
  readonly secrets: EncryptedHaSecretsStore;
  readonly cluster: HaClusterIntegrationSync;
  readonly bindings: HaEntrySyncBindings;
  readonly home?: StandaloneHomeService;
  readonly importer: HaEntryImporter;
  readonly entities: HaIntegrationEntities;
  readonly logger: Logger;
}): Promise<void> {
  const { runtime, destroyed, entries, secrets, cluster, bindings, importer, entities, logger } =
    options;
  if (!runtime || destroyed) return;
  await entries.ensureLoaded();
  await secrets.ensureLoaded();

  const persistedEntries = await entries.listEntries();
  const activeEntries = await cluster.ensureEntryWorkloads(persistedEntries, bindings, {
    deferRuntimeSync: true,
  });
  for (const item of activeEntries) {
    if (item.state !== 'loaded' || item.reason) entities.invalidateState(item.entry_id);
  }
  const haEntries = await buildHaSyncEntries(activeEntries, secrets);
  await runtime.syncState({
    entries: haEntries,
    areas: collectHaAreaNames(options.home?.listDevices() ?? []),
    applicationCredentials: await secrets.getCredentialsForHaSync(),
    frontendBase: resolveFrontendBase(),
  });
  if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
    const restoreIssues = await importer.restoreRegistries(runtime, haEntries);
    for (const issue of restoreIssues) {
      logger.warn(
        `Skipped restoring the ${issue.domain} HA registry (${issue.code}); other integrations remain available.`,
      );
    }
  }
  if (!options.skipEntitySync && !process.env.VITEST && process.env.NODE_ENV !== 'test') {
    entities.sync(runtime, haEntries);
  }
}
