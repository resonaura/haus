/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { AssistHelper, type AssistDevice } from '@haus/client/assist';
import {
  HomeController,
  HubLiveChannel,
  hubSource,
  type OpenLiveSocket,
} from '@haus/client/session';
import { CapabilityNegotiator, createKvCapabilityCache } from '@haus/core/capabilities';
import { embeddedOperation } from '@haus/core/hub';
import { homeMark } from '@haus/core/identity';
import { KvSyncReplicaStore, type KeyValuePersistence } from '@haus/core/sync';
import { createHubCameras } from './cameras.js';
import { describeError } from './errors.js';
import type { MobileHome } from './contract.js';
import { createHubApi, type MobileHubFetch, type MobileHubSessionPort } from './request.js';

export type { MobileHubFetch, MobileHubSessionPort };

export interface MobileHubOptions {
  readonly fetchFn?: MobileHubFetch;
  readonly openLiveSocket: OpenLiveSocket;
  /** Reads this often while the live channel is down. */
  readonly pollIntervalMs?: number;
  /** An encrypted store on the device: replicas, cursors, capabilities and the last seen home. */
  readonly persistence?: KeyValuePersistence;
  /** What this device can do for a hub at an address, when the person lets it help. */
  readonly assist?: (hubUrl: () => string | undefined) => AssistDevice | undefined;
}

const POLL_MS = 4_000;
/** A hub in firmware announces changes without data and sends no idle notices. */
const EMBEDDED_CHECK_MS = 30_000;

function keysOf({ homeId, hubId, sessionId }: HubIdentity) {
  const scope = `${homeId}.${hubId}.${sessionId}`;
  return {
    scope,
    sync: `haus.sync.v1:${scope}`,
    capabilities: `haus.caps.v1:${scope}`,
    home: `haus.home.v1:${scope}`,
    assist: `haus.assist.v1:${scope}`,
    wrist: `haus.wrist.v1:${scope}`,
    surface: `haus.surface.v1:${scope}`,
    history: `haus.history.v1:${scope}`,
  };
}

export interface HubIdentity {
  readonly homeId: string;
  readonly hubId: string;
  readonly sessionId: string;
}

/** Everything this device saw of a home goes with the right to see it. */
export async function forgetHub(
  persistence: KeyValuePersistence,
  session: HubIdentity,
): Promise<void> {
  const keys = keysOf(session);
  const store = new KvSyncReplicaStore(persistence, keys.sync);
  await Promise.all([
    store.clear('config'),
    store.clear('state'),
    store.clear('history'),
    persistence.removeItem(keys.capabilities),
    persistence.removeItem(keys.home),
    persistence.removeItem(keys.assist),
    persistence.removeItem(keys.wrist),
    persistence.removeItem(keys.surface),
    persistence.removeItem(keys.history),
  ]);
}

