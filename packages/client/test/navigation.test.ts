/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { COMPACT_NAVIGATION, compactTab, type HomeRoute } from '@haus/ui/components';
import {
  isCompactRoot,
  leaveRoute,
  openRoot,
  showsBack,
  visitRoute,
} from '../src/home/navigation.js';

const start = openRoot('home');

describe('going through the app one page at a time', () => {
  it('goes back the way it came', () => {
    const room = visitRoute(visitRoute(start, 'rooms'), 'room:hall');
    expect(leaveRoute(room)?.route).toBe('rooms');
    expect(leaveRoute(leaveRoute(room) ?? room)?.route).toBe('home');
    expect(leaveRoute(start)).toBeUndefined();
  });

  it('adds no step for the page that is already open', () => {
    const rooms = visitRoute(start, 'rooms');
    expect(visitRoute(rooms, 'rooms')).toBe(rooms);
  });

  it('starts over from a main place, one step from Home', () => {
    expect(openRoot('scenes').past).toEqual(['home']);
    expect(openRoot('home').past).toEqual([]);
  });

  it('keeps a bounded trail however long the visit', () => {
    let trail = start;
    for (let index = 0; index < 200; index += 1) trail = visitRoute(trail, `room:${index}`);
    expect(trail.past.length).toBeLessThanOrEqual(32);
    expect(leaveRoute(trail)?.route).toBe('room:198');
  });
});

describe('the bottom bar', () => {
  it('says where every page belongs', () => {
    const pages: readonly (readonly [HomeRoute, HomeRoute])[] = [
      ['category:lights', 'home'],
      ['room:hall', 'rooms'],
      ['automations', 'automations'],
      ['servers', 'menu'],
      ['settings', 'menu'],
    ];
    for (const [page, tab] of pages) expect(compactTab(page)).toBe(tab);
  });

  it('needs no way back on the places it leads to', () => {
    for (const { id } of COMPACT_NAVIGATION) expect(isCompactRoot(id)).toBe(true);
    expect(isCompactRoot('room:hall')).toBe(false);
  });
});

describe('the way back on the screen', () => {
  const room = { route: 'room:hall', canGoBack: true, nested: false } as const;

  it('is there in a narrow window, and in a wide one only where the platform asks for it', () => {
    expect(showsBack({ ...room, compact: true })).toBe(true);
    expect(showsBack({ ...room, compact: false })).toBe(false);
    expect(showsBack({ ...room, compact: false, backButton: true })).toBe(true);
  });

  it('is not there when it leads nowhere', () => {
    const wide = { compact: false, backButton: true } as const;
    expect(showsBack({ ...room, ...wide, canGoBack: false })).toBe(false);
    expect(showsBack({ ...room, ...wide, route: 'home' })).toBe(false);
  });

  it('is not shown twice next to the sidebar of a server', () => {
    const server = { ...room, route: 'servers', nested: true } as const;
    expect(showsBack({ ...server, compact: true })).toBe(true);
    expect(showsBack({ ...server, compact: false, backButton: true })).toBe(false);
  });
});
