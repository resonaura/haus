/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isAppConfigEntryId, operateInstalledAppEntry } from '../app-flows.js';
import { buildHubConfigEntries } from '../flow-entries.js';
import type { HubIntegrationFlowManager } from '../flows.js';
import type { EntityBinding, HubDevice } from '../types.js';
import { hubFlowTranslations } from './normalize.js';
import {
  fetchHubIntegrationMeta,
  fetchHubUpdateOperation,
  fetchHubUpdates,
  installHubUpdate,
} from './updates-ha.js';

export interface HubManagementRpcContext {
  api: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
  devices: HubDevice[];
  bindings?: ReadonlyMap<string, EntityBinding>;
  flows: HubIntegrationFlowManager;
  refreshDevices: () => Promise<void>;
  setCachedEntries: (entries: ReadonlyArray<{ entry_id?: unknown; domain?: unknown }>) => void;
}

function extractTranslationStrings(
  node: unknown,
  prefix = '',
  out: Record<string, string> = {},
): Record<string, string> {
  if (typeof node === 'string') {
    if (prefix) out[prefix] = node;
    return out;
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) return out;
  for (const [key, value] of Object.entries(node)) {
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      out[nextKey] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      extractTranslationStrings(value, nextKey, out);
    }
  }
  return out;
}

function collectFallbackTranslations(
  category: string,
  domains: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  if (domains.length === 0) {
    return extractTranslationStrings(hubFlowTranslations(category), '', out);
  }
  for (const domain of domains) {
    extractTranslationStrings(hubFlowTranslations(category, domain), '', out);
  }
  return out;
}

