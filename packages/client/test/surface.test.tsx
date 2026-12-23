// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Widgets, shortcuts and notifications of the home that is open, on a phone that is made up. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeHaSnapshot } from '@haus/ha/snapshot';
import { NotesPanel } from '@haus/ui/components';
import { KgxUiProvider } from '@kgx/ui';
import { HomeController, type HomeSource } from '../src/session/index.js';
import {
  PhoneSurface,
  SURFACE_LIMITS,
  type SurfaceDevice,
  type SurfaceHome,
  type SurfaceNews,
  type SurfaceNote,
  type SurfaceShortcut,
} from '../src/surface/index.js';
import { parseHomeLink } from '../src/home/links/address.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

interface Facts {
  readonly lamp?: string;
  readonly smoke?: string;
  readonly water?: string;
}

const house = ({ lamp = 'off', smoke = 'off', water = 'off' }: Facts) => {
  const entity = (entity_id: string, state: string, attributes = {}) => ({
    entity_id,
    state,
    attributes,
    last_changed: '',
    last_updated: '',
  });
  return decodeHaSnapshot({
    states: [
      entity('light.desk', lamp, { friendly_name: 'Desk lamp' }),
      entity('binary_sensor.smoke', smoke, { device_class: 'smoke', friendly_name: 'Smoke' }),
      entity('binary_sensor.water', water, { device_class: 'moisture', friendly_name: 'Water' }),
      entity('sensor.door', '7', { device_class: 'battery', friendly_name: 'Door battery' }),
      entity('scene.night', 'x', { friendly_name: 'Good night' }),
    ],
    entities: ['light.desk', 'binary_sensor.smoke', 'binary_sensor.water', 'sensor.door'].map(
      (entity_id) => ({ entity_id, platform: 'haus', unique_id: entity_id, area_id: 'study' }),
    ),
    devices: [],
    areas: [{ area_id: 'study', name: 'Study' }],
    config: { location_name: 'Home' },
    services: { light: { turn_on: {}, turn_off: {} }, scene: { turn_on: {} } },
    user: { name: 'Ada', is_admin: true },
  });
};

/** What the system of a phone shows and remembers. */
class Phone implements SurfaceDevice {
  widget?: SurfaceNews;
  draws = 0;
  icons: readonly SurfaceShortcut[] = [];
  readonly told: SurfaceNote[] = [];
  readonly visible = new Set<string>();
  allows = true;
  wakes = false;
  show = (news: SurfaceNews | undefined) => {
    this.widget = news;
    this.draws++;
  };
  shortcuts = (items: readonly SurfaceShortcut[]) => void (this.icons = items);
  notes = {
    ask: async () => this.allows,
    allowed: async () => this.allows,
    tell: async (note: SurfaceNote) => {
      this.told.push(note);
      this.visible.add(note.id);
    },
    take: async (ids: readonly string[]) => ids.forEach((id) => this.visible.delete(id)),
    wake: async (on: boolean) => void (this.wakes = on),
  };
}

