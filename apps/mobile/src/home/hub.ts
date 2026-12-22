/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  HomeController,
  HubLiveChannel,
  hubSource,
  type OpenLiveSocket,
} from '@haus/client/session';
import { CapabilityNegotiator, createKvCapabilityCache } from '@haus/core/capabilities';
import { embeddedOperation } from '@haus/core/hub';
import { orderClusterCandidateUrls } from '@haus/core/pairing';
import { KvSyncReplicaStore, type KeyValuePersistence } from '@haus/core/sync';
import type { MobileHubSessionManager } from '../auth/hub-session.js';
import { toBase64 } from '../storage/base64.js';
import { describeError } from './errors.js';
import type { MobileHome } from './contract.js';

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
) => Promise<
  Pick<Response, 'ok' | 'status' | 'json'> & Partial<Pick<Response, 'headers' | 'arrayBuffer'>>
>;

export interface MobileHubOptions {
  readonly fetchFn?: MobileHubFetch;
  readonly openLiveSocket: OpenLiveSocket;
  /** Reads this often while the live channel is down. */
  readonly pollIntervalMs?: number;
  /** An encrypted store on the device: replicas, cursors, capabilities and the last seen home. */
  readonly persistence?: KeyValuePersistence;
}

type Init = { method?: string; body?: unknown };

const POLL_MS = 4_000;
/** A hub in firmware announces changes without data and sends no idle notices. */
const EMBEDDED_CHECK_MS = 30_000;

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

/** One authenticated request, tried at every address of the cluster when it changes nothing. */
function createHubApi(manager: MobileHubSessionPort, send: MobileHubFetch) {
  const { pinned } = manager;
  const sessionId = manager.getSession()?.sessionId;
  const request = async (
    path: string,
    { method = 'GET', body }: Init,
    headers: Record<string, string>,
    retry: boolean,
  ): Promise<Awaited<ReturnType<MobileHubFetch>>> => {
    const active = manager.bearer();
    if (!active) throw new Error('offline');
    const reads = method === 'GET';
    let failure: unknown = new Error('offline');
    for (const base of orderClusterCandidateUrls(active.url, active.clusterUrls)) {
      let response: Awaited<ReturnType<MobileHubFetch>>;
      try {
        response = await send(`${base}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${active.token}`,
            ...headers,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        // The hub may have acted on a command before the link broke. Only reads go elsewhere.
        if (!reads) throw error;
        failure = error;
        continue;
      }
      if (response.status === 401 && retry && (await manager.reconnect())) {
        if (pinned && manager.getSession()?.sessionId !== sessionId)
          throw new Error('session_changed');
        // A refused request was not carried out, so sending it with the new token is safe.
        return request(path, { method, body }, headers, false);
      }
      return response;
    }
    throw failure;
  };
  return {
    request,
    async image(id: string): Promise<string | null> {
      const path = `/api/cameras/${encodeURIComponent(id)}/snapshot`;
      const response = await request(path, {}, {}, true);
      const type = response.headers?.get('content-type')?.split(';')[0] ?? '';
      if (!response.ok || !response.arrayBuffer || !/^image\/(jpeg|png|webp)$/.test(type))
        return null;
      return `data:${type};base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`;
    },
    async json(path: string, init: Init = {}): Promise<unknown> {
      const response = await request(path, init, {}, true);
      if (response.status === 204) return null;
      if (response.ok) return response.json();
      const detail = await response.json().catch(() => undefined);
      throw Object.assign(httpError(response.status), { detail });
    },
  };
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
  const scope = `${session.homeId}.${session.hubId}.${session.sessionId}`;
  const keys = {
    sync: `haus.sync.v1:${scope}`,
    capabilities: `haus.caps.v1:${scope}`,
    home: `haus.home.v1:${scope}`,
  };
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
      else home.receive(notice);
    },
    onConnection: (connected) => {
      if (connected) void home.refresh();
      pollEvery(connected ? pinned && EMBEDDED_CHECK_MS : (options.pollIntervalMs ?? POLL_MS));
    },
  });

  return {
    kind: 'haus-hub',
    home,
    url: bearer.url,
    get name() {
      return name;
    },
    embedded: !!pinned,
    ...(pinned ? {} : { api: api.json, cameraSnapshot: api.image }),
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
      if (active) {
        live.start();
        if (!live.isConnected) pollEvery(options.pollIntervalMs ?? POLL_MS);
        if (home.getSnapshot().snapshot) void home.refresh();
      } else {
        live.stop();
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
      pollEvery(undefined);
      home.dispose();
    },
    async signOut() {
      this.close();
      // Nothing about this home stays on the device, also when the hub cannot be told.
      await Promise.all([
        store?.clear('config'),
        store?.clear('state'),
        store?.clear('history'),
        persistence?.removeItem(keys.capabilities),
        persistence?.removeItem(keys.home),
      ]);
      await manager.logout();
    },
  };
}
