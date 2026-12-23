/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HubSecuritySnapshot } from '@haus/core/hub';
import type { Preferences } from '@haus/core/preferences';
import type { HomeAssistantConnection } from '@haus/ha/native/connection';
import { extractHaStateChangedDelta, readHaSnapshot } from '@haus/ha/snapshot';
import type { HausAction, Snapshot } from '@haus/ha/types';
import { loadHueSceneArtwork } from '@haus/ha/ui/hue-scenes';
import type { OptimisticHomeBridge } from '@haus/ha/ui/optimistic-bridge';
import { RegistryController } from '@haus/ha/ui/registry';
import type { DiscoveryTask } from '../discovery.js';
import type { HomeOrders } from '../home/orders.js';
import { LOOK_ONLY } from '../home/rights.js';
import type { HubConnection } from '../hub/connection.js';
import type { NativeEvent, NativeSession } from '../types.js';
import type { HostHomeState } from './state.js';

export function routeHostHubEvent(params: {
  readonly event: NativeEvent;
  readonly active: boolean;
  readonly optimistic: OptimisticHomeBridge;
  readonly onBrandInvalidated: (version?: string) => void;
  readonly onOffline: () => void;
  readonly onPublishHome: () => void;
  readonly onSecurityUpdate: (security: HubSecuritySnapshot) => void;
  readonly onProjected: (snapshot: Snapshot) => void;
  readonly onSyncPreferences?: () => void;
}): void {
  const { event } = params;
  if (event.type === 'brand-icons-invalidated') {
    params.onBrandInvalidated(event.version);
    return;
  }
  if (event.type === 'connection') {
    params.onSecurityUpdate({
      ...(event.security ? { security: event.security } : {}),
      ...(event.embedded ? { embedded: true } : {}),
      ...(event.securityState ? { securityState: event.securityState } : {}),
      ...(event.securityMigration ? { securityMigration: event.securityMigration } : {}),
    });
  }
  if (!params.active) return;
  if (event.type === 'helper-live' && event.online) {
    params.onSyncPreferences?.();
    return;
  }
  if (event.type === 'connection' && event.status !== 'connected') params.onOffline();
  if (event.type === 'connection' && event.status === 'connected') params.onPublishHome();
  if (event.type === 'ha-event') {
    const delta = extractHaStateChangedDelta(event.event);
    if (!delta) {
      params.onPublishHome();
      return;
    }
    const next = params.optimistic.applyDelta(delta);
    if (next === 'ignored') return;
    if (next === null) params.onPublishHome();
    else params.onProjected(next);
  }
}

async function hydrateHostSceneExtras(params: {
  readonly snapshot: Snapshot;
  readonly kind: 'haus-hub' | 'home-assistant';
  readonly ha?: HomeAssistantConnection;
  readonly hub: HubConnection;
  readonly optimistic: OptimisticHomeBridge;
  readonly update: (patch: Partial<HostHomeState>) => void;
}): Promise<void> {
  const api =
    params.kind === 'home-assistant' && params.ha
      ? {
          request: <T = unknown>(msg: Record<string, unknown>) => params.ha!.request<T>(msg),
          management: <T = unknown>(input: { method?: string; path: string; body?: unknown }) =>
            params.ha!.management(input) as Promise<T>,
          getSceneConfig: (entityId: string, configId: string) =>
            params.ha!.getSceneConfig(entityId, configId),
        }
      : {
          request: <T = unknown>(msg: Record<string, unknown>) => params.hub.request<T>(msg),
          management: <T = unknown>(input: { method?: string; path: string; body?: unknown }) =>
            params.hub.management(input) as Promise<T>,
          getSceneConfig: (entityId: string, configId: string) =>
            params.hub.getSceneConfig(entityId, configId),
        };

  void loadHueSceneArtwork(params.snapshot, api)
    .then((sceneArtwork) => {
      if (!Object.keys(sceneArtwork).length) return;
      const projected = params.optimistic.patchExtras({ sceneArtwork });
      if (projected) params.update({ snapshot: projected });
    })
    .catch(() => undefined);

  const sceneEntities = params.snapshot.states.filter(
    (entity) =>
      entity.entity_id.startsWith('scene.') &&
      typeof entity.attributes.id === 'string' &&
      /^[a-z0-9_-]{1,128}$/i.test(entity.attributes.id) &&
      params.snapshot.entities.some(
        (entry) =>
          entry.entity_id === entity.entity_id &&
          (entry.platform === 'homeassistant' || entry.platform === 'haus'),
      ),
  );
  if (sceneEntities.length > 0) {
    void Promise.all(
      sceneEntities.map(async (scene) => {
        try {
          const cfg = await api.getSceneConfig(scene.entity_id, String(scene.attributes.id));
          return cfg ? ([scene.entity_id, cfg] as const) : null;
        } catch {
          return null;
        }
      }),
    ).then((pairs) => {
      const entries = pairs.filter((item): item is readonly [string, Record<string, unknown>] =>
        Boolean(item),
      );
      if (!entries.length) return;
      const projected = params.optimistic.patchExtras({
        sceneConfigs: Object.fromEntries(entries),
      });
      if (projected) params.update({ snapshot: projected });
    });
  }
}

