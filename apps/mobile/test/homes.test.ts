/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Several homes on one phone, with the real sign-in and storage over hubs that are made up. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeController } from '@haus/client/session';
import { MobileHubSessionManager } from '../src/auth/hub-session';
import type { MobileHome } from '../src/home/contract';
import { DeviceHomes } from '../src/home/homes';
import { MobilePersistence, type SecureKeyValueStore } from '../src/storage/mobile-persistence';
import { SavedHomes } from '../src/storage/saved-homes';

interface Hub {
  readonly homeId: string;
  readonly name: string;
  readonly code: string;
  readonly sessions: Set<string>;
  away?: boolean;
}

const hub = (homeId: string, name: string): Hub => ({
  homeId,
  name,
  code: 'ABCD1234',
  sessions: new Set(),
});

const network = new Map<string, Hub>();
let count = 0;

/** What a hub answers to somebody who comes in, stays in and leaves. */
const fetchFn = async (input: string | URL | Request, init: RequestInit = {}) => {
  const { origin, pathname } = new URL(String(input));
  const at = network.get(origin);
  if (!at || at.away) throw new TypeError('Network request failed');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
  const token = new Headers(init.headers).get('authorization')?.slice(7) ?? '';
  const answer = (value: unknown, status = 200) => Response.json(value, { status });
  const session = (sessionId: string) => ({
    sessionId,
    hubId: `hub-${at.homeId}`,
    homeId: at.homeId,
    clientId: 'phone',
    clientName: 'Haus Mobile',
    clientRole: 'admin',
    expiresAt: 9_000_000_000_000,
  });
  switch (pathname) {
    case '/api/auth/identity':
      return answer({ hub: { hubId: `hub-${at.homeId}`, homeId: at.homeId, homeName: at.name } });
    case '/api/auth/challenge':
      return answer({ sessionId: 'ask' });
    case '/api/auth/confirm':
      return body.challengeCode === at.code
        ? answer({ grant: { grantId: 'g' } })
        : answer({ error: 'invalid_pairing_code' }, 401);
    case '/api/auth/pair': {
      const id = `s${++count}`;
      at.sessions.add(id);
      return answer({
        session: { ...session(id), state: 'active', issuedAt: 1 },
        credentials: { ...session(id), hubUrl: origin, sessionToken: id, refreshToken: `r-${id}` },
      });
    }
    case '/api/auth/resume':
      return at.sessions.has(token)
        ? answer({ status: 'active', session: { ...session(token), state: 'active' } })
        : answer({ error: 'session_revoked' }, 401);
    case '/api/auth/logout':
      at.sessions.delete(token);
      return answer({});
    default:
      return answer({}, 404);
  }
};

const secure = new Map<string, string>();
const cache = new Map<string, string>();
const store: SecureKeyValueStore = {
  get: async (key) => secure.get(key) ?? null,
  set: async (key, value) => void secure.set(key, value),
  remove: async (key) => void secure.delete(key),
};

/**
 * The app as it starts: only what is on the device is left from before. It may be killed by the
 * system when it wants to write for the time after `writes`, and does nothing any more then.
 */
