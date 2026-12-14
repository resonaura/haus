/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { HUB_ROUTES, hubRoutePath } from '@haus/core/hub';
import { OptimisticState } from '@haus/core/optimistic';
import { orderClusterCandidateUrls } from '@haus/core/pairing';
import {
  defaults,
  sanitizePreferences,
  sharedPreferencePatch,
  type Preferences,
} from '@haus/core/preferences';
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
  type HubDevicePayload,
  type HubRoomPayload,
  type HubScenePayload,
} from './hub-projection.js';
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
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface MobileHubHomeOptions {
  readonly fetchFn?: MobileHubFetch;
  readonly pollIntervalMs?: number;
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
  let pollTimer: ReturnType<typeof setInterval> | undefined;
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
        void refreshSnapshot();
      }
      return { context: { id: correlationId } } as T;
    },
  };

  const store = createHausHomeStore({
    optimistic,
    openTransport: async () => transport,
  });

  const refreshSnapshot = async (): Promise<void> => {
    if (!alive) return;
    try {
      const [idRes, devRes, stateRes, roomRes, sceneRes, prefRes] = await Promise.all([
        hubRequest<{ hub?: { name?: string; homeName?: string } }>('/api/auth/identity').catch(
          () => undefined,
        ),
        hubRequest<{ devices?: HubDevicePayload[] }>('/api/devices'),
        hubRequest<{ states?: Record<string, Record<string, unknown>> }>('/api/states'),
        hubRequest<{ rooms?: HubRoomPayload[] }>('/api/rooms').catch(() => ({ rooms: [] })),
        hubRequest<{ scenes?: HubScenePayload[] }>('/api/scenes').catch(() => ({ scenes: [] })),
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

      entityTargets.clear();
      sceneTargets.clear();
      const statesMap = stateRes.states ?? {};
      const nowIso = new Date().toISOString();
      const states: HassEntity[] = [];
      const entities: Array<Record<string, unknown>> = [];
      const devicesReg: Array<Record<string, unknown>> = [];

      for (const dev of devRes.devices ?? []) {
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

      for (const sc of sceneRes.scenes ?? []) {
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
        areas: (roomRes.rooms ?? []).map((r) => ({ area_id: r.id, name: r.name })),
        devices: devicesReg,
        entities,
        config: { location_name: hubName, version: 'haus-hub' },
        user: { name: 'Haus Mobile', is_admin: manager.getSession()?.clientRole === 'admin' },
        services: HUB_SERVICES,
      });
      if (decoded) {
        store.getState().syncLiveSnapshot(homeId, decoded);
      }
    } catch {
      // Preserve last known state and active optimistic overlays until next poll or failover.
    }
  };

  await store.getState().connectHome(homeId);
  await refreshSnapshot();

  const setActive = (active: boolean) => {
    foreground = active;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = undefined;
    if (alive && foreground && pollIntervalMs > 0) {
      void refreshSnapshot();
      pollTimer = setInterval(() => void refreshSnapshot(), pollIntervalMs);
    }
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
      await refreshSnapshot();
    },
    async logout() {
      alive = false;
      if (pollTimer) clearInterval(pollTimer);
      preferenceListeners.clear();
      store.getState().dispose();
      await manager.logout();
    },
    dispose() {
      alive = false;
      if (pollTimer) clearInterval(pollTimer);
      preferenceListeners.clear();
      store.getState().dispose();
    },
  };
}
