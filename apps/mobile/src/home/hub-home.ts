/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { CapabilityNegotiator, createKvCapabilityCache } from '@haus/core/capabilities';
import { HUB_ROUTES, hubRoutePath, embeddedOperation } from '@haus/core/hub';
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
import type { MobileHomeRuntime } from './runtime.js';

export type MobileHubSessionPort = Pick<
  MobileHubSessionManager,
  'bearer' | 'getSession' | 'reconnect' | 'logout'
> &
  Partial<Pick<MobileHubSessionManager, 'pinned' | 'status'>>;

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
  const pinned = manager.pinned;
  const fetchImpl: MobileHubFetch = pinned
    ? (url, init) => pinned.fetch(url, init)
    : (options.fetchFn ?? ((url, init) => globalThis.fetch(url, init)));
  const pollIntervalMs = options.pollIntervalMs ?? 4_000;

  let alive = true;
  let foreground = true;
  let hubName = initialHubName || 'Haus';
  let preferences: Preferences = defaults;
  let preferenceRevision: string | undefined;
  let metaGeneration = 0;
  let correlationSeq = 0;
  const homeId = bearer.url;
  const optimistic = new OptimisticState();
  const pairingListeners = new Set<() => void>();
  const preferenceListeners = new Set<() => void>();
  const entityTargets = new Map<string, EndpointBinding>();
  const sceneTargets = new Map<string, string>();

  const session = manager.getSession();
  const scope = pinned ? session?.hubId + '.' + session?.sessionId : homeId;
  const readHub = async <T>(
    path: string,
    init?: { method?: string; body?: unknown },
    retry = true,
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
        if (res.status === 401 && pinned && retry && (await manager.reconnect())) {
          if (
            (init?.method ?? 'GET') === 'GET' &&
            session?.sessionId === manager.getSession()?.sessionId
          )
            return readHub<T>(path, init, false);
          throw new Error('session_changed');
        }
        if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
        return (await res.json()) as T;
      } catch (err) {
        if (init?.method && init.method !== 'GET') throw err;
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('offline');
  };

  const hubRequest = async <T>(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<T> => {
    if (!pinned) return readHub<T>(path, init);
    if (!manager.pinned || manager.getSession()?.sessionId !== session?.sessionId)
      throw new Error('session_changed');
    if (path.startsWith('/api/sync/')) return readHub<T>(path, init);
    return (await embeddedOperation(
      readHub,
      capabilities,
      manager.getSession()?.clientRole,
      path,
      init,
    )) as T;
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
        const executions: unknown[] = [];
        for (const entityId of rawIds) {
          if (domain === 'scene') {
            const sceneId = sceneTargets.get(entityId);
            if (pinned && (!sceneId || service !== 'turn_on'))
              throw new Error('invalid_scene_command');
            if (sceneId) {
              executions.push(
                await hubRequest(hubRoutePath('sceneActivate', { id: sceneId }), {
                  method: HUB_ROUTES.sceneActivate.method,
                  body: {},
                }),
              );
            }
            continue;
          }
          const binding = entityTargets.get(entityId);
          if (!binding && pinned) throw new Error('device_not_found');
          if (!binding) continue;
          const body = buildHubCommandBody(binding, domain, service, serviceData);
          if (pinned && body.parameters && typeof body.parameters.brightness === 'number')
            body.parameters.brightness =
              typeof serviceData.brightness === 'number'
                ? serviceData.brightness
                : Math.round(body.parameters.brightness * 2.55);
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
        if (pinned && executions.length) return { context: { id: correlationId }, executions } as T;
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
    const generation = ++metaGeneration;
    const [idRes, prefRes] = await Promise.all([
      hubRequest<{ hub?: { name?: string; homeName?: string } }>('/api/auth/identity').catch(
        () => undefined,
      ),
      hubRequest<{ value?: unknown; revision?: string }>('/api/preferences').catch(() => undefined),
    ]);
    if (!alive || generation !== metaGeneration) return;
    if (idRes?.hub?.homeName || idRes?.hub?.name) {
      hubName = idRes.hub.homeName || idRes.hub.name || hubName;
    }
    if (prefRes?.value && typeof prefRes.value === 'object') {
      preferenceRevision = prefRes.revision;
      const nextPref = sanitizePreferences(prefRes.value as Record<string, unknown>);
      optimistic.lightMemory.hydrate(homeId, nextPref.lightMemories?.[homeId]);
      if (JSON.stringify(nextPref) !== JSON.stringify(preferences)) {
        preferences = nextPref;
        for (const listener of preferenceListeners) listener();
      }
    }
  };

  const applyData = (data: HubHomeData, cached = false): void => {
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
            statesMap[ep.id]?.available === false || dev.availability === 'offline',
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
      services: pinned
        ? manager.getSession()?.clientRole === 'guest'
          ? {}
          : { light: HUB_SERVICES.light, switch: HUB_SERVICES.switch, scene: { turn_on: {} } }
        : HUB_SERVICES,
    });
    if (decoded) {
      if (cached) store.getState().hydrateSnapshot(homeId, decoded);
      else store.getState().syncLiveSnapshot(homeId, decoded);
    }
  };

  const replicaStore = options.persistence
    ? new KvSyncReplicaStore(options.persistence, `haus.sync.v1:${scope}`)
    : undefined;
  const capCache = options.persistence
    ? createKvCapabilityCache(options.persistence, `haus.caps.v1:${scope}`)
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

  const openLive = pinned
    ? pinned.open
    : options.openLiveSocket === undefined
      ? openNativeLiveSocket
      : options.openLiveSocket;
  const feed = new HubHomeFeed({
    get: (path) => hubRequest<unknown>(path),
    ...(openLive ? { open: openLive } : {}),
    endpoint: () => {
      const active = manager.bearer();
      return active ? { url: active.url, token: active.token } : undefined;
    },
    compact: !!pinned,
    onData: applyData,
    onHint: (topic) => {
      if (topic === 'pairing' || topic === 'sync' || topic === 'poll')
        for (const listener of pairingListeners) listener();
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
  if (pinned) {
    await feed.hydrate();
    if (manager.status !== 'disconnected' || !capabilities.manifest)
      await capabilities.refresh(true);
  }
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
    ...(pinned && manager.getSession()?.clientRole === 'admin'
      ? {
          subscribePairing(listener: () => void) {
            pairingListeners.add(listener);
            return () => {
              pairingListeners.delete(listener);
            };
          },
        }
      : {}),
    subscribePreferences(listener) {
      preferenceListeners.add(listener);
      return () => preferenceListeners.delete(listener);
    },
    async patchPreferences(patch) {
      const next = sanitizePreferences({ ...preferences, ...patch });
      const shared = sharedPreferencePatch(patch, next);
      const apply = () => {
        preferences = next;
        optimistic.lightMemory.hydrate(homeId, next.lightMemories?.[homeId]);
        for (const listener of preferenceListeners) listener();
      };
      if (!pinned || !shared) apply();
      if (!shared) return;
      const baseRevision = pinned
        ? preferenceRevision
        : (
            await hubRequest<{ revision?: string }>(HUB_ROUTES.preferences.path).catch(
              () => undefined,
            )
          )?.revision;
      if (!baseRevision) {
        if (pinned) throw new Error('config_revision_missing');
        return;
      }
      const result = await hubRequest<{ conflict?: boolean }>(HUB_ROUTES.preferencesPatch.path, {
        method: HUB_ROUTES.preferencesPatch.method,
        body: { baseRevision, patch: shared },
      });
      if (pinned) {
        await refreshMeta();
        if (result?.conflict) throw new Error('config_revision_conflict');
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
      pairingListeners.clear();
      preferenceListeners.clear();
      store.getState().dispose();
      await manager.logout();
    },
    dispose() {
      alive = false;
      feed.dispose();
      pairingListeners.clear();
      preferenceListeners.clear();
      store.getState().dispose();
    },
  };
}