function start(writes = Number.POSITIVE_INFINITY) {
  let end: () => void = () => undefined;
  const death = new Promise<void>((resolve) => (end = resolve));
  const life = { writes, killed: false, death };
  const gone = () => new Promise<never>(() => undefined);
  const mayWrite = () => {
    if (life.writes === 0) {
      life.killed = true;
      end();
    } else life.writes -= 1;
    return !life.killed;
  };
  const device: SecureKeyValueStore = {
    get: (key) => (life.killed ? gone() : store.get(key)),
    set: (key, value) => (mayWrite() ? store.set(key, value) : gone()),
    remove: (key) => (mayWrite() ? store.remove(key) : gone()),
  };
  const first = new MobilePersistence({
    secureStore: device,
    openEncryptedCache: () => ({
      getString: (key) => cache.get(key),
      set: (key, value) => void (mayWrite() && cache.set(key, value)),
      remove: (key) => mayWrite() && cache.delete(key),
    }),
    sha256: async (value) => value,
    createEncryptionKey: async () => '0'.repeat(32),
  });
  const managers: MobileHubSessionManager[] = [];
  const homes = new DeviceHomes({
    saved: new SavedHomes(device),
    storageFor: (id) => (id === 'first' ? first : first.forHome(id)),
    managerFor: (storage, ended) => {
      const manager = new MobileHubSessionManager({
        storage,
        fetchFn: (input, init) => (life.killed ? gone() : fetchFn(input, init)),
        now: () => 1_000,
        emit: ({ status, session }) => {
          if (status === 'reauth-required' && !session) ended();
        },
      });
      managers.push(manager);
      return manager;
    },
    openHub: async (manager, storage, name = 'Haus') => {
      const { homeId, hubId, sessionId } = manager.getSession()!;
      const persistence = await storage.openKeyValuePersistence();
      const key = `haus.home.v1:${homeId}.${hubId}.${sessionId}`;
      const home: MobileHome = {
        kind: 'haus-hub',
        home: {} as HomeController,
        url: manager.bearer()!.url,
        name,
        open: async () => void (await persistence.setItem(key, `what ${homeId} looks like`)),
        setActive: () => undefined,
        reconnect: async () => void (await manager.reconnect()),
        close: () => undefined,
        signOut: async () => {
          await persistence.removeItem(key);
          await manager.logout();
        },
      };
      return home;
    },
    openHa: async () => {
      throw new Error('not in this test');
    },
  });
  const pair = async (address: string) => {
    // The runner waits for every `expect` that is on its way, and one in a killed app never ends.
    const answer = await homes.pair(address).then(
      () => 'let in',
      (error: Error) => error.message,
    );
    expect(answer).toBe('pairing_code_required');
    const home = await homes.pair(address, 'ABCD-1234');
    await home.open();
    return home;
  };
  return { homes, pair, life };
}

const names = async (homes: DeviceHomes) => (await homes.list()).map(({ name }) => name);
const seen = () => [...cache.keys()].filter((key) => key.startsWith('haus.home.v1:'));
const secrets = () => [...secure.keys()].filter((key) => key.includes('hub-session'));

let elm: Hub;
let lake: Hub;
beforeEach(() => {
  for (const place of [network, secure, cache]) place.clear();
  elm = hub('elm', 'Elm Street');
  lake = hub('lake', 'Lake House');
  network.set('http://elm.test', elm).set('http://lake.test', lake);
});
afterEach(() => vi.restoreAllMocks());

