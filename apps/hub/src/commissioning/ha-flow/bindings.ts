/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HaFlowRuntime } from '@haus/kitsune';
import type { StandaloneHomeService } from '../../home/home.service.js';
import type { HubIntegrationEntryService } from '../entries.js';
import type { HaEntrySyncBindings } from './cluster-sync.js';
import type { HaIntegrationEntities } from './entities.js';

/** Bindings the cluster integration sync uses to reload, unload and command HA-flow entries. */
export function createHaSyncBindings(deps: {
  readonly entries: HubIntegrationEntryService;
  readonly entities: HaIntegrationEntities;
  readonly home?: StandaloneHomeService;
  readonly runtime: () => HaFlowRuntime | undefined;
  readonly syncAllState: () => Promise<void>;
}): HaEntrySyncBindings {
  return {
    reloadEntries: async () => {
      const list = await deps.entries.reload();
      for (const item of list) {
        if (item.state !== 'loaded' || item.reason) deps.entities.invalidateState(item.entry_id);
      }
      return list;
    },
    syncRuntimeState: () => deps.syncAllState(),
    removeEntryFromRuntime: async (entryId) => {
      const runtime = deps.runtime();
      if (!runtime) return;
      const result = await runtime.unloadEntry(entryId);
      if (!result.ok) throw Error('integration_unload_failed');
    },
    executeLocalDeviceCommand: async (endpointId, capability, command, parameters) => {
      if (!deps.home) return undefined;
      const receipt = await deps.home.executeDeviceCommand(
        endpointId,
        capability,
        command,
        parameters,
      );
      return receipt.state;
    },
  };
}
