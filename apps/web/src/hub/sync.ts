/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { CapabilityNegotiator, createKvCapabilityCache } from '@haus/core/capabilities';
import { KvSyncReplicaStore, type KeyValuePersistence } from '@haus/core/sync';
import type { HubStateSyncOptions } from '@haus/host/hub/management/hub-sync';

const CAPABILITIES_KEY = 'haus.web.capabilities.v1';

function openBrowserSyncKv(): KeyValuePersistence | undefined {
  try {
    const storage = globalThis.window?.localStorage;
    if (!storage) return undefined;
    return {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: (key) => storage.removeItem(key),
    };
  } catch {
    return undefined;
  }
}

export interface WebHubSync extends HubStateSyncOptions {
  /** Forgets the home. The next person at this browser must not find it. */
  clear(): Promise<void>;
}

/** What the hub can do and the cursors of its journals, kept between visits. */
export function createWebHubSync(
  kv: KeyValuePersistence | undefined = openBrowserSyncKv(),
): WebHubSync {
  const store = kv && new KvSyncReplicaStore(kv, 'haus.web.sync.v1');
  const capabilities = new CapabilityNegotiator(
    async (path, headers) => {
      const response = await fetch(path, {
        method: 'GET',
        headers: { 'X-Haus-Client': '1', Accept: 'application/json', ...headers },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const etag = response.headers.get('etag') ?? undefined;
      if (response.status === 304) return { status: 304, ...(etag ? { etag } : {}) };
      const body = response.ok ? await response.json().catch(() => undefined) : undefined;
      return { status: response.status, ...(etag ? { etag } : {}), ...(body ? { body } : {}) };
    },
    kv && createKvCapabilityCache(kv, CAPABILITIES_KEY),
  );
  return {
    ...(store ? { store } : {}),
    capabilities,
    async clear() {
      capabilities.invalidate();
      await Promise.all([
        store?.clear('config'),
        store?.clear('state'),
        store?.clear('history'),
        kv?.removeItem(CAPABILITIES_KEY),
      ]);
    },
  };
}