describe('the homes of a phone', () => {
  it('keeps two homes apart, and opens the last one after a restart', async () => {
    const { homes, pair } = start();
    await pair('http://elm.test');
    await pair('http://lake.test');
    expect(await names(homes)).toEqual(['Elm Street', 'Lake House']);
    expect(secrets()).toHaveLength(2);
    expect(seen()).toHaveLength(2);

    expect((await start().homes.open())?.name).toBe('Lake House');
    const [first] = await homes.list();
    const back = await homes.open(first!.id);
    expect(back?.url).toBe('http://elm.test');
    expect((await start().homes.open())?.name).toBe('Elm Street');
  });

  it('leaves one without touching the other', async () => {
    const { homes, pair } = start();
    await pair('http://elm.test');
    const open = await pair('http://lake.test');
    await open.signOut();
    expect(await names(homes)).toEqual(['Elm Street']);
    expect(lake.sessions.size).toBe(0);
    expect(elm.sessions.size).toBe(1);
    expect(seen()).toEqual([expect.stringContaining('elm')]);
    expect((await homes.open())?.name).toBe('Elm Street');
  });

  it('forgets a home that is not open, also when its hub is away', async () => {
    vi.useFakeTimers();
    try {
      const { homes, pair } = start();
      await pair('http://elm.test');
      await pair('http://lake.test');
      elm.away = true;
      const [first] = await homes.list();
      const done = homes.forget(first!.id);
      await vi.advanceTimersByTimeAsync(6_000);
      await done;
      expect(await names(homes)).toEqual(['Lake House']);
      expect(secrets()).toHaveLength(1);
      expect(seen()).toEqual([expect.stringContaining('lake')]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('knows a hub that moved, and does not list it twice', async () => {
    const { homes, pair } = start();
    await pair('http://elm.test');
    network.delete('http://elm.test');
    network.set('http://10.0.0.9', elm);
    await pair('http://10.0.0.9');
    expect(await homes.list()).toEqual([
      expect.objectContaining({ name: 'Elm Street', url: 'http://10.0.0.9' }),
    ]);
    expect(secrets()).toHaveLength(1);
  });

  it('keeps every home when the phone was locked at the first look', async () => {
    const before = start();
    await before.pair('http://elm.test');
    const { homes, pair } = start();
    const locked = vi.spyOn(store, 'get').mockRejectedValue(new Error('locked'));
    await expect(homes.list()).rejects.toThrow('locked');
    locked.mockRestore();
    expect(await names(homes)).toEqual(['Elm Street']);
    await pair('http://lake.test');
    expect(await names(start().homes)).toEqual(['Elm Street', 'Lake House']);
  });

  it('opens a home whose hub is away from memory', async () => {
    await start().pair('http://elm.test');
    elm.away = true;
    expect((await start().homes.open())?.name).toBe('Elm Street');
  });

  it('forgets what it saw as soon as the right is taken away', async () => {
    const { homes, pair } = start();
    await pair('http://lake.test');
    const open = await pair('http://elm.test');
    const ended = vi.fn();
    homes.onEnded = ended;
    elm.sessions.clear();
    await open.reconnect();
    await vi.waitFor(async () => expect(await names(homes)).toEqual(['Lake House']));
    expect(ended).toHaveBeenCalledWith('Elm Street');
    expect(seen()).toEqual([expect.stringContaining('lake')]);
    expect(secrets()).toHaveLength(1);
  });

  it('finds out at the start that a right is gone, and opens the next home', async () => {
    const { pair } = start();
    await pair('http://lake.test');
    await pair('http://elm.test');
    elm.sessions.clear();
    const { homes } = start();
    expect((await homes.open())?.name).toBe('Lake House');
    expect(await names(homes)).toEqual(['Lake House']);
    expect(seen()).toEqual([expect.stringContaining('lake')]);
  });

  it('brings along the home of a version that knew only one', async () => {
    await start().pair('http://elm.test');
    secure.delete('haus.mobile.homes.v1');
    const { homes } = start();
    expect((await homes.open())?.url).toBe('http://elm.test');
    expect(await homes.list()).toEqual([expect.objectContaining({ id: 'first' })]);
  });

  describe('when the system kills the app in the middle of a write', () => {
    /** Kills the app at its first write, at its second and so on, until it gets to the end. */
    async function everyDeath(
      work: (app: ReturnType<typeof start>) => Promise<unknown>,
      after: (homes: DeviceHomes) => Promise<void>,
    ) {
      for (let writes = 0; ; writes += 1) {
        for (const place of [network, secure, cache]) place.clear();
        for (const { sessions } of [elm, lake]) sessions.clear();
        network.set('http://elm.test', elm).set('http://lake.test', lake);
        await start().pair('http://elm.test');
        const app = start(writes);
        await Promise.race([work(app), app.life.death]);
        // What was still on its way when the app died gets nowhere.
        await new Promise((resolve) => setTimeout(resolve));
        const again = start();
        await again.homes.open();
        await after(again.homes);
        // Nothing is left of a home that is not on the list.
        const listed = (await again.homes.list()).length;
        expect([writes, secrets().length, seen().length <= listed]).toEqual([writes, listed, true]);
        if (!app.life.killed) return writes;
      }
    }

    it('has the home from before, and the new one whole or not at all', async () => {
      const deaths = await everyDeath(
        ({ pair }) => pair('http://lake.test'),
        async (homes) => {
          expect(await names(homes)).toContain('Elm Street');
          for (const { id, name } of await homes.list())
            expect((await homes.open(id))?.name).toBe(name);
        },
      );
      expect(deaths).toBeGreaterThan(3);
    });

    it('leaves a home whole, or can still leave it', async () => {
      const deaths = await everyDeath(
        async ({ pair }) => {
          const open = await pair('http://lake.test');
          await open.signOut();
        },
        async (homes) => expect(await names(homes)).toContain('Elm Street'),
      );
      expect(deaths).toBeGreaterThan(5);
    });

    it('forgets a home that is not open, or can still forget it', async () => {
      await everyDeath(
        async ({ homes, pair }) => {
          await pair('http://lake.test');
          const [first] = await homes.list();
          await homes.forget(first!.id);
        },
        async (homes) => {
          for (const { id } of await homes.list()) await homes.forget(id);
          expect([secrets(), seen()]).toEqual([[], []]);
        },
      );
    });
  });

  it('asks each hub for its own code', async () => {
    const { homes, pair } = start();
    await pair('http://elm.test');
    await expect(homes.pair('http://lake.test')).rejects.toThrow('pairing_code_required');
    homes.cancelPairing();
    await expect(homes.pair('http://lake.test', '0000-0000')).rejects.toThrow(/not correct/);
    expect(await names(homes)).toEqual(['Elm Street']);
    expect((await homes.open())?.name).toBe('Elm Street');
  });
});