/** The home of a signed-in hub session, on the shared client engine. */
export function openMobileHub(
  manager: MobileHubSessionPort,
  hubName: string | undefined,
  options: MobileHubOptions,
): MobileHome {
  const bearer = manager.bearer();
  const session = manager.getSession();
  if (!bearer || !session) throw new Error('Connect to your Haus Hub first.');
  const { pinned } = manager;
  const { persistence } = options;
  const send: MobileHubFetch = pinned
    ? (url, init) => pinned.fetch(url, init)
    : (options.fetchFn ?? ((url, init) => globalThis.fetch(url, init)));
  const api = createHubApi(manager, send);
  let name = hubName ?? 'Haus';

  // The identity of the hub names what is remembered, so a new address keeps it and another hub
  // at the old address never sees it.
  const { scope, ...keys } = keysOf(session);
  const store = persistence && new KvSyncReplicaStore(persistence, keys.sync);
  const capabilities = new CapabilityNegotiator(
    async (path, headers) => {
      const response = await api.request(path, {}, { ...headers }, true);
      const etag = response.headers?.get('etag') ?? undefined;
      return {
        status: response.status,
        ...(etag ? { etag } : {}),
        ...(response.ok && response.status !== 304 ? { body: await response.json() } : {}),
      };
    },
    persistence && createKvCapabilityCache(persistence, keys.capabilities),
  );
  const role = () => manager.getSession()?.clientRole;
  const home = new HomeController({
    source: hubSource({
      api: (path, init) =>
        pinned && !path.startsWith('/api/sync/')
          ? embeddedOperation(api.json, capabilities, role(), path, init)
          : api.json(path, init),
      client: { id: 'haus-mobile', name: 'Haus Mobile' },
      hubName: () => name,
      role,
      embedded: () => !!pinned,
      sync: { ...(store ? { store } : {}), capabilities },
    }),
    scope,
    describeError,
    capabilities,
    history: persistence && {
      read: async () => persistence.getItem(keys.history),
      write: async (value) => persistence.setItem(keys.history, value),
    },
    cache: persistence && {
      loadHomeCache: async () => {
        const saved = await persistence.getItem(keys.home);
        return saved ? JSON.parse(saved) : null;
      },
      saveHomeCache: async (value) => persistence.setItem(keys.home, JSON.stringify(value)),
    },
  });

  const readIdentity = async () => {
    const body = await api.json('/api/auth/identity').catch(() => undefined);
    const hub = typeof body === 'object' && body !== null ? Reflect.get(body, 'hub') : undefined;
    if (typeof hub !== 'object' || hub === null) return;
    const next: unknown = Reflect.get(hub, 'homeName') || Reflect.get(hub, 'name');
    if (typeof next === 'string' && next) name = next;
  };

  let poll: ReturnType<typeof setInterval> | undefined;
  let foreground = false;
  const pollEvery = (ms: number | undefined) => {
    clearInterval(poll);
    poll = ms && foreground ? setInterval(() => void home.refresh(false), ms) : undefined;
  };
  // A hub in firmware has no cameras, so nothing about them exists in its home.
  const cameras = pinned ? undefined : createHubCameras(api);
  // A hub in firmware has no work to give away yet. Its own routes will say when it does.
  const device = pinned ? undefined : options.assist?.(() => manager.bearer()?.url);
  const assist =
    device &&
    persistence &&
    new AssistHelper({
      api: api.json,
      device,
      consent: {
        read: async () => (await persistence.getItem(keys.assist)) === 'yes',
        write: async (enabled) =>
          enabled ? persistence.setItem(keys.assist, 'yes') : persistence.removeItem(keys.assist),
      },
    });
  const live = new HubLiveChannel({
    open: pinned?.open ?? options.openLiveSocket,
    compact: !!pinned,
    endpoint: () => manager.bearer() ?? undefined,
    onNotice: (notice) => {
      if (notice.topic === 'capabilities')
        void capabilities
          .refresh(true)
          .then(() => home.refresh())
          .catch(() => undefined);
      else {
        assist?.receive(notice.topic);
        home.receive(notice);
      }
    },
    onConnection: (connected) => {
      if (connected) {
        void home.refresh();
        void assist?.refresh();
      }
      pollEvery(connected ? pinned && EMBEDDED_CHECK_MS : (options.pollIntervalMs ?? POLL_MS));
    },
  });

  const mark = homeMark(session.hubId);
  // In the background nothing arrives by itself, so a watch or a widget would get an old picture.
  const refresh = async () => {
    if (!foreground || !live.isConnected) await home.refresh(false);
  };

  return {
    kind: 'haus-hub',
    home,
    url: bearer.url,
    get name() {
      return name;
    },
    embedded: !!pinned,
    ...(pinned ? {} : { api: api.json, cameras }),
    ...(assist ? { assist } : {}),
    wrist: {
      mark,
      refresh,
      memory: {
        read: async () => (await persistence?.getItem(keys.wrist)) ?? undefined,
        write: async (watch) => persistence?.setItem(keys.wrist, watch),
      },
      // A hub in firmware is reached over the pinned channel of the phone, and has no such route.
      ...(pinned
        ? {}
        : { door: { api: api.json, url: () => manager.bearer()?.url ?? bearer.url, role } }),
    },
    surface: {
      mark,
      refresh,
      memory: {
        read: async () => (await persistence?.getItem(keys.surface)) ?? undefined,
        write: async (value) => persistence?.setItem(keys.surface, value),
      },
    },
    async open() {
      await capabilities.restore().catch(() => undefined);
      await home.restore();
      await readIdentity();
      if (pinned) await capabilities.refresh(true).catch(() => undefined);
      else void capabilities.refresh().catch(() => undefined);
      await home.open();
    },
    setActive(active) {
      if (active === foreground) return;
      foreground = active;
      assist?.setActive(active);
      if (active) {
        live.start();
        if (!live.isConnected) pollEvery(options.pollIntervalMs ?? POLL_MS);
        if (home.getSnapshot().snapshot) void home.refresh();
      } else {
        live.stop();
        cameras?.close();
        pollEvery(undefined);
        void home.remember();
      }
    },
    async reconnect() {
      await manager.reconnect();
      await readIdentity();
      await home.refresh();
    },
    close() {
      foreground = false;
      live.stop();
      assist?.dispose();
      cameras?.close();
      pollEvery(undefined);
      home.dispose();
    },
    async signOut() {
      this.close();
      // Nothing about this home stays on the device, also when the hub cannot be told.
      if (persistence) await forgetHub(persistence, session);
      await manager.logout();
    },
  };
}
