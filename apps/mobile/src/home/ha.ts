/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { HomeController, haSource } from '@haus/client/session';
import { homeMark } from '@haus/core/identity';
import { Auth, openHaTransport, type AuthData } from '@haus/ha/ha-transport';
import { HaIngressHelperPort } from '@haus/ha/helper-ingress';
import { validateManagement } from '@haus/ha/native/validation';
import type { HaSession, MobilePersistence } from '../storage/mobile-persistence.js';
import { describeError } from './errors.js';
import type { MobileHome } from './contract.js';

export interface MobileHaOptions {
  readonly storage: Pick<
    MobilePersistence,
    | 'saveSession'
    | 'clearSession'
    | 'loadHomeSnapshot'
    | 'saveHomeSnapshot'
    | 'loadHomePreferences'
    | 'saveHomePreferences'
    | 'openKeyValuePersistence'
  >;
  readonly fetchFn: typeof fetch;
  readonly openTransport?: typeof openHaTransport;
}

const RETRY_MS = 5_000;
/** The store belongs to one home, so the name needs nothing of the server. */
const SURFACE_KEY = 'haus.surface.v1:ha';

/** A Home Assistant server this device is signed in to itself. */
export async function openMobileHa(
  initial: HaSession,
  { storage, fetchFn, openTransport = openHaTransport }: MobileHaOptions,
): Promise<MobileHome> {
  let session = initial;
  let closed = false;
  let foreground = false;
  let retry: ReturnType<typeof setInterval> | undefined;

  const auth = new Auth(
    {
      hassUrl: session.url,
      clientId: session.clientId,
      expires: 0,
      refresh_token: session.refreshToken,
      access_token: '',
      expires_in: 0,
    },
    (data: AuthData | null) => {
      if (closed || !data?.refresh_token) return;
      session = { ...session, refreshToken: data.refresh_token };
      void storage.saveSession(session).catch(() => undefined);
    },
  );

  const management = async (input: unknown): Promise<unknown> => {
    const { path, method, data } = validateManagement(input);
    const send = async (refresh: boolean) => {
      if (refresh || auth.expired) await auth.refreshAccessToken();
      return fetchFn(`${session.url}/api/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${auth.accessToken}`,
          'content-type': 'application/json',
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
    };
    let response = await send(false);
    if (response.status === 401) response = await send(true);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    return body;
  };

  const helper = new HaIngressHelperPort({
    homeUrl: session.url,
    requestHa: <T>(message: Record<string, unknown>) => home.requestRpc<T>(message),
    fetch: (input, init) => fetchFn(String(input), init),
  });

  const home: HomeController = new HomeController({
    source: haSource({
      open: () => openTransport(auth),
      helper: {
        request: (input) => helper.request(input as Parameters<typeof helper.request>[0]),
      },
      management,
      onLink: (link) => home.setOnline(link === 'connected'),
    }),
    scope: session.url,
    preferences: (await storage.loadHomePreferences(session)) ?? undefined,
    describeError,
    cache: {
      loadHomeCache: async () => {
        const saved = await storage.loadHomeSnapshot(session, (value) => value);
        return saved?.snapshot ?? null;
      },
      saveHomeCache: (value) => storage.saveHomeSnapshot(session, value),
    },
  });

  let kept = home.getSnapshot().preferences;
  const stop = home.subscribe(() => {
    const { preferences } = home.getSnapshot();
    if (preferences === kept) return;
    kept = preferences;
    void storage.saveHomePreferences(session, preferences).catch(() => undefined);
  });

  const setActive = (active: boolean) => {
    foreground = active;
    clearInterval(retry);
    if (!active) return void home.remember();
    if (home.getSnapshot().snapshot) void home.refresh();
    // The socket reconnects itself once it was open. This covers a first connection that failed.
    retry = setInterval(() => {
      if (foreground && home.getSnapshot().offline) void home.refresh();
    }, RETRY_MS);
  };
  const close = () => {
    closed = true;
    clearInterval(retry);
    stop();
    home.dispose();
  };

  const mark = homeMark(session.url);
  const refresh = async () => {
    if (!foreground) await home.refresh(false);
  };

  return {
    kind: 'home-assistant',
    home,
    url: session.url,
    name: 'Home Assistant',
    wrist: {
      mark,
      refresh,
      memory: { read: async () => undefined, write: async () => undefined },
    },
    surface: {
      mark,
      refresh,
      memory: {
        read: async () =>
          (await (await storage.openKeyValuePersistence()).getItem(SURFACE_KEY)) ?? undefined,
        write: async (value) =>
          (await storage.openKeyValuePersistence()).setItem(SURFACE_KEY, value),
      },
    },
    async open() {
      await home.restore();
      await home.open();
    },
    setActive,
    reconnect: () => home.refresh(),
    close,
    async signOut() {
      close();
      await auth.revoke().catch(() => undefined);
      const kept = await storage.openKeyValuePersistence().catch(() => undefined);
      await kept?.removeItem(SURFACE_KEY);
      await storage.clearSession();
    },
  };
}
