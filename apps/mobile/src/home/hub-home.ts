/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  CapabilityNegotiator,
  parseCapabilityManifest,
  type CapabilityCacheStore,
} from '@haus/core/capabilities';
import { HUB_ROUTES, hubRoutePath } from '@haus/core/hub';
import { OptimisticState } from '@haus/core/optimistic';
import { orderClusterCandidateUrls } from '@haus/core/pairing';
import {
  defaults,
  sanitizePreferences,
  sharedPreferencePatch,
  type Preferences,
} from '@haus/core/preferences';
import { KvSyncReplicaStore, type KeyValuePersistence } from '@haus/core/sync';
import type { HaTransport } from '@haus/ha/ha-transport';
import { decodeHaSnapshot } from '@haus/ha/snapshot';
import { createHausHomeStore } from '@haus/ha/store';
import type { HassEntity } from '@haus/ha/types';
import type { MobileHubSessionManager } from '../auth/hub-session.js';
import {
  buildHubCommandBody,
  HUB_SERVICES,
  mapEndpointEntityId,
  projectEndpointState,
  type EndpointBinding,
} from './hub-projection.js';
import { HubHomeFeed, type HubHomeData } from './hub-feed.js';
import { openNativeLiveSocket, type OpenLiveSocket } from './hub-live.js';
import type { MobileHomeRuntime } from './mobile-home.js';

export type MobileHubSessionPort = Pick<
  MobileHubSessionManager,
  'bearer' | 'getSession' | 'reconnect' | 'logout'
>;

export type MobileHubFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface MobileHubHomeOptions {
  readonly fetchFn?: MobileHubFetch;
  /** Fallback poll interval while the live channel is down (or the Hub predates sync). */
  readonly pollIntervalMs?: number;
  /** Live socket factory; defaults to React Native's WebSocket. `null` disables live updates. */
  readonly openLiveSocket?: OpenLiveSocket | null;
  /** Real persistent key-value store (encrypted MMKV in Mobile) for sync replicas & capabilities. */
  readonly persistence?: KeyValuePersistence;
}

