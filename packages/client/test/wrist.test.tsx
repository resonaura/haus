// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WristAnswer, WristGlance, WristPort, WristWatch } from '@haus/core/wrist';
import { decodeHaSnapshot } from '@haus/ha/snapshot';
import { WatchPanel } from '@haus/ui/components';
import { KgxUiProvider } from '@kgx/ui';
import { HomeController, type HomeSource } from '../src/session/index.js';
import {
  WristPhone,
  wristPhase,
  type WristInvitation,
  type WristInviteApi,
  type WristPhoneHome,
  type WristRadio,
} from '../src/wrist/index.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const lamp = (state: string) =>
  decodeHaSnapshot({
    states: [
      { entity_id: 'light.desk', state, attributes: {}, last_changed: '', last_updated: '' },
    ],
    entities: [{ entity_id: 'light.desk', platform: 'haus', unique_id: 'desk' }],
    devices: [],
    areas: [],
    config: { location_name: 'Home' },
    services: { light: { turn_on: {}, turn_off: {} } },
    user: { name: 'Ada', is_admin: true },
  });

/** The air between a phone and a watch. */
class Radio implements WristRadio {
  worn: WristWatch | undefined = { id: 'w1', name: 'Watch', app: true };
  readonly pushed: (WristGlance | undefined)[] = [];
  readonly invited: WristInvitation[] = [];
  joins = true;
  ask: (request: unknown, delayed?: number) => Promise<WristAnswer> = async () => ({});
  private changed?: () => void;
  watch = () => this.worn;
  onWatch = (changed: () => void) => {
    this.changed = changed;
    return () => (this.changed = undefined);
  };
  push = (glance: WristGlance | undefined) => void this.pushed.push(glance);
  onRequest = (answer: (request: unknown, delayed: number) => Promise<WristAnswer>) => {
    this.ask = (request, delayed = 0) => answer(request, delayed);
    return () => undefined;
  };
  invite = async (invitation: WristInvitation) => {
    this.invited.push(invitation);
    return this.joins;
  };
  wear(watch: WristWatch | undefined) {
    this.worn = watch;
    this.changed?.();
  }
}

async function openHome(request = vi.fn(async (): Promise<unknown> => undefined)) {
  let snapshot = lamp('off');
  const source = (): HomeSource => ({
    refresh: async () => undefined,
    current: () => snapshot ?? undefined,
    request: request as HomeSource['request'],
    management: async () => null,
    readPreferences: async () => ({ revision: '1', value: {}, updatedAt: 0 }),
    writePreferences: async () => ({ revision: '1', value: {}, updatedAt: 0 }),
    reset: () => undefined,
  });
  const home = new HomeController({
    source,
    scope: 'home',
    describeError: (error) => String(error),
  });
  await home.open();
  const report = async (state: string) => {
    snapshot = lamp(state);
    await home.refresh();
  };
  return { home, request, report };
}

const memory = () => {
  let watch: string | undefined;
  return {
    read: async () => watch,
    write: async (next: string) => void (watch = next),
  };
};

const phoneHome = (home: HomeController, more: Partial<WristPhoneHome> = {}): WristPhoneHome => ({
  home,
  name: () => 'Home',
  mark: 'k3x9',
  memory: memory(),
  ...more,
});

describe('the phone of a watch', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('sends one picture for many changes, and only when something is different', async () => {
    const radio = new Radio();
    const { home, report } = await openHome();
    const phone = new WristPhone(radio, () => 'p1');
    phone.setHome(phoneHome(home));
    await vi.advanceTimersByTimeAsync(0);
    expect(radio.pushed).toMatchObject([{ number: 1, source: 'p1', tiles: [{ on: false }] }]);
    for (const state of ['on', 'off', 'on']) await report(state);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(radio.pushed).toHaveLength(2);
    expect(radio.pushed[1]).toMatchObject({ number: 2, tiles: [{ on: true }] });
    await report('on');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(radio.pushed).toHaveLength(2);
    phone.dispose();
    home.dispose();
  });

  it('shows what the lamp says, and not what this phone expects of it', async () => {
    const radio = new Radio();
    const { home, request } = await openHome();
    const phone = new WristPhone(radio, () => 'p1');
    phone.setHome(phoneHome(home));
    await vi.advanceTimersByTimeAsync(0);
    const answer = await radio.ask({
      ask: 'order',
      order: {
        schema: 1,
        id: 'a1',
        home: 'k3x9',
        tile: 'light.desk',
        act: 'toggle',
        want: 'on',
        waits: 10_000,
      },
    });
    expect(answer).toEqual({ receipt: { id: 'a1', phase: 'accepted' } });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ domain: 'light', service: 'turn_on' }),
    );
    expect(home.getSnapshot().snapshot?.states[0]?.state).toBe('on');
    expect((await radio.ask({ ask: 'glance' })).glance?.tiles).toMatchObject([{ on: false }]);
    phone.dispose();
    home.dispose();
  });

  it('reads the home before it answers, and does not act for a watch that gave up', async () => {
    const radio = new Radio();
    const { home, request, report } = await openHome();
    const phone = new WristPhone(radio, () => 'p1');
    const refresh = vi.fn(() => report('on'));
    phone.setHome(phoneHome(home, { refresh }));
    expect((await radio.ask({ ask: 'glance' })).glance?.tiles).toMatchObject([{ on: true }]);
    expect(refresh).toHaveBeenCalledTimes(1);

    const order = {
      schema: 1,
      id: 'late',
      home: 'k3x9',
      tile: 'light.desk',
      act: 'toggle',
      want: 'off',
      waits: 3_000,
    };
    // A hub that does not answer: the phone stops waiting, and by then so has the watch.
    refresh.mockReturnValueOnce(new Promise(() => undefined));
    const answer = radio.ask({ ask: 'order', order });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await answer).toEqual({ receipt: { id: 'late', phase: 'refused', reason: 'late' } });
    expect(request).not.toHaveBeenCalled();
    phone.dispose();
    home.dispose();
  });

  it('takes the picture back when there is no home, also one from before a restart', async () => {
    const radio = new Radio();
    const phone = new WristPhone(radio, () => 'p1');
    phone.setHome(undefined);
    phone.setHome(undefined);
    expect(radio.pushed).toEqual([undefined]);
    expect(await radio.ask({ ask: 'glance' })).toEqual({ gone: true });
    const { home } = await openHome();
    phone.setHome(phoneHome(home));
    await vi.advanceTimersByTimeAsync(0);
    phone.setHome(undefined);
    expect(radio.pushed.at(-1)).toBeUndefined();
    phone.dispose();
    home.dispose();
  });

  it('says the worst of what became of a group', () => {
    expect(wristPhase(['confirmed', 'accepted'])).toBe('accepted');
    expect(wristPhase(['confirmed', 'confirmed'])).toBe('confirmed');
    expect(wristPhase(['accepted', 'rejected'])).toBe('refused');
    expect(wristPhase(['rejected', 'timed-out'])).toBe('uncertain');
    expect(wristPhase([])).toBe('refused');
  });
});

