/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Sign-in, discovery and the open home of the phone, without a phone. */
import { describe, expect, it, vi } from 'vitest';
import { HomeController, type HomeSource } from '@haus/client/session';
import { decodeHaSnapshot } from '@haus/ha/snapshot';
import { MOBILE_HUB_PAIRING_REQUIRED } from '../src/auth/hub-session';
import type { MobileHome } from '../src/home/contract';
import { MobileRuntime, type MobilePlatform } from '../src/home/runtime';

const snapshot = decodeHaSnapshot({
  states: [
    { entity_id: 'light.desk', state: 'off', attributes: {}, last_changed: '', last_updated: '' },
  ],
  entities: [{ entity_id: 'light.desk', platform: 'haus', unique_id: 'desk' }],
  devices: [],
  areas: [],
  config: { location_name: 'Home' },
  services: {},
  user: { name: 'Ada', is_admin: true },
});

function fakeHome(name: string, read: () => Promise<void> = async () => undefined) {
  const source = (): HomeSource => ({
    refresh: read,
    current: () => snapshot,
    request: () => Promise.reject(new Error('Not in this test.')),
    management: async () => null,
    readPreferences: async () => ({ revision: '1', value: {} }),
    writePreferences: async () => ({ revision: '1', value: {} }),
    reset: () => undefined,
  });
  const home = new HomeController({
    source,
    scope: name,
    describeError: (error) => (error instanceof Error ? error.message : String(error)),
  });
  const active: boolean[] = [];
  const next: MobileHome = {
    kind: 'haus-hub',
    home,
    url: `http://${name}.test`,
    name,
    open: () => home.open(),
    setActive: (value) => void active.push(value),
    reconnect: () => home.refresh(),
    close: vi.fn(() => home.dispose()),
    signOut: vi.fn(async () => undefined),
  };
  return { ...next, active, mobile: next };
}

function setup(over: Partial<MobilePlatform> = {}) {
  const platform: MobilePlatform = {
    resume: async () => undefined,
    pair: async () => {
      throw new Error('nothing here');
    },
    cancelPairing: vi.fn(),
    signInToHa: async () => {
      throw new Error('nothing here');
    },
    discover: () => ({ cancel: vi.fn(), result: Promise.resolve({ status: 'ok', servers: [] }) }),
    ...over,
  } as MobilePlatform;
  return { runtime: new MobileRuntime(platform), platform };
}

describe('the runtime of the phone', () => {
  it('opens the saved home once, however often it is started', async () => {
    const saved = fakeHome('saved');
    const resume = vi.fn(async () => saved.mobile);
    const { runtime } = setup({ resume });
    await Promise.all([runtime.start(), runtime.start()]);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      session: { name: 'saved' },
      busy: false,
      error: null,
    });
    expect(runtime.getSnapshot().snapshot?.states).toHaveLength(1);
  });

  it('keeps a home that cannot be reached, and goes on trying', async () => {
    const away = fakeHome('away', async () => {
      throw new Error('Network request failed');
    });
    const { runtime } = setup({ resume: async () => away.mobile });
    await runtime.start();
    expect(runtime.getSnapshot().session).toMatchObject({ name: 'away' });
    expect(runtime.getSnapshot().error).toBeTruthy();
    expect(away.active).toEqual([true]);
  });

  it('asks for a code when the hub wants one, and forgets a wrong one', async () => {
    const hub = fakeHome('hub');
    const { runtime } = setup({
      pair: async (_address, code) => {
        if (!code) throw new Error(MOBILE_HUB_PAIRING_REQUIRED);
        if (code !== '1234') throw new Error('invalid_pairing_code');
        return hub.mobile;
      },
    });
    await runtime.connect(' http://hub.test ');
    expect(runtime.getSnapshot()).toMatchObject({ pairingUrl: 'http://hub.test', error: null });
    await runtime.connect('http://hub.test', '0000');
    expect(runtime.getSnapshot().pairingUrl).toBeNull();
    expect(runtime.getSnapshot().error).toBeTruthy();
    await runtime.connect('http://hub.test', '1234');
    expect(runtime.getSnapshot()).toMatchObject({ session: { name: 'hub' }, error: null });
  });

  it('closes one home before it shows another, and shows nothing of it after signing out', async () => {
    const first = fakeHome('first');
    const second = fakeHome('second');
    const homes = [first.mobile, second.mobile];
    const { runtime } = setup({ pair: async () => homes.shift() ?? first.mobile });
    await runtime.connect('http://first.test');
    await runtime.connect('http://second.test');
    expect(first.mobile.close).toHaveBeenCalled();
    expect(runtime.getSnapshot().session?.name).toBe('second');
    await runtime.disconnect();
    expect(second.mobile.signOut).toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({ session: null, snapshot: null, busy: false });
    expect(runtime.home).toBeUndefined();
  });

  it('explains what to do when the phone may not search the network', async () => {
    const { runtime } = setup({
      discover: () => ({
        cancel: vi.fn(),
        result: Promise.resolve({ status: 'permission-denied', servers: [] }),
      }),
    });
    await runtime.scan();
    expect(runtime.getSnapshot()).toMatchObject({ scanning: false });
    expect(runtime.getSnapshot().error).toContain('local network');
  });

  it('starts a home in the background when the app is there', async () => {
    const saved = fakeHome('saved');
    const { runtime } = setup({ resume: async () => saved.mobile });
    runtime.setActive(false);
    await runtime.start();
    runtime.setActive(true);
    expect(saved.active).toEqual([false, true]);
  });
});
