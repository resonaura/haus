// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** E08: a TV that is used with its remote alone. The home is the demo home with its real reducer. */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCapabilityManifest,
  type CapabilityId,
  type CapabilityManifest,
} from '@haus/core/capabilities';
import type { DeviceIntent, DeviceTarget } from '@haus/ha/view/home/actions';
import { HAUS_DOM_HOST } from '@haus/ui/web';
import { useDemoHomeState } from '../src/home/demo.js';
import { parseHandoff, homeMark } from '../src/home/links/index.js';
import { TvHome, TvOnboarding, TvScreen, type TvSettings } from '../src/tv/index.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const [WIDTH, HEIGHT, COLUMNS] = [120, 80, 5];
const home = 'https://hub.test';
const commands: { target: DeviceTarget; intent: DeviceIntent; value?: unknown }[] = [];
const links: string[] = [];
let settings: TvSettings = { camerasShown: false };
let demo: ReturnType<typeof useDemoHomeState>;
let signedOut = 0;
let container: HTMLDivElement;
let root: Root;
const measure = HTMLElement.prototype.getBoundingClientRect;

/** A test has no layout. Groups are under one another, and hold five things in a row. */
function place(this: HTMLElement): DOMRect {
  if (!this.id.startsWith('tv-')) return new DOMRect(0, 0, 0, 0);
  const groups = [...document.querySelectorAll<HTMLElement>('[role="group"], [role="spinbutton"]')];
  const own = this.closest<HTMLElement>('[role="group"], [role="spinbutton"]');
  // Buttons as wide as their panel are one under another.
  const wide = (item: HTMLElement) => item.style.width === '100%';
  let top = 0;
  for (const group of groups) {
    const items = [...group.querySelectorAll<HTMLElement>('button')].filter(
      (item) => item.closest('[role="group"], [role="spinbutton"]') === group,
    );
    if (group === own) {
      const index = items.indexOf(this) * (wide(this) ? COLUMNS : 1);
      return new DOMRect(
        (index % COLUMNS) * WIDTH,
        top + Math.floor(index / COLUMNS) * HEIGHT,
        WIDTH - 20,
        HEIGHT - 20,
      );
    }
    top += Math.ceil(items.length / (items.some(wide) ? 1 : COLUMNS)) * HEIGHT;
  }
  return new DOMRect(0, 0, 0, 0);
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) });
  HTMLElement.prototype.getBoundingClientRect = place;
  HTMLElement.prototype.scrollIntoView = () => undefined;
  commands.length = 0;
  links.length = 0;
  settings = { camerasShown: false };
  signedOut = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  HTMLElement.prototype.getBoundingClientRect = measure;
  vi.useRealTimers();
});

function DemoTv(props: Partial<Parameters<typeof TvHome>[0]>) {
  demo = useDemoHomeState();
  return (
    <TvScreen
      host={HAUS_DOM_HOST}
      viewportSize={{ width: 960, height: 540 }}
      preferences={demo.preferences}
    >
      <TvHome
        snapshot={demo.snapshot}
        preferences={demo.preferences}
        disabled={false}
        sessionMeta={{ hasSession: true, url: home, statusText: 'Connected', syncStatus: 'synced' }}
        settings={settings}
        onSettings={(next) => {
          settings = next;
          void show(props);
        }}
        encodeQr={(payload) => {
          if (payload) links.push(payload);
          return payload ? { size: 33, path: 'M4 4h1v1h-1z' } : undefined;
        }}
        onControl={(target, intent, value) => {
          commands.push({ target, intent, ...(value === undefined ? {} : { value }) });
          demo.onControl(target, intent, value);
        }}
        onTheme={() => undefined}
        onRefresh={() => undefined}
        onDisconnect={() => void signedOut++}
        {...props}
      />
    </TvScreen>
  );
}

const show = async (props: Partial<Parameters<typeof TvHome>[0]> = {}) =>
  act(async () => root.render(<DemoTv {...props} />));
