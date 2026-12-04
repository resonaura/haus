/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HacsRuntimeHooks } from '@haus/kitsune';
import type { HaFlowBridgeService } from '../ha-flow/bridge.service.js';
import type { HubIntegrationEntryService } from '../entries.js';
import type { CommissioningService } from '../service.js';

export function buildHacsRuntimeHooks(options: {
  readonly custom: Partial<HacsRuntimeHooks>;
  readonly commissioning: CommissioningService;
  readonly entries: HubIntegrationEntryService;
  readonly bridge?: HaFlowBridgeService;
}): HacsRuntimeHooks {
  const { custom, commissioning, entries, bridge } = options;
  return {
    getRuntimeHaVersion: () => custom.getRuntimeHaVersion?.() ?? commissioning.catalog.getVersion(),
    getAffectedEntries: async (domain) => {
      if (custom.getAffectedEntries) return custom.getAffectedEntries(domain);
      return (await entries.listEntries())
        .filter((entry) => entry.domain === domain)
        .map((entry) => entry.entry_id);
    },
    captureEntryCheckpoint: async (domain) => {
      if (custom.captureEntryCheckpoint) return custom.captureEntryCheckpoint(domain);
      return (await entries.listEntries())
        .filter((entry) => entry.domain === domain)
        .map((entry) => ({
          entryId: entry.entry_id,
          domain: entry.domain,
          version: entry.version ?? '0.0.0',
        }));
    },
    restoreEntryCheckpoint: async (domain, checkpoints) => {
      if (custom.restoreEntryCheckpoint) {
        await custom.restoreEntryCheckpoint(domain, checkpoints);
        return;
      }
      const previousVersion = checkpoints[0]?.version;
      if (previousVersion) await entries.setDomainVersion(domain, previousVersion);
    },
    beforeActivate: custom.beforeActivate,
    prepareRequirements: custom.prepareRequirements,
    verifyActivation: async (domain, version, affectedEntries) => {
      if (custom.verifyActivation) return custom.verifyActivation(domain, version, affectedEntries);
      let reauthRequired = false;
      for (const entryId of affectedEntries) {
        const reloaded = await entries.reloadEntry(entryId);
        const state = reloaded.entry?.state;
        if (state === 'setup_error' || state === 'failed_unload') {
          return {
            ok: false,
            reason: reloaded.entry?.reason ?? `entry_reload_failed:${entryId}`,
          };
        }
        if (reloaded.entry?.reason?.toLowerCase().includes('reauth')) reauthRequired = true;
      }
      return { ok: true, ...(reauthRequired ? { reauthRequired: true } : {}) };
    },
    fenceCandidate: custom.fenceCandidate,
    verifyRestoredRuntime: async (domain, version, affectedEntries) => {
      if (custom.verifyRestoredRuntime) {
        await custom.verifyRestoredRuntime(domain, version, affectedEntries);
        return;
      }
      for (const entryId of affectedEntries)
        await entries.reloadEntry(entryId).catch(() => undefined);
    },
    onInstalled: async (domain, version) => {
      await entries.setDomainVersion(domain, version);
      await bridge?.reloadCustomComponents().catch(() => undefined);
      await custom.onInstalled?.(domain, version);
    },
    onRemoved: async (domain) => {
      await bridge?.reloadCustomComponents().catch(() => undefined);
      await custom.onRemoved?.(domain);
    },
    onProgress: custom.onProgress,
  };
}