export async function openMobileHubHome(
  manager: MobileHubSessionPort,
  initialHubName?: string,
  options: MobileHubHomeOptions = {},
): Promise<MobileHomeRuntime> {
  const bearer = manager.bearer();
  if (!bearer) throw new Error('Connect to your Haus Hub first.');
  const fetchImpl: MobileHubFetch = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  const pollIntervalMs = options.pollIntervalMs ?? 4_000;

  let alive = true;
  let foreground = true;
  let hubName = initialHubName || 'Haus';
  let preferences: Preferences = defaults;
  let correlationSeq = 0;
  const homeId = bearer.url;
  const optimistic = new OptimisticState();
  const preferenceListeners = new Set<() => void>();
  const entityTargets = new Map<string, EndpointBinding>();
  const sceneTargets = new Map<string, string>();

  const hubRequest = async <T>(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<T> => {
    const active = manager.bearer();
    if (!active) throw new Error('offline');
    const urls = orderClusterCandidateUrls(active.url, active.clusterUrls);
    let lastErr: unknown;
    for (const baseUrl of urls) {
      try {
        const res = await fetchImpl(`${baseUrl}${path}`, {
          method: init?.method ?? 'GET',
          headers: {
            authorization: `Bearer ${active.token}`,
            ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as T;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('offline');
  };

  const transport: HaTransport = {
    connected: true,
    close() {},
    watchEntities: () => () => {},
    watchState(callback) {
      callback('connected');
      return () => {};
    },
    async request<T>(message: Record<string, unknown>): Promise<T> {
      const correlationId = `hub-cmd-${++correlationSeq}`;
      if (message.type === 'call_service') {
        const domain = String(message.domain ?? '');
        const service = String(message.service ?? '');
        const serviceData =
          message.service_data && typeof message.service_data === 'object'
            ? (message.service_data as Record<string, unknown>)
            : {};
        const target = message.target as { entity_id?: string | string[] } | undefined;
        const rawIds = Array.isArray(target?.entity_id)
          ? target.entity_id
          : typeof target?.entity_id === 'string'
            ? [target.entity_id]
            : [];
        for (const entityId of rawIds) {
          if (domain === 'scene') {
            const sceneId = sceneTargets.get(entityId);
            if (sceneId) {
              await hubRequest(hubRoutePath('sceneActivate', { id: sceneId }), {
                method: HUB_ROUTES.sceneActivate.method,
                body: {},
              });
            }
            continue;
          }
          const binding = entityTargets.get(entityId);
          if (!binding) continue;
          const body = buildHubCommandBody(binding, domain, service, serviceData);
          const receipt = await hubRequest<{ state?: Record<string, unknown> }>(
            `/api/devices/${encodeURIComponent(binding.deviceId)}/command`,
            { method: 'POST', body },
          );
          if (receipt?.state && typeof receipt.state === 'object') {
            const observed = projectEndpointState(
              entityId,
              binding.friendlyName,
              receipt.state,
              false,
              new Date().toISOString(),
            );
            store.getState().applyObservation(homeId, {
              entityId,
              value: observed,
              correlationId,
            });
          }
        }
        // A delta pull: two small requests against a sync-capable Hub, coalesced with live notices.
        void feed.refresh().catch(() => undefined);
      }
      return { context: { id: correlationId } } as T;
    },
  };

  const store = createHausHomeStore({
    optimistic,
    openTransport: async () => transport,
  });

  const refreshMeta = async (): Promise<void> => {
    if (!alive) return;
    const [idRes, prefRes] = await Promise.all([
      hubRequest<{ hub?: { name?: string; homeName?: string } }>('/api/auth/identity').catch(
        () => undefined,
      ),
      hubRequest<{ value?: unknown }>('/api/preferences').catch(() => undefined),
    ]);
    if (!alive) return;
    if (idRes?.hub?.homeName || idRes?.hub?.name) {
      hubName = idRes.hub.homeName || idRes.hub.name || hubName;
    }
    if (prefRes?.value && typeof prefRes.value === 'object') {
      const nextPref = sanitizePreferences(prefRes.value as Record<string, unknown>);
      optimistic.lightMemory.hydrate(homeId, nextPref.lightMemories?.[homeId]);
      if (JSON.stringify(nextPref) !== JSON.stringify(preferences)) {
        preferences = nextPref;
        for (const listener of preferenceListeners) listener();
      }
    }
  };

  const applyData = (data: HubHomeData): void => {
    if (!alive) return;
    entityTargets.clear();
    sceneTargets.clear();
    const statesMap = data.states;
    const nowIso = new Date().toISOString();
    const states: HassEntity[] = [];
    const entities: Array<Record<string, unknown>> = [];
    const devicesReg: Array<Record<string, unknown>> = [];

    for (const dev of data.devices) {
      devicesReg.push({
        id: dev.id,
        name: dev.name,
        area_id: dev.roomId ?? dev.areaId ?? null,
      });
      for (const ep of dev.endpoints ?? []) {
        const caps = (ep.capabilities ?? []).map((c) => c.id);
        const entityId = mapEndpointEntityId(dev, ep.id, caps);
        const friendlyName = ep.name || dev.name;
        entityTargets.set(entityId, {
          deviceId: dev.id,
          endpointId: ep.id,
          capabilities: caps,
          friendlyName,
        });
        entities.push({
          entity_id: entityId,
          device_id: dev.id,
          area_id: dev.roomId ?? dev.areaId ?? null,
          original_name: friendlyName,
        });
        states.push(
          projectEndpointState(
            entityId,
            friendlyName,
            statesMap[ep.id] ?? {},
            dev.availability === 'offline',
            nowIso,
            ep.capabilities,
          ),
        );
      }
    }

    for (const sc of data.scenes) {
      const entityId = `scene.${sc.id.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}`;
      sceneTargets.set(entityId, sc.id);
      entities.push({
        entity_id: entityId,
        area_id: sc.roomId ?? null,
        original_name: sc.name,
      });
      states.push({
        entity_id: entityId,
        state: 'scening',
        attributes: { friendly_name: sc.name, ...(sc.icon ? { icon: sc.icon } : {}) },
        last_changed: nowIso,
        last_updated: nowIso,
      });
    }

    const decoded = decodeHaSnapshot({
      states,
      areas: data.rooms.map((r) => ({ area_id: r.id, name: r.name })),
      devices: devicesReg,
      entities,
      config: { location_name: hubName, version: 'haus-hub' },
      user: { name: 'Haus Mobile', is_admin: manager.getSession()?.clientRole === 'admin' },
      services: HUB_SERVICES,
    });
    if (decoded) {
      store.getState().syncLiveSnapshot(homeId, decoded);
    }
  };

  const replicaStore = options.persistence
    ? new KvSyncReplicaStore(options.persistence, `haus.sync.v1:${homeId}`)
    : undefined;
  const capCache: CapabilityCacheStore | undefined = options.persistence
    ? {
        async load() {
          const raw = await options.persistence!.getItem(`haus.caps.v1:${homeId}`);
          if (!raw) return undefined;
          try {
            const parsed = JSON.parse(raw) as { manifest?: unknown; etag?: string };
            const manifest = parseCapabilityManifest(parsed.manifest);
            return manifest ? { manifest, etag: parsed.etag } : undefined;
          } catch {
            return undefined;
          }
        },
        async save(entry) {
          await options.persistence!.setItem(`haus.caps.v1:${homeId}`, JSON.stringify(entry));
        },
      }
    : undefined;
  const capabilities = new CapabilityNegotiator(async (path, extraHeaders) => {
    const active = manager.bearer();
    if (!active) throw new Error('offline');
    const urls = orderClusterCandidateUrls(active.url, active.clusterUrls);
    let lastErr: unknown;
    for (const baseUrl of urls) {
      try {
        const res = await fetchImpl(`${baseUrl}${path}`, {
          method: 'GET',
          headers: { authorization: `Bearer ${active.token}`, ...extraHeaders },
        });
        const etag = res.headers?.get('etag') ?? undefined;
        return {
          status: res.status,
          ...(etag ? { etag } : {}),
          ...(res.status !== 304 && res.ok ? { body: await res.json() } : {}),
        };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('offline');
  }, capCache);

  const openLive =
    options.openLiveSocket === undefined ? openNativeLiveSocket : options.openLiveSocket;
  const feed = new HubHomeFeed({
    get: (path) => hubRequest<unknown>(path),
    ...(openLive ? { open: openLive } : {}),
    endpoint: () => {
      const active = manager.bearer();
      return active ? { url: active.url, token: active.token } : undefined;
    },
    onData: applyData,
    onHint: (topic) => {
      if (topic === 'preferences' || topic === 'home' || topic === 'poll') void refreshMeta();
    },
    ...(replicaStore ? { store: replicaStore } : {}),
    capabilities,
    pollIntervalMs,
  });

  // Keeps the last known state and optimistic overlays when the Hub is unreachable.
  const refreshAll = async (): Promise<void> => {
    await Promise.all([refreshMeta(), feed.refresh().catch(() => undefined)]);
  };

  await store.getState().connectHome(homeId);
  await refreshAll();

  const setActive = (active: boolean) => {
    foreground = active;
    feed.setForeground(alive && foreground);
    if (alive && foreground) void refreshMeta();
  };
  setActive(true);

  return {
    store,
    session: {
      url: homeId,
      name: hubName,
      clientId: 'haus-hub',
      refreshToken: 'hub-session',
    },
    get preferences() {
      return preferences;
    },
    subscribePreferences(listener) {
      preferenceListeners.add(listener);
      return () => preferenceListeners.delete(listener);
    },
    async patchPreferences(patch) {
      const next = sanitizePreferences({ ...preferences, ...patch });
      preferences = next;
      optimistic.lightMemory.hydrate(homeId, next.lightMemories?.[homeId]);
      for (const listener of preferenceListeners) listener();
      const shared = sharedPreferencePatch(patch, next);
      if (!shared) return;
      const current = await hubRequest<{ revision?: string }>(HUB_ROUTES.preferences.path).catch(
        () => undefined,
      );
      if (current?.revision) {
        await hubRequest(HUB_ROUTES.preferencesPatch.path, {
          method: HUB_ROUTES.preferencesPatch.method,
          body: { baseRevision: current.revision, patch: shared },
        }).catch(() => undefined);
      }
    },
    requestHub(method, path, body) {
      return hubRequest(path, {
        method,
        ...(body !== undefined ? { body } : {}),
      });
    },
    setActive,
    async reconnect() {
      await manager.reconnect();
      await refreshAll();
    },
    async logout() {
      alive = false;
      feed.dispose();
      preferenceListeners.clear();
      store.getState().dispose();
      await manager.logout();
    },
    dispose() {
      alive = false;
      feed.dispose();
      preferenceListeners.clear();
      store.getState().dispose();
    },
  };
}