/** Handles integration entries, repairs, updates, and translations over Hub RPC. */
export async function handleHubIntegrationRpc(
  ctx: HubManagementRpcContext,
  message: Record<string, unknown>,
): Promise<{ handled: true; result: unknown } | { handled: false }> {
  switch (message.type) {
    case 'config_entries/get': {
      const [appsInventory, integrationsRes] = await Promise.all([
        ctx.api('/api/apps').catch(() => null),
        ctx.api('/api/commissioning/integrations').catch(() => null),
      ]);
      const entries = buildHubConfigEntries(
        ctx.devices,
        ctx.flows.getCachedPairings(),
        appsInventory,
        integrationsRes,
      );
      if (integrationsRes !== null || entries.length > 0) {
        ctx.setCachedEntries(entries);
      }
      return {
        handled: true,
        result: entries,
      };
    }

    case 'config_entries/disable': {
      const entryId = typeof message.entry_id === 'string' ? message.entry_id : '';
      const disabled = message.disabled_by === 'user';
      if (
        entryId &&
        isAppConfigEntryId(entryId) &&
        (message.disabled_by === 'user' || message.disabled_by === null)
      ) {
        await operateInstalledAppEntry(ctx.api, entryId, disabled ? 'stop' : 'start');
        await ctx.refreshDevices().catch(() => {});
        return { handled: true, result: { require_restart: false } };
      }
      if (entryId && (message.disabled_by === 'user' || message.disabled_by === null)) {
        await ctx.api(`/api/commissioning/entries/${encodeURIComponent(entryId)}/disable`, {
          method: 'POST',
          body: { disabled },
        });
        await ctx.refreshDevices().catch(() => {});
        return { handled: true, result: { require_restart: false } };
      }
      throw new Error('Specify a valid config entry and disabled state.');
    }

    case 'ha/config_entries/import': {
      const result = await ctx.api('/api/commissioning/entries/import', {
        method: 'POST',
        body: message.entry,
      });
      return { handled: true, result };
    }

    case 'repairs/list_issues': {
      const res = (await ctx.api('/api/repairs').catch(() => null)) as {
        issues?: unknown[];
      } | null;
      return { handled: true, result: { issues: Array.isArray(res?.issues) ? res.issues : [] } };
    }

    case 'repairs/ignore_issue': {
      const domain = String(message.domain ?? '');
      const issueId = String(message.issue_id ?? '');
      if (!domain || !issueId) throw new Error('Domain and issue_id are required.');
      const res = await ctx.api(
        `/api/repairs/${encodeURIComponent(domain)}/${encodeURIComponent(issueId)}/ignore`,
        { method: 'POST', body: { ignore: message.ignore !== false } },
      );
      return { handled: true, result: res };
    }

    case 'haus/updates/list':
      return { handled: true, result: await fetchHubUpdates(ctx.api, false) };

    case 'haus/updates/check':
      return { handled: true, result: await fetchHubUpdates(ctx.api, true) };

    case 'haus/updates/install': {
      const id = String(message.update_id ?? message.id ?? '');
      if (!id) throw new Error('Select an update item to install.');
      if (message.version !== undefined || message.activate !== undefined) {
        return {
          handled: true,
          result: await ctx.api('/api/updates/install', {
            method: 'POST',
            body: {
              id,
              version: typeof message.version === 'string' ? message.version : undefined,
              activate: typeof message.activate === 'boolean' ? message.activate : undefined,
            },
          }),
        };
      }
      return { handled: true, result: await installHubUpdate(ctx.api, id) };
    }

    case 'haus/updates/batch': {
      const ids = Array.isArray(message.ids)
        ? message.ids.filter((item): item is string => typeof item === 'string')
        : [];
      return {
        handled: true,
        result: await ctx.api('/api/updates/batch', {
          method: 'POST',
          body: { ids },
        }),
      };
    }

    case 'haus/updates/operations':
      return {
        handled: true,
        result: await ctx.api('/api/updates/operations'),
      };

    case 'haus/updates/operation': {
      const operationId = String(message.operation_id ?? '');
      if (!operationId) throw new Error('Select an update operation.');
      return {
        handled: true,
        result: await fetchHubUpdateOperation(ctx.api, operationId),
      };
    }

    case 'haus/integration_meta':
      return { handled: true, result: await fetchHubIntegrationMeta(ctx.api) };

    case 'update/release_notes': {
      const rawId = typeof message.entity_id === 'string' ? message.entity_id.trim() : '';
      const entityId = ctx.bindings?.get(rawId)?.endpointId ?? rawId;
      if (!/^update\.[a-z0-9_]{1,128}$/.test(entityId)) {
        throw new Error('Invalid update entity_id.');
      }
      const res = (await ctx.api(
        `/api/commissioning/updates/${encodeURIComponent(entityId)}/release-notes`,
      )) as { releaseNotes?: string | null } | null;
      return { handled: true, result: res?.releaseNotes ?? null };
    }

    case 'haus/entity_image': {
      const rawId = typeof message.entity_id === 'string' ? message.entity_id.trim() : '';
      const entityId = ctx.bindings?.get(rawId)?.endpointId ?? rawId;
      if (!/^image\.[a-z0-9_]{1,128}$/.test(entityId)) {
        throw new Error('Invalid image entity_id.');
      }
      const res = await ctx.api(
        `/api/commissioning/entities/${encodeURIComponent(entityId)}/image`,
      );
      return { handled: true, result: res };
    }

    case 'frontend/get_translations': {
      const category = String(message.category ?? 'config');
      const rawIntegration = message.integration;
      const domains =
        typeof rawIntegration === 'string' && rawIntegration.trim()
          ? [rawIntegration.trim()]
          : Array.isArray(rawIntegration)
            ? rawIntegration
                .filter(
                  (item): item is string => typeof item === 'string' && item.trim().length > 0,
                )
                .map((item) => item.trim())
            : [];
      const fallback = collectFallbackTranslations(category, domains);
      const query = new URLSearchParams({ category });
      if (domains.length > 0) query.set('integrations', domains.join(','));
      const remote = await ctx
        .api(`/api/commissioning/translations?${query.toString()}`)
        .catch(() => null);
      const hubResources =
        remote &&
        typeof remote === 'object' &&
        'resources' in remote &&
        remote.resources &&
        typeof remote.resources === 'object'
          ? extractTranslationStrings(remote.resources)
          : {};
      return {
        handled: true,
        result: {
          resources: {
            ...fallback,
            ...hubResources,
          },
        },
      };
    }

    default: {
      const type = typeof message.type === 'string' ? message.type : '';
      if (type.startsWith('hacs/')) {
        return {
          handled: true,
          result: await ctx.api('/api/hacs', {
            method: 'POST',
            body: message,
          }),
        };
      }
      return { handled: false };
    }
  }
}

export async function handleHubMqttExports(
  method: unknown,
  path: string,
  data: unknown,
  api: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>,
): Promise<{ handled: true; result: unknown } | { handled: false }> {
  if (path !== 'mqtt/exports' || !data || typeof data !== 'object' || Array.isArray(data)) {
    return { handled: false };
  }
  const { deviceId, enabled } = data as Record<string, unknown>;
  if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 512) {
    throw Error('Invalid device ID.');
  }
  const targetPath = `/api/mqtt/exports/${encodeURIComponent(deviceId)}`;
  if (method === 'GET') return { handled: true, result: await api(targetPath) };
  if (method === 'POST' && typeof enabled === 'boolean') {
    return {
      handled: true,
      result: await api(targetPath, { method: 'POST', body: { enabled } }),
    };
  }
  throw Error('Invalid Home Assistant export operation.');
}
