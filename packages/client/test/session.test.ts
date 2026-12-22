/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeCacheStore } from '@haus/core/hub';
import { HomeController } from '../src/session/controller.js';
import { hubSource } from '../src/session/hub.js';
import { CommandLedger, failedPhase } from '../src/session/ledger.js';
import { LOOK_ONLY, rightsOf, type HomeRights } from '../src/session/rights.js';

type Handler = (body: unknown) => unknown;

const refuse = (status: number) =>
  Object.assign(new Error(`HTTP ${status}`), { status, name: 'HubError' });

/** A hub with one lamp. Tests replace a route to make it answer late, wrongly or not at all. */
function fakeHub() {
  let on = false;
  const sent: { path: string; body: unknown }[] = [];
  const routes: Record<string, Handler> = {
    '/api/devices': () => ({
      devices: [
        {
          id: 'lamp',
          name: 'Desk lamp',
          roomId: 'office',
          category: 'lighting',
          connectivity: { protocol: 'hue' },
          endpoints: [
            {
              id: 'lamp-1',
              type: 'light',
              capabilities: [
                { id: 'on_off', kind: 'binary', operations: ['get', 'set'] },
                { id: 'brightness', kind: 'numeric', operations: ['get', 'set'] },
              ],
            },
          ],
        },
      ],
    }),
    '/api/states': () => ({ states: { 'lamp-1': { on_off: on, brightness: 40 } } }),
    '/api/rooms': () => ({ rooms: [{ id: 'office', name: 'Office' }] }),
    '/api/preferences': () => ({ revision: 'r1', value: {} }),
    'POST /api/devices/lamp/command': () => {
      on = !on;
      return { state: { on_off: on, brightness: 40 } };
    },
  };
  const api = vi.fn(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({ path, body: init?.body });
    const handler = routes[method === 'GET' ? path : `${method} ${path}`];
    if (!handler) throw refuse(404);
    return handler(init?.body);
  });
  return { api, routes, sent };
}

const open: HomeController[] = [];
afterEach(() => {
  for (const home of open.splice(0)) home.dispose();
  vi.useRealTimers();
});

function connect(
  hub = fakeHub(),
  cache?: HomeCacheStore,
  { role = () => 'admin', rights }: { role?: () => string; rights?: HomeRights } = {},
) {
  const source = hubSource({
    api: hub.api,
    client: { id: 'test', name: 'Test' },
    hubName: () => 'Test home',
    role,
    sync: {},
  });
  const home = new HomeController({
    source: (ports) => ({ ...source(ports), ...(rights ? { rights: () => rights } : {}) }),
    scope: 'https://hub.test',
    cache,
    describeError: (error, fallback) => (error instanceof Error ? error.message : fallback),
  });
  open.push(home);
  const lamp = () =>
    home.getSnapshot().snapshot?.states.find(({ entity_id }) => entity_id.startsWith('light.'));
  return { hub, home, lamp };
}

const phases = (home: HomeController) => home.commands.getSnapshot().map((record) => record.phase);

describe('a home on a hub', () => {
  it('goes from a room and a live update to a light, and back after the link was lost', async () => {
    const { hub, home, lamp } = connect();
    await home.open();
    expect(home.connected).toBe(true);
    expect(home.getSnapshot().snapshot?.areas.map((area) => area.name)).toEqual(['Office']);
    expect(lamp()?.state).toBe('off');

    home.receive({
      topic: 'devices',
      registryChanged: false,
      stateChanges: { 'lamp-1': { on_off: true, brightness: 80 } },
    });
    expect(lamp()?.state).toBe('on');

    home.setOnline(false);
    expect(home.connected).toBe(false);
    hub.routes['/api/states'] = () => ({ states: { 'lamp-1': { on_off: false } } });
    home.setOnline(true);
    await vi.waitFor(() => expect(home.getSnapshot().offline).toBe(false));
    expect(lamp()?.state).toBe('off');
  });

  it('shows a change at once and calls it done only when the hub has said so', async () => {
    const { hub, home, lamp } = connect();
    await home.open();
    let answer: (value: unknown) => void = () => undefined;
    hub.routes['POST /api/devices/lamp/command'] = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const command = home.controlDevice(lamp()?.entity_id ?? '', 'toggle');
    await vi.waitFor(() => expect(hub.sent).toHaveLength(1));
    expect(lamp()?.state).toBe('on');
    expect(phases(home)).toEqual(['transmitted']);
    answer({ state: { on_off: true, brightness: 40 } });
    await command;
    expect(phases(home)).toEqual(['confirmed']);
  });

  it('puts the light back when the hub refuses, and says that it did', async () => {
    const { hub, home, lamp } = connect();
    await home.open();
    hub.routes['POST /api/devices/lamp/command'] = () => {
      throw refuse(403);
    };
    await home.controlDevice(lamp()?.entity_id ?? '', 'toggle');
    expect(lamp()?.state).toBe('off');
    expect(phases(home)).toEqual(['rejected']);
    expect(home.getSnapshot().error).toBe('HTTP 403');
  });

  it('does not repeat a command whose answer was lost, not even after reconnecting', async () => {
    const { hub, home, lamp } = connect();
    await home.open();
    hub.routes['POST /api/devices/lamp/command'] = () => {
      throw new TypeError('fetch failed');
    };
    await home.controlDevice(lamp()?.entity_id ?? '', 'toggle');
    expect(phases(home)).toEqual(['uncertain']);
    expect(home.getSnapshot().error).toContain('Check the device before trying again');
    home.setOnline(false);
    home.setOnline(true);
    await vi.waitFor(() => expect(home.getSnapshot().offline).toBe(false));
    expect(hub.sent).toHaveLength(1);
  });

  it('refuses a command while the hub is away instead of keeping it for later', async () => {
    const { hub, home, lamp } = connect();
    await home.open();
    home.setOnline(false);
    await home.controlDevice(lamp()?.entity_id ?? '', 'toggle');
    home.setOnline(true);
    await vi.waitFor(() => expect(home.getSnapshot().offline).toBe(false));
    expect(hub.sent).toEqual([]);
    expect(phases(home)).toEqual([]);
  });

  it('remembers the home, shows it as old, and lets nobody press it', async () => {
    let saved: unknown = null;
    const cache: HomeCacheStore = {
      loadHomeCache: async () => saved,
      saveHomeCache: async (value) => {
        saved = JSON.parse(JSON.stringify(value));
      },
    };
    const first = connect(fakeHub(), cache);
    await first.home.open();
    await vi.waitFor(() => expect(saved).not.toBeNull(), { timeout: 2000 });

    const hub = fakeHub();
    hub.routes['/api/devices'] = () => {
      throw new TypeError('fetch failed');
    };
    const second = connect(hub, cache);
    expect(await second.home.restore()).toBe(true);
    expect(second.home.getSnapshot()).toMatchObject({ cached: true, offline: true });
    expect(second.lamp()?.state).toBe('off');
    await second.home.controlDevice(second.lamp()?.entity_id ?? '', 'toggle');
    expect(hub.sent).toEqual([]);
  });
});

