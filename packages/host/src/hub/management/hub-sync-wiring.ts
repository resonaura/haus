/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  CapabilityNegotiator,
  parseCapabilityManifest,
  type CapabilityCacheStore,
  type CapabilityFetchResponse,
} from '@haus/core/capabilities';
import { KvSyncReplicaStore, type KeyValuePersistence } from '@haus/core/sync';
import type { HttpFetch } from '@haus/ipc/http';
import type { DesktopHubSessionManager } from '../../hub-session.js';
import type { HubStateSyncOptions } from './hub-sync.js';

const CAPABILITY_CACHE_KEY = 'haus.capabilities.v1';
const SYNC_PREFIX = 'haus.sync.v1';

/** Durable CapabilityCacheStore backed by any KeyValuePersistence adapter. */
export function createKvCapabilityCache(
  kv: KeyValuePersistence,
  key = CAPABILITY_CACHE_KEY,
): CapabilityCacheStore {
  return {
    async load() {
      const raw = await kv.getItem(key);
      if (!raw) return undefined;
      try {
        const parsed = JSON.parse(raw) as { manifest?: unknown; etag?: unknown };
        const manifest = parseCapabilityManifest(parsed.manifest);
        if (!manifest) return undefined;
        return {
          manifest,
          ...(typeof parsed.etag === 'string' && parsed.etag ? { etag: parsed.etag } : {}),
        };
      } catch {
        return undefined;
      }
    },
    async save(entry) {
      await kv.setItem(key, JSON.stringify({ manifest: entry.manifest, etag: entry.etag }));
    },
  };
}

export interface HostHubSyncWiring {
  readonly syncOptions: HubStateSyncOptions;
  readonly capabilities: CapabilityNegotiator;
  sync(restoreFirst: boolean, force?: boolean): void;
  clear(): Promise<void>;
}

/** Wires authenticated ETag capability negotiation and durable KV sync replicas for Hub clients. */
export function createHostHubSyncWiring(deps: {
  readonly fetchFn: HttpFetch;
  readonly manager: DesktopHubSessionManager;
  readonly syncKv?: KeyValuePersistence;
}): HostHubSyncWiring {
  const store = deps.syncKv ? new KvSyncReplicaStore(deps.syncKv, SYNC_PREFIX) : undefined;
  const capCache = deps.syncKv ? createKvCapabilityCache(deps.syncKv) : undefined;

  const fetchCapabilities = async (
    path: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<CapabilityFetchResponse> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const bearer = deps.manager.bearer();
      if (!bearer) return { status: 401 };
      const response = await deps.fetchFn(`${bearer.url}${path}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${bearer.token}`,
          accept: 'application/json',
          ...headers,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 && attempt === 0 && (await deps.manager.reconnect())) continue;
      const etag = response.headers.get('etag') ?? undefined;
      if (response.status === 304) return { status: 304, ...(etag ? { etag } : {}) };
      const body = response.ok ? await response.json().catch(() => undefined) : undefined;
      return { status: response.status, ...(etag ? { etag } : {}), ...(body ? { body } : {}) };
    }
    return { status: 401 };
  };

  const capabilities = new CapabilityNegotiator(fetchCapabilities, capCache);

  return {
    syncOptions: { ...(store ? { store } : {}), capabilities },
    capabilities,
    sync(restoreFirst, force = false) {
      const run = restoreFirst
        ? capabilities.restore().then(() => capabilities.refresh(force))
        : capabilities.refresh(force);
      void run.catch(() => undefined);
    },
    async clear() {
      capabilities.invalidate();
      await Promise.all([
        store?.clear('config'),
        store?.clear('state'),
        store?.clear('history'),
        deps.syncKv?.removeItem(CAPABILITY_CACHE_KEY),
      ]);
    },
  };
}
