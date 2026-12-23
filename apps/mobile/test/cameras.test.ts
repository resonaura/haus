/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Cameras of a hub that has them, next to a hub in firmware that has none. */
import { afterEach, expect, it, vi } from 'vitest';
import { openMobileHub, type MobileHubSessionPort } from '../src/home/hub';
import { MobileRuntime, type MobilePlatform } from '../src/home/runtime';

interface Heard {
  readonly path: string;
  readonly body?: { readonly owner?: string; readonly active?: boolean };
}

const answers: Readonly<Record<string, unknown>> = {
  '/api/states': { states: {} },
  '/api/devices': { devices: [] },
  '/api/rooms': { rooms: [] },
  '/api/preferences': { revision: '1', value: {} },
};

function hub(id: string, firmware: boolean) {
  const heard: Heard[] = [];
  /** Lets go of a picture that somebody asked for. */
  let show: (() => void) | undefined;
  const send = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    heard.push({
      path: pathname,
      ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}),
    });
    const answer = (body: unknown, status = 200) => Response.json(body, { status });
    if (pathname === '/api/cameras/porch/warm') return answer({ warm: true });
    if (pathname === '/api/cameras/porch/snapshot') {
      await new Promise<void>((resolve) => (show = resolve));
      return new Response(id, { headers: { 'content-type': 'image/jpeg' } });
    }
    const known = answers[pathname];
    return known ? answer(known) : answer({}, 404);
  };
  const url = `http://${id}.test`;
  const socket = () => ({
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    close: () => undefined,
  });
  const manager: MobileHubSessionPort = {
    bearer: () => ({ url, token: 't' }),
    getSession: () => ({
      sessionId: `s-${id}`,
      hubUrl: url,
      hubId: `hub-${id}`,
      homeId: id,
      clientId: 'phone',
      clientName: 'Phone',
      clientRole: 'admin',
      issuedAt: 0,
      expiresAt: 0,
      state: 'active',
    }),
    reconnect: async () => true,
    logout: async () => undefined,
    ...(firmware ? { pinned: { fetch: send, open: socket } } : {}),
  };
  const open = () => ({
    ...openMobileHub(manager, id, { fetchFn: send, openLiveSocket: socket }),
    id,
  });
  const asked = () => heard.filter(({ path }) => path.startsWith('/api/cameras'));
  return { open, asked, show: () => show?.() };
}

let runtime: MobileRuntime | undefined;
afterEach(() => {
  runtime?.dispose();
  runtime = undefined;
});

it('leaves every camera behind when the home changes, and finds them again', async () => {
  const house = hub('house', false);
  const nano = hub('nano', true);
  const homes: MobilePlatform['homes'] = {
    list: async () => [],
    open: async (id = 'house') => (id === 'nano' ? nano : house).open(),
    pair: () => Promise.reject(new Error('not here')),
    join: () => Promise.reject(new Error('not here')),
    cancelPairing: () => undefined,
    forget: async () => undefined,
    onEnded: undefined,
  };
  const app = new MobileRuntime({
    homes,
    signInToHa: () => Promise.reject(new Error('not here')),
    discover: () => ({
      cancel: () => undefined,
      result: Promise.resolve({ status: 'complete', servers: [] }),
    }),
  });
  runtime = app;
  await app.start();

  const { signal } = new AbortController();
  const first = app.cameras?.streams;
  first?.hold('house', 'porch', signal);
  await first?.whenLive('porch', signal);
  expect(house.asked().at(-1)?.body?.active).toBe(true);
  const late = app.readCameraSnapshot('porch');
  await vi.waitFor(() => expect(house.asked().at(-1)?.path).toContain('snapshot'));

  // The hub in firmware: no player, no request, and no picture of the other home that comes late.
  await app.openHome('nano');
  expect(app.getSnapshot().session).toMatchObject({ name: 'nano', embedded: true });
  await vi.waitFor(() => expect(house.asked().at(-1)?.body?.active).toBe(false));
  house.show();
  expect(await late).toBeNull();
  expect(app.cameras).toBeUndefined();
  expect(app.request).toBeUndefined();
  expect(await app.readCameraSnapshot('porch')).toBeNull();
  expect(nano.asked()).toEqual([]);

  // And back: a new hold, as if it was the first time.
  const before = house.asked().length;
  await app.openHome('house');
  const second = app.cameras?.streams;
  expect(second).toBeDefined();
  expect(second).not.toBe(first);
  expect(house.asked()).toHaveLength(before);
  second?.hold('house', 'porch', signal);
  await second?.whenLive('porch', signal);
  const [old, , fresh] = house.asked().filter(({ body }) => body);
  expect(fresh?.body?.active).toBe(true);
  expect(fresh?.body?.owner).not.toBe(old?.body?.owner);
});
