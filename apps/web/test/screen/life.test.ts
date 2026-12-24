// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cameFromPackage,
  findHub,
  hubOrigin,
  hubPage,
  rememberedHub,
  rememberHub,
} from '../../src/screen/address.js';
import { followScreen } from '../../src/screen/life.js';
import { closeScreen, screenPlatform } from '../../src/screen/platform.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the address of a hub', () => {
  it('is the hub’s own port unless another one was typed', () => {
    expect(hubOrigin('192.168.1.5')).toBe('http://192.168.1.5:4287');
    expect(hubOrigin(' 192.168.1.5:8790 ')).toBe('http://192.168.1.5:8790');
    expect(hubOrigin('192.168.1.5:80')).toBe('http://192.168.1.5');
    expect(hubOrigin('https://hub.example')).toBe('https://hub.example');
  });

  it('is never something that could run or carry a password', () => {
    for (const text of ['', '1.2.3.4:99999', 'http://a:b@hub', 'ftp://hub'])
      expect(hubOrigin(text) ?? '').not.toMatch(/@|^ftp|99999/);
    expect(hubOrigin('http://a:b@hub')).toBeUndefined();
    expect(hubOrigin('')).toBeUndefined();
  });

  it('is remembered, and a broken memory is no hub', () => {
    rememberHub(localStorage, 'http://192.168.1.5:4287');
    expect(rememberedHub(localStorage)).toBe('http://192.168.1.5:4287');
    rememberHub(localStorage, undefined);
    expect(rememberedHub(localStorage)).toBeUndefined();
    const broken = {
      getItem: () => {
        throw new Error('no storage');
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(rememberedHub(broken)).toBeUndefined();
  });

  it('leads to the page for TVs, which knows that a package is behind it', () => {
    const page = new URL(hubPage('http://192.168.1.5:4287', 7));
    expect(page.pathname).toBe('/tv/index.html');
    expect(cameFromPackage(page.search)).toBe(true);
    expect(cameFromPackage('?tv=1')).toBe(false);
  });

  it('is a hub only when it answers as one', async () => {
    const answer = (body: string) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(body)),
      );
    answer('{"status":"ok"}');
    expect(await findHub('http://hub')).toBe(true);
    answer('<html>a router</html>');
    expect(await findHub('http://hub')).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('refused'))),
    );
    expect(await findHub('http://hub')).toBe(false);
  });
});

describe('a TV that goes away and comes back', () => {
  const setup = () => {
    let time = 0;
    let hidden = false;
    const calls: string[] = [];
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    const stop = followScreen(
      { onAway: () => calls.push('away'), onStale: () => calls.push('stale') },
      document,
      () => time,
    );
    const turn = (next: boolean, at: number) => {
      hidden = next;
      time = at;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    return { calls, turn, stop };
  };

  it('asks again for what is old, and not after a short look elsewhere', () => {
    const { calls, turn, stop } = setup();
    turn(true, 1000);
    turn(false, 6000);
    expect(calls).toEqual(['away']);
    turn(true, 10_000);
    turn(true, 20_000);
    turn(false, 45_000);
    expect(calls).toEqual(['away', 'away', 'stale']);
    stop();
  });

  it('stops what plays, and goes on only with that', () => {
    document.body.innerHTML = '<video id="on"></video><video id="off"></video>';
    const played: string[] = [];
    for (const video of document.querySelectorAll('video')) {
      Object.defineProperty(video, 'paused', { value: video.id === 'off' });
      video.pause = () => void played.push(`pause ${video.id}`);
      video.play = async () => void played.push(`play ${video.id}`);
    }
    const { turn, stop } = setup();
    turn(true, 0);
    turn(false, 1000);
    expect(played).toEqual(['pause on', 'play on']);
    stop();
  });
});

describe('whose screen it is', () => {
  it('reads the name that each maker writes', () => {
    expect(screenPlatform('Mozilla/5.0 (Web0S; Linux/SmartTV) Chrome/87.0.4280.88')).toBe('webos');
    expect(screenPlatform('Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) 85.0.4183.93/6.5 TV')).toBe(
      'tizen',
    );
    expect(
      screenPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox One) Edg/140'),
    ).toBe('xbox');
    expect(screenPlatform('Mozilla/5.0 (Macintosh) Chrome/140')).toBe('browser');
  });

  it('closes a Samsung app as Samsung asks for', () => {
    const exit = vi.fn();
    vi.stubGlobal('tizen', { application: { getCurrentApplication: () => ({ exit }) } });
    closeScreen('tizen');
    expect(exit).toHaveBeenCalledOnce();
  });
});