export async function loadHostHomeSession(params: {
  readonly session: NativeSession;
  readonly kind: 'haus-hub' | 'home-assistant';
  readonly ha?: HomeAssistantConnection;
  readonly hub: HubConnection;
  readonly optimistic: OptimisticHomeBridge;
  readonly getPreferences: () => Preferences;
  readonly syncPreferences: () => Promise<void>;
  readonly commitSnapshot: (snapshot: Snapshot, extra?: Partial<HostHomeState>) => void;
  readonly update: (patch: Partial<HostHomeState>) => void;
  readonly markOffline: (error?: string) => void;
}): Promise<void> {
  const connected =
    params.kind === 'home-assistant' ? Boolean(params.ha?.connected) : params.hub.connected;
  params.update({ session: params.session, sessionKind: params.kind, offline: !connected });
  params.optimistic.hydrateLightMemory(params.session.url, params.getPreferences());
  if (!connected) return;
  try {
    if (params.kind === 'home-assistant' && params.ha) {
      const loaded = await readHaSnapshot(params.ha);
      params.commitSnapshot(loaded, {
        offline: false,
        preferenceStatus: 'synced',
      });
      void hydrateHostSceneExtras({ ...params, snapshot: loaded });
      return;
    }
    await Promise.all([params.syncPreferences(), params.hub.refresh(true)]);
    const home = params.hub.currentHome() ?? null;
    if (home) {
      params.commitSnapshot(home, { offline: false });
      void hydrateHostSceneExtras({ ...params, snapshot: home });
    } else {
      params.update({ snapshot: null, offline: false });
    }
  } catch {
    params.markOffline('The home could not be loaded. Reconnect to the Hub.');
  }
}

export async function runHostServerScan(params: {
  readonly task: DiscoveryTask;
  readonly isCurrent: () => boolean;
  readonly clearTask: () => void;
  readonly update: (patch: Partial<HostHomeState>) => void;
}): Promise<void> {
  params.update({ scanning: true, servers: [] });
  try {
    const servers = await params.task.promise;
    if (params.isCurrent()) params.update({ servers });
  } catch {
    if (params.isCurrent()) params.update({ error: 'Could not scan for local hubs.' });
  } finally {
    if (params.isCurrent()) {
      params.clearTask();
      params.update({ scanning: false });
    }
  }
}

export function createHostRegistryController(options: {
  readonly optimistic: OptimisticHomeBridge;
  readonly getGeneration: () => number;
  readonly isConnected: () => boolean;
  readonly commitSnapshot: (snapshot: Snapshot) => void;
  readonly request: <T>(message: Record<string, unknown>) => Promise<T>;
}): RegistryController {
  return new RegistryController({
    snapshot: () => {
      if (!options.optimistic.confirmed) throw new Error('Wait for the home to load.');
      return options.optimistic.confirmed;
    },
    context: () => ({
      mode: 'live',
      generation: options.getGeneration(),
      status: options.isConnected() ? 'connected' : 'disconnected',
    }),
    commit: (update) => {
      if (options.optimistic.confirmed) {
        options.commitSnapshot(update(options.optimistic.confirmed));
      }
    },
    request: options.request,
  });
}

export async function dispatchHostDeviceActions(params: {
  readonly actions: readonly HausAction[];
  readonly failure: string;
  readonly state: () => HostHomeState;
  readonly isConnected: () => boolean;
  readonly getGeneration: () => number;
  readonly optimistic: OptimisticHomeBridge;
  readonly orders: HomeOrders;
  readonly ha?: HomeAssistantConnection;
  readonly hub: HubConnection;
  readonly commitServerSnapshot: (snapshot: Snapshot) => void;
  readonly publishHome: () => void;
  readonly update: (patch: Partial<HostHomeState>) => void;
}): Promise<void> {
  const current = params.state();
  if (
    !params.actions.length ||
    current.busy ||
    !current.session ||
    current.offline ||
    !params.isConnected()
  ) {
    return;
  }
  if (!current.rights.control) return params.update({ error: LOOK_ONLY });
  if (current.error) params.update({ error: null });
  const generation = params.getGeneration();
  try {
    await params.orders.start(params.actions).done;
    if (generation !== params.getGeneration() || params.state().offline || !params.isConnected()) {
      return;
    }
    if (params.state().sessionKind === 'home-assistant' && params.ha) {
      if (params.optimistic.pendingCount > 0) {
        params.commitServerSnapshot(await readHaSnapshot(params.ha));
      }
    } else {
      await params.hub.refresh(false);
      if (generation === params.getGeneration()) params.publishHome();
    }
  } catch (error) {
    if (generation !== params.getGeneration()) return;
    const sessionKind = params.state().sessionKind;
    const preserved = error instanceof Error && error.message && sessionKind === 'home-assistant';
    const lostConnection =
      !params.isConnected() || (sessionKind === 'haus-hub' && error instanceof TypeError);
    params.update({
      ...(lostConnection ? { offline: true, snapshot: params.optimistic.reset() } : {}),
      error: preserved ? error.message : params.failure,
    });
  }
}
