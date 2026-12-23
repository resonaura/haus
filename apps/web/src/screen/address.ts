/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Where a hub has its pages for people. */
const WEB_PORT = 4287;
const KEY = 'haus.screen.hub';
/** Says to the page of the hub that a package waits behind it. */
const FROM_PACKAGE = 'package';

/** The hub of an address that was typed with a remote, or nothing when it is none. */
export function hubOrigin(address: string): string | undefined {
  const text = address.trim();
  if (!text) return undefined;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.username || url.password) return undefined;
    // Without a port the address means the hub's own one, and not the usual one of the web.
    const typed = /:\d+$/.test(text.replace(/\/.*$/, '')) || /^https?:/i.test(text);
    if (!typed) url.port = String(WEB_PORT);
    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * The TV page of a hub. The time in it keeps an old copy of the page from asking for scripts that
 * the hub does not have any more.
 */
export const hubPage = (origin: string, now: number): string =>
  `${origin}/tv/index.html?from=${FROM_PACKAGE}&t=${now}`;

export const cameFromPackage = (search: string): boolean =>
  new URLSearchParams(search).get('from') === FROM_PACKAGE;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The hub that this package opened last. An address, and nothing that lets anybody in. */
export function rememberedHub(store: Store): string | undefined {
  try {
    return hubOrigin(store.getItem(KEY) ?? '');
  } catch {
    return undefined;
  }
}

export function rememberHub(store: Store, origin: string | undefined): void {
  try {
    if (origin) store.setItem(KEY, origin);
    else store.removeItem(KEY);
  } catch {
    // The TV keeps nothing. The address is typed again next time.
  }
}

/** Whether a hub answers there. A page that is not reached would leave the TV with an error. */
export async function findHub(origin: string, timeoutMs = 6000): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const response = await fetch(`${origin}/health`, {
      cache: 'no-store',
      credentials: 'omit',
      signal: abort.signal,
    });
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && Reflect.get(body, 'status') === 'ok';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