describe('a watch without its phone', () => {
  const asked: { readonly path: string; readonly body: unknown }[] = [];
  const hub =
    (admin: boolean): WristInviteApi =>
    async (path, init) => {
      asked.push({ path, body: init?.body });
      if (path === '/api/auth/challenge')
        return { sessionId: 's1', ...(admin ? { challengeCode: 'ADMIN' } : {}) };
      const { challengeCode, client } = Object(init?.body) as {
        challengeCode: string;
        client: { clientId: string; clientName: string; role: string };
      };
      if (challengeCode !== 'ADMIN' && challengeCode !== '1234') throw new Error('wrong');
      return {
        grant: {
          grantId: 'g1',
          hubId: 'hub',
          homeId: 'home',
          clientId: client.clientId,
          clientName: client.clientName,
          clientRole: client.role,
          issuedAt: 1,
          sessionToken: 'secret-of-the-phone',
        },
      };
    };
  beforeEach(() => void (asked.length = 0));

  async function setup(admin: boolean, role: 'admin' | 'guest' = 'admin') {
    const radio = new Radio();
    const { home } = await openHome();
    const phone = new WristPhone(radio, () => 'p1');
    phone.setHome(
      phoneHome(home, {
        door: { api: hub(admin), url: () => 'http://hub.test/', role: () => role },
      }),
    );
    return { radio, phone };
  }

  it('is let in with a name and a grant of its own, and never as an administrator', async () => {
    const { radio, phone } = await setup(true);
    expect(phone.getSnapshot().alone).toBe('no');
    expect(await phone.invite()).toBe('done');
    expect(phone.getSnapshot().alone).toBe('yes');
    expect(radio.invited).toMatchObject([
      { hubUrl: 'http://hub.test', grant: { grantId: 'g1', clientId: 'w1', clientRole: 'member' } },
    ]);
    expect(JSON.stringify(radio.invited)).not.toContain('secret');
    radio.wear({ id: 'w2', name: 'Another', app: true });
    expect(phone.getSnapshot().alone).toBe('no');
  });

  it('needs the code of somebody who runs the home, for the attempt that asked for it', async () => {
    const { phone, radio } = await setup(false, 'guest');
    expect(await phone.invite()).toBe('code');
    expect(await phone.invite('1234')).toBe('done');
    expect(asked.map(({ path }) => path)).toEqual(['/api/auth/challenge', '/api/auth/confirm']);
    expect(radio.invited[0]?.grant.clientRole).toBe('guest');
  });

  it('stays outside when the watch did not get in', async () => {
    const { phone, radio } = await setup(true);
    radio.joins = false;
    await expect(phone.invite()).rejects.toThrow('wrist_invite_refused');
    expect(phone.getSnapshot().alone).toBe('no');
  });
});

describe('the watch in the settings', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  const show = (port: Partial<WristPort>) => {
    const state = { watch: { id: 'w1', name: 'My watch', app: true }, alone: 'no' as const };
    const full: WristPort = {
      getSnapshot: () => state,
      subscribe: () => () => undefined,
      invite: async () => 'done',
      ...port,
    };
    act(() =>
      root.render(
        <KgxUiProvider>
          <WatchPanel port={full} />
        </KgxUiProvider>,
      ),
    );
  };
  const button = () => container.querySelector('button');

  it('is not there without a watch, and says what to do when the watch has no Haus', () => {
    const empty = { alone: 'no' as const };
    show({ getSnapshot: () => empty });
    expect(container.textContent).toBe('');
    const bare = { watch: { id: '', name: 'My watch', app: false }, alone: 'no' as const };
    show({ getSnapshot: () => bare });
    expect(container.textContent).toContain('Open Haus on your watch once');
    expect(button()).toBeNull();
  });

  it('asks for a code only when the hub wants one, and says when it did not work', async () => {
    const invite = vi.fn(async (): Promise<'done' | 'code'> => 'code');
    show({ invite });
    await act(async () => button()?.click());
    expect(container.textContent).toContain('Somebody who runs this home sees it');
    expect(button()?.textContent).toBe('Let the watch in');
    invite.mockRejectedValueOnce(new Error('wrong'));
    const field = container.querySelector('input');
    await act(async () => {
      if (!field) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, '99');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button()?.click());
    expect(invite).toHaveBeenLastCalledWith('99');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('was not let in');
  });
});