async function openHome(first: Facts = {}) {
  let snapshot = house(first);
  let away: Error | undefined;
  const source = (): HomeSource => ({
    refresh: async () => {
      if (away) throw away;
    },
    current: () => snapshot ?? undefined,
    request: (async () => undefined) as HomeSource['request'],
    management: async () => null,
    readPreferences: async () => ({ revision: '1', value: {}, updatedAt: 0 }),
    writePreferences: async () => ({ revision: '1', value: {}, updatedAt: 0 }),
    reset: () => undefined,
  });
  const home = new HomeController({ source, scope: 'home', describeError: String });
  await home.open();
  let kept: string | undefined;
  const surface: SurfaceHome = {
    home,
    name: () => 'Home',
    mark: 'k3x9',
    refresh: () => home.refresh(),
    memory: { read: async () => kept, write: async (value) => void (kept = value) },
  };
  return {
    home,
    surface,
    kept: () => kept,
    /** The home changes, and nobody tells the phone. */
    quietly: (facts: Facts) => void (snapshot = house(facts)),
    report: async (facts: Facts) => {
      snapshot = house(facts);
      await home.refresh();
    },
    fail: (error: Error) => void (away = error),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('widgets and shortcuts', () => {
  it('show the home, and every tap goes to a page that exists', async () => {
    const phone = new Phone();
    const { surface } = await openHome({ lamp: 'on', water: 'on' });
    new PhoneSurface(phone).setHome(surface);
    await settle();
    expect(phone.widget).toMatchObject({ name: 'Home', lightsOn: 1, alerts: 2 });
    const links = [...(phone.widget?.tiles ?? []), ...phone.icons].map(({ link }) => link);
    expect(links).toContain('haus://room/study');
    expect(links).toContain('haus://scenes');
    for (const link of links) expect(parseHomeLink(link)).toBeDefined();
    expect(phone.widget?.tiles.length).toBeLessThanOrEqual(SURFACE_LIMITS.tiles);
    // Another program reads this, so nothing in it leads to the hub.
    expect(JSON.stringify(phone.widget)).not.toMatch(/https?:|token|k3x9|Ada/);
  });

  it('are drawn once for many reports, and not again for the same', async () => {
    const phone = new Phone();
    const { surface, report } = await openHome();
    new PhoneSurface(phone).setHome(surface);
    await settle();
    expect(phone.draws).toBe(1);
    for (const lamp of ['on', 'off', 'on']) await report({ lamp });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(phone.draws).toBe(2);
    await report({ lamp: 'on' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(phone.draws).toBe(2);
  });

  it('are empty as soon as there is no home', async () => {
    const phone = new Phone();
    const { surface } = await openHome();
    const outside = new PhoneSurface(phone);
    outside.setHome(surface);
    await settle();
    outside.setHome(undefined);
    expect(phone.widget).toBeUndefined();
    expect(phone.icons).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(phone.widget).toBeUndefined();
  });

  it.each([
    ['is away', new TypeError('Network request failed')],
    ['has a fault', Object.assign(new Error('fault'), { status: 500 })],
  ])('keep their age while the hub %s', async (_name, error) => {
    const phone = new Phone();
    const { surface, fail } = await openHome();
    const outside = new PhoneSurface(phone);
    outside.setHome(surface);
    await settle();
    const at = phone.widget?.at;
    outside.setActive(false);
    fail(error);
    await vi.advanceTimersByTimeAsync(3_600_000);
    await outside.look();
    expect(phone.widget?.at).toBe(at);
  });
});

describe('notifications', () => {
  async function closedApp(first: Facts = {}) {
    const phone = new Phone();
    const at = await openHome(first);
    const outside = new PhoneSurface(phone);
    outside.setHome(at.surface);
    await settle();
    await outside.setNotes(true);
    outside.setActive(false);
    return { phone, outside, ...at };
  }

  it('are off until somebody wants them, and nothing wakes the phone before', async () => {
    const phone = new Phone();
    const { surface, quietly } = await openHome();
    const outside = new PhoneSurface(phone);
    outside.setHome(surface);
    outside.setActive(false);
    quietly({ smoke: 'on' });
    await outside.look();
    expect(phone.told).toEqual([]);
    expect(phone.wakes).toBe(false);
    expect(outside.getSnapshot()).toEqual({ notes: 'off' });
  });

  it('tell of danger once, and are taken away when it is over', async () => {
    const { phone, outside, quietly } = await closedApp();
    expect(phone.wakes).toBe(true);
    quietly({ smoke: 'on' });
    await outside.look();
    await outside.look();
    expect(phone.told).toHaveLength(1);
    expect(phone.told[0]).toMatchObject({ title: 'Home: Smoke detected' });
    expect(parseHomeLink(phone.told[0]?.link ?? '')).toBe('attention');
    quietly({ smoke: 'on', water: 'on' });
    await outside.look();
    expect(phone.told).toHaveLength(2);
    quietly({ water: 'on' });
    await outside.look();
    expect(phone.visible.size).toBe(1);
    quietly({ smoke: 'on', water: 'on' });
    await outside.look();
    expect(phone.told).toHaveLength(3);
  });

  it('say nothing of a weak battery, and nothing that was on the screen', async () => {
    const { phone, outside } = await closedApp({ water: 'on' });
    await outside.look();
    expect(phone.told).toEqual([]);
  });

  it('are remembered by the next start of the app', async () => {
    const { phone, outside, surface, quietly, kept } = await closedApp();
    quietly({ smoke: 'on' });
    await outside.look();
    outside.dispose();
    expect(kept()).toContain('smoke');
    const next = new PhoneSurface(phone);
    next.setActive(false);
    next.setHome(surface);
    await next.look();
    expect(phone.told).toHaveLength(1);
    expect(next.getSnapshot()).toEqual({ notes: 'on' });
  });

  it('go away when the person opens the app or leaves the home', async () => {
    const { phone, outside, quietly, report } = await closedApp();
    quietly({ smoke: 'on' });
    await outside.look();
    expect(phone.visible.size).toBe(1);
    outside.setActive(true);
    await report({ smoke: 'on', water: 'on' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(phone.visible.size).toBe(0);
    outside.setHome(undefined);
    await settle();
    expect(phone.wakes).toBe(false);
  });

  it('that the system does not let through are not counted as told', async () => {
    const { phone, outside, quietly } = await closedApp();
    phone.allows = false;
    quietly({ smoke: 'on' });
    await outside.look();
    expect(phone.told).toEqual([]);
    outside.setActive(true);
    await settle();
    expect(outside.getSnapshot()).toEqual({ notes: 'blocked' });
    phone.allows = true;
    outside.setActive(false);
    await outside.look();
    expect(phone.told).toHaveLength(1);
  });

  it('have a switch that says when the phone stops them', async () => {
    const phone = new Phone();
    phone.allows = false;
    const { surface } = await openHome();
    const outside = new PhoneSurface(phone);
    outside.setHome(surface);
    await settle();
    const page = document.createElement('div');
    document.body.append(page);
    const root = createRoot(page);
    await act(async () =>
      root.render(
        <KgxUiProvider>
          <NotesPanel port={outside} />
        </KgxUiProvider>,
      ),
    );
    await act(async () => {
      page.querySelector<HTMLElement>('#notes-danger, [role="switch"]')?.click();
      await settle();
    });
    expect(page.textContent).toContain('are off in the settings of this phone');
    act(() => root.unmount());
    page.remove();
  });
});
