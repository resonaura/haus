// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GamepadInput, heldKeys, type PadState } from '../../src/screen/input/gamepad.js';
import { KEY_MAPS, screenKey, type ScreenKey } from '../../src/screen/input/keys.js';
import { listenToRemote } from '../../src/screen/input/remote.js';
import { KeySender } from '../../src/screen/input/sender.js';
import type { ScreenPlatform } from '../../src/screen/platform.js';

const pad = (
  buttons: readonly number[],
  axes: readonly number[] = [0, 0],
  mapping: GamepadMappingType = 'standard',
): PadState => ({
  connected: true,
  mapping,
  axes,
  buttons: Array.from({ length: 17 }, (_, index) => ({ pressed: buttons.includes(index) })),
});

let heard: string[] = [];
const hear = (event: KeyboardEvent) =>
  void heard.push(`${event.type === 'keydown' ? '+' : '-'}${event.key}${event.repeat ? '*' : ''}`);
beforeEach(() => {
  heard = [];
  document.body.innerHTML = '<button id="here">Here</button>';
  document.getElementById('here')?.focus();
  document.body.addEventListener('keydown', hear);
  document.body.addEventListener('keyup', hear);
});
afterEach(() => {
  document.body.removeEventListener('keydown', hear);
  document.body.removeEventListener('keyup', hear);
});

describe('keys of a remote', () => {
  it('knows Back of every maker, and the arrows of all', () => {
    const codes = (platform: ScreenPlatform, key: ScreenKey) =>
      Object.entries(KEY_MAPS[platform]).flatMap(([code, name]) =>
        name === key ? [Number(code)] : [],
      );
    expect(codes('webos', 'Escape')).toEqual([461]);
    expect(codes('tizen', 'Escape')).toEqual([10009]);
    expect(codes('xbox', 'Escape')).toEqual([196]);
    expect(codes('browser', 'Escape')).toEqual([27]);
    for (const platform of ['webos', 'tizen', 'xbox', 'browser'] as const)
      expect([13, 37, 38, 39, 40].map((code) => screenKey(platform, code))).toEqual([
        'Enter',
        'ArrowLeft',
        'ArrowUp',
        'ArrowRight',
        'ArrowDown',
      ]);
  });

  it('leaves volume, channels and the long press of Back to the TV', () => {
    for (const code of [447, 448, 449, 427, 428, 10182]) {
      expect(screenKey('tizen', code)).toBeUndefined();
      expect(screenKey('webos', code)).toBeUndefined();
    }
  });

  const send = (type: string, key: string, keyCode: number) => {
    const event = new KeyboardEvent(type, { key, keyCode, bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(event);
    return event;
  };

  it('turns Back into Escape, and leaves an arrow as it is', () => {
    const sender = new KeySender();
    const stop = listenToRemote('webos', sender);
    send('keydown', 'GoBack', 461);
    send('keyup', 'GoBack', 461);
    expect(heard).toEqual(['+Escape', '-Escape']);
    expect(send('keydown', 'ArrowUp', 38).defaultPrevented).toBe(false);
    expect(heard).toEqual(['+Escape', '-Escape', '+ArrowUp']);
    stop();
  });

  it('leaves the app only when nothing on the page wanted Back', () => {
    const sender = new KeySender();
    let left = 0;
    sender.onLeave = () => void left++;
    const stop = listenToRemote('tizen', sender);
    const open = (event: KeyboardEvent) => event.preventDefault();
    window.addEventListener('keydown', open);
    send('keydown', 'XF86Back', 10009);
    send('keyup', 'XF86Back', 10009);
    expect(left).toBe(0);
    window.removeEventListener('keydown', open);
    send('keydown', 'XF86Back', 10009);
    expect(left).toBe(1);
    stop();
  });
});

describe('a controller', () => {
  it('has its pad, its stick, A and B', () => {
    const none = new Set<ScreenKey>();
    expect([...heldKeys([pad([0, 13])], none)]).toEqual(['Enter', 'ArrowDown']);
    expect([...heldKeys([pad([1])], none)]).toEqual(['Escape']);
    expect([...heldKeys([null, pad([], [0.9, -0.3])], none)]).toEqual(['ArrowRight']);
    expect([...heldKeys([pad([], [0.1, -0.7])], none)]).toEqual(['ArrowUp']);
  });

  it('does not tremble on the edge of a stick', () => {
    expect(heldKeys([pad([], [0.5, 0])], new Set()).size).toBe(0);
    expect(heldKeys([pad([], [0.5, 0])], new Set(['ArrowRight'])).size).toBe(1);
    expect(heldKeys([pad([], [0.3, 0])], new Set(['ArrowRight'])).size).toBe(0);
  });

  it('does not guess the buttons of one that it does not know', () => {
    expect(heldKeys([pad([0], [1, 0], '')], new Set()).size).toBe(0);
  });

  const input = (sender = new KeySender()) => {
    let now = pad([]);
    const gamepad = new GamepadInput(sender, () => [now]);
    gamepad.poll(0);
    return { sender, look: (at: number, state: PadState) => ((now = state), gamepad.poll(at)) };
  };

  it('presses once, and again and again while it is held', () => {
    const { look } = input();
    look(1000, pad([13]));
    look(1016, pad([13]));
    expect(heard).toEqual(['+ArrowDown']);
    look(1500, pad([13]));
    look(1650, pad([13]));
    look(1660, pad([]));
    expect(heard).toEqual(['+ArrowDown', '+ArrowDown*', '+ArrowDown*', '-ArrowDown']);
  });

  it('presses a button of the page with A', () => {
    let clicks = 0;
    document.getElementById('here')?.addEventListener('click', () => void clicks++);
    const { look } = input();
    look(1000, pad([0]));
    look(1100, pad([]));
    expect(clicks).toBe(1);
  });

  it('ignores a button that was already down when the page came', () => {
    const { look } = input();
    look(100, pad([0]));
    look(800, pad([0]));
    expect(heard).toEqual([]);
    look(900, pad([]));
    look(1000, pad([0]));
    expect(heard).toEqual(['+Enter']);
  });

  it('counts one press once when a console tells of it as a key too', () => {
    const { sender, look } = input();
    look(1000, pad([13]));
    const stop = listenToRemote('xbox', sender);
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Unidentified',
        keyCode: 204,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(heard).toEqual(['+ArrowDown']);
    stop();
  });
});
