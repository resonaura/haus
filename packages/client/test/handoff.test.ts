/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  createHandoff,
  formatHandoff,
  homeMark,
  parseHandoff,
  parseHomeLink,
} from '../src/home/links/index.js';

const now = Date.UTC(2026, 11, 22, 12);
const home = homeMark('https://192.0.2.10:8788');
const lock = createHandoff(
  { route: 'room:hallway', device: 'lock.front_door', wish: 'unlock', home },
  now,
);

describe('going on with something on a phone', () => {
  it('carries the place, the device and the wish, and nothing about the home or a session', () => {
    const link = formatHandoff(lock);
    expect(parseHandoff(link, home, now + 60_000)).toEqual({ status: 'ready', handoff: lock });
    expect(link).toMatch(/^haus:\/\/room\/hallway\?/);
    expect(link).not.toMatch(/192|8788|https|token|session/);
  });

  it('is an ordinary link to a page for a phone that knows nothing of this', () => {
    expect(parseHomeLink(formatHandoff(lock))).toBe('room:hallway');
    expect(parseHandoff('haus://room/hallway', home, now)).toBeUndefined();
  });

  it('is over after five minutes, and says so', () => {
    expect(parseHandoff(formatHandoff(lock), home, now + 5 * 60_000)).toEqual({
      status: 'expired',
      route: 'room:hallway',
    });
  });

  it('does not accept one that claims to last', () => {
    const forged = formatHandoff({ ...lock, expiresAt: now + 86_400_000 });
    expect(parseHandoff(forged, home, now)?.status).toBe('expired');
    expect(parseHandoff(`${formatHandoff(lock)}&until=zzzzzzzzzz`, home, now)?.status).toBe(
      'ready',
    );
  });

  it('says that it is about another home instead of opening the wrong door', () => {
    const other = homeMark('https://192.0.2.11:8788');
    expect(parseHandoff(formatHandoff(lock), other, now)?.status).toBe('other-home');
  });

  it('takes no command and no odd device from outside', () => {
    const wish = formatHandoff(lock).replace('unlock', 'run');
    const result = parseHandoff(wish, home, now);
    expect(result?.status === 'ready' && result.handoff.wish).toBeUndefined();
    expect(parseHandoff(formatHandoff({ ...lock, device: '../x' }), home, now)).toBeUndefined();
  });
});