const focused = () => document.activeElement?.id;
const words = () => container.textContent ?? '';
const wait = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const key = async (name: string, kind: 'keydown' | 'keyup', repeat = false) =>
  act(async () => {
    const target = (document.activeElement ?? document.body) as HTMLElement;
    const event = new KeyboardEvent(kind, { key: name, repeat, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    if (kind === 'keydown' && name === 'Enter' && !event.defaultPrevented) target.click();
  });
const NAMES = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const press = async (...names: (keyof typeof NAMES | 'select' | 'back')[]) => {
  for (const name of names) {
    const code = name === 'select' ? 'Enter' : name === 'back' ? 'Escape' : NAMES[name];
    await key(code, 'keydown');
    await key(code, 'keyup');
    await wait(200);
  }
};
const hold = async () => {
  await key('Enter', 'keydown');
  await key('Enter', 'keydown', true);
  await key('Enter', 'keyup');
};
/** Walks to something on the page, right and then down, as somebody would who looks for it. */
const walkTo = async (id: string) => {
  const seen: string[] = [];
  for (let row = 0; row < 8; row++) {
    for (let step = 0; step < COLUMNS; step++) {
      if (focused() === id) return;
      const before = focused();
      await press('right');
      seen.push(focused() ?? '');
      if (focused() === before) break;
    }
    if (focused() === id) return;
    for (let step = 0; step < COLUMNS; step++) await press('left');
    await press('down');
  }
  expect(seen.join(' ')).toBe(id);
};

describe('a home on a TV', () => {
  it('opens a room, changes a lamp, runs a scene and comes back to where it was', async () => {
    await show();
    await press('up', 'right', 'down');
    expect(focused()).toBe('tv-room-living_room');
    await press('select');
    await walkTo('tv-device-light.corner_lamp');
    await press('select');
    expect(commands).toEqual([{ target: 'light.corner_lamp', intent: 'toggle' }]);
    await press('select');
    commands.length = 0;

    // Three quick steps are one change for the hub, and it is the last.
    await hold();
    expect(focused()).toBe('tv-control-toggle');
    await press('down', 'right');
    expect(focused()).toBe('tv-control-brightness-more');
    for (let step = 0; step < 3; step++) {
      await key('Enter', 'keydown');
      await key('Enter', 'keyup');
    }
    expect(commands).toEqual([]);
    await wait(400);
    expect(commands).toEqual([{ target: 'light.corner_lamp', intent: 'brightness', value: 90 }]);
    await press('back');
    expect(focused()).toBe('tv-device-light.corner_lamp');

    commands.length = 0;
    await walkTo('tv-scene-scene.movie_time');
    await press('select');
    expect(commands).toEqual([{ target: 'scene.movie_time', intent: 'run' }]);

    await press('back');
    expect(focused()).toBe('tv-room-living_room');
    await press('back');
    expect(focused()).toBe('tv-tab-rooms');
  });

  it('sends a change also when its panel is closed before the change settles', async () => {
    await show();
    await walkTo('tv-device-light.corner_lamp');
    await hold();
    await press('down', 'right');
    await key('Enter', 'keydown');
    await key('Enter', 'keyup');
    await key('Escape', 'keydown');
    expect(commands).toEqual([{ target: 'light.corner_lamp', intent: 'brightness', value: 70 }]);
    await wait(1000);
    expect(commands).toHaveLength(1);
  });

  describe('something private', () => {
    const openLock = async () => {
      await press('up', 'right', 'down');
      await walkTo('tv-room-hallway');
      await press('select');
      await walkTo('tv-device-lock.front_door');
      await press('select');
    };

    it('asks before it unlocks a door, and doing nothing is the first answer', async () => {
      await show();
      await openLock();
      expect(focused()).toBe('tv-control-unlock');
      await press('select');
      expect(words()).toContain('Unlock Front door lock?');
      expect(focused()).toBe('tv-guarded-cancel');
      await press('select');
      expect(commands).toEqual([]);
      await press('select', 'down', 'down');
      expect(focused()).toBe('tv-guarded-confirm');
      await press('select');
      expect(commands).toEqual([{ target: 'lock.front_door', intent: 'unlock' }]);
    });

    it('goes on with a phone, and shows the outcome without a command of its own', async () => {
      await show();
      await openLock();
      await press('select', 'down', 'select');
      const link = links.at(-1) ?? '';
      expect(parseHandoff(link, homeMark(home))).toMatchObject({
        status: 'ready',
        handoff: { device: 'lock.front_door', wish: 'unlock', route: 'room:hallway' },
      });
      expect(link).not.toContain('hub.test');
      // Somebody decides on the phone. The TV hears of it as of any other change.
      act(() => demo.onControl('lock.front_door', 'unlock'));
      expect(words()).toContain('Unlocked');
      expect(commands).toEqual([]);
      await wait(2000);
      expect(words()).not.toContain('Continue on your phone');
    });

    it('lets the offer run out, and makes a new one', async () => {
      await show();
      await openLock();
      await press('select', 'down', 'select');
      await wait(5 * 60_000 + 1000);
      expect(words()).toContain('no longer valid');
      await press('left', 'select');
      expect(words()).not.toContain('no longer valid');
      expect(parseHandoff(links.at(-1) ?? '', homeMark(home))?.status).toBe('ready');
    });

    it('shows no camera before somebody allows it here, and remembers that', async () => {
      await show({ demoPreview: () => 'still.jpg' });
      await press('up', 'right', 'right', 'right', 'down');
      expect(words()).toContain('Cameras are hidden on this TV');
      expect(container.querySelector('img')).toBeNull();
      await press('select');
      expect(settings).toEqual({ camerasShown: true });
      expect(container.querySelectorAll('[id^="tv-camera-camera."]').length).toBeGreaterThan(0);
    });
  });

  it('keeps to what the hub can do, also when that changes while a page is open', async () => {
    const manifest = (...ids: CapabilityId[]): CapabilityManifest =>
      buildCapabilityManifest({
        hub: {
          hubId: 'test',
          productModel: 'any',
          firmwareVersion: '1.0.0',
          apiVersion: 1,
          protocols: {},
        },
        hardware: { platform: 'os', radios: ['wifi'] },
        runtime: Object.fromEntries(
          (['hub.core', 'hub.storage', 'device.discovery', ...ids] as const).map((id) => [
            id,
            { state: 'available' as const },
          ]),
        ),
      });
    await show({ capabilities: manifest('home.rooms', 'camera.live', 'camera.discovery') });
    const tabs = () =>
      [...container.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute('aria-label'));
    expect(tabs()).toEqual(['Home', 'Rooms', 'Cameras', 'Settings']);
    await press('up', 'right', 'right');
    expect(focused()).toBe('tv-tab-cameras');
    await show({ capabilities: manifest('home.rooms') });
    expect(tabs()).toEqual(['Home', 'Rooms', 'Settings']);
    // The tab went away with the focus on it, and the focus is on one that is there.
    expect(focused()).toMatch(/^tv-tab-/);
  });

  it('sends nothing while the hub is away, and says why', async () => {
    await show({ disabled: true });
    expect(words()).toContain('Waiting for the hub');
    await walkTo('tv-device-light.corner_lamp');
    await press('select');
    expect(focused()).not.toBe('tv-control-toggle');
    expect(commands).toEqual([]);
  });

  it('signs out only after a second press', async () => {
    await show();
    await press('up', 'right', 'right', 'right', 'right', 'down', 'right', 'select');
    expect(focused()).toBe('tv-sign-out-cancel');
    expect(signedOut).toBe(0);
    await press('down', 'select');
    expect(signedOut).toBe(1);
  });
});

describe('coming into a home from a TV', () => {
  const requests: unknown[] = [];
  const connect = async (props: Partial<Parameters<typeof TvOnboarding>[0]>) =>
    act(async () =>
      root.render(
        <TvScreen
          host={HAUS_DOM_HOST}
          viewportSize={{ width: 960, height: 540 }}
          preferences={{ theme: 'dark', liquidGlass: undefined }}
        >
          <TvOnboarding
            servers={[{ id: 'one', name: 'Our home', url: 'https://hub.test' }]}
            scanning={false}
            busy={false}
            pairingUrl={null}
            error={null}
            onScan={() => undefined}
            onConnect={(request) => void requests.push(request)}
            onCancelPairing={() => void requests.push('cancel')}
            {...props}
          />
        </TvScreen>,
      ),
    );
  beforeEach(() => void (requests.length = 0));

  it('chooses the hub that was found, and enters the code with sixteen keys', async () => {
    await connect({});
    expect(focused()).toBe('tv-server-one');
    await press('select');
    expect(requests).toEqual([{ address: 'https://hub.test', explicitHa: false }]);
    await connect({ pairingUrl: 'https://hub.test' });
    expect(words()).toContain('Let this TV into Our home');
    expect(focused()).toBe('tv-key-0');
    for (let sign = 0; sign < 8; sign++) await press('select');
    expect(requests.at(-1)).toEqual({
      address: 'https://hub.test',
      code: '00000000',
      explicitHa: false,
    });
    await press('back');
    expect(requests.at(-1)).toBe('cancel');
  });

  it('takes an address where the TV cannot search the network', async () => {
    await connect({ servers: [], error: 'This build cannot search the network.' });
    expect(focused()).toBe('tv-scan');
    await press('right', 'select');
    for (const sign of '10.0.0.7') {
      const target = container.querySelector<HTMLElement>(`[id="tv-key-${sign}"]`);
      act(() => target?.focus());
      await press('select');
    }
    act(() => container.querySelector<HTMLElement>('#tv-address-connect')?.focus());
    await press('select');
    expect(requests).toEqual([{ address: '10.0.0.7', explicitHa: false }]);
  });
});