describe('what the person may do', () => {
  it('follows the same table as the requests to a hub in firmware', () => {
    const may = (role: string | undefined, embedded: boolean) =>
      Object.entries(rightsOf(role, embedded))
        .filter(([, allowed]) => allowed)
        .map(([right]) => right);
    expect(may('admin', true)).toEqual(['control', 'personalize', 'administer']);
    expect(may('member', true)).toEqual(['control']);
    expect(may('guest', true)).toEqual([]);
    expect(may(undefined, true)).toEqual([]);
    expect(may('invented', true)).toEqual([]);
    expect(may('member', false)).toEqual(['control', 'personalize']);
    expect(may('admin', false)).toEqual(['control', 'personalize', 'administer']);
  });

  it('sends nothing for a guest who may only look, and says why', async () => {
    const { hub, home, lamp } = connect(fakeHub(), undefined, {
      rights: rightsOf('guest', true),
    });
    await home.open();
    const { entity_id } = lamp()!;
    await home.controlDevice(entity_id, 'toggle');
    expect(hub.sent).toEqual([]);
    expect(home.getSnapshot().error).toBe(LOOK_ONLY);
    home.setFavorite(entity_id, true);
    home.savePreferences({ autoGroupLights: false });
    expect(hub.sent).toEqual([]);
    expect(home.getSnapshot().preferences.favorites).toEqual([]);
  });

  it('changes with the role while the home is open', async () => {
    let role = 'admin';
    const { home } = connect(fakeHub(), undefined, { role: () => role });
    await home.open();
    expect(home.getSnapshot().rights.administer).toBe(true);
    role = 'member';
    await home.refresh();
    expect(home.getSnapshot().rights).toEqual({
      control: true,
      personalize: true,
      administer: false,
    });
    expect(home.getSnapshot().snapshot?.user.is_admin).toBe(false);
  });
});

describe('the command ledger', () => {
  const action = (entity_id: string, service = 'turn_on') => ({
    domain: entity_id.split('.')[0] ?? '',
    service,
    target: { entity_id },
  });

  it('tells a refusal, a silence and a cancellation apart', () => {
    expect(failedPhase(refuse(400))).toBe('rejected');
    expect(failedPhase(refuse(504))).toBe('timed-out');
    expect(failedPhase(refuse(502))).toBe('uncertain');
    expect(failedPhase(new DOMException('late', 'TimeoutError'))).toBe('timed-out');
    expect(failedPhase(new TypeError('fetch failed'))).toBe('uncertain');
    expect(failedPhase(new Error('offline'))).toBe('cancelled');
  });

  it('never claims that a scene finished, and keeps an ending once there is one', () => {
    const ledger = new CommandLedger();
    const [light, scene] = [ledger.open(action('light.desk')), ledger.open(action('scene.night'))];
    for (const id of ['light.desk', 'scene.night']) ledger.send(id);
    for (const id of [light, scene]) ledger.move(id, 'accepted');
    ledger.observe(new Set(), 'confirmed');
    ledger.move(light, 'rejected');
    expect(ledger.getSnapshot().map((record) => record.phase)).toEqual(['confirmed', 'accepted']);
  });

  it('settles everything on leaving a home and stays bounded', () => {
    const ledger = new CommandLedger(2);
    ledger.open(action('light.a'));
    ledger.open(action('light.b'));
    ledger.open(action('light.c'));
    ledger.send('light.b');
    ledger.abandon();
    expect(ledger.getSnapshot().map((record) => record.phase)).toEqual(['uncertain', 'cancelled']);
  });
});
