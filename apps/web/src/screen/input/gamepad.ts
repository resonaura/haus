/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ScreenKey } from './keys.js';
import type { KeySender } from './sender.js';

/** Buttons of the standard mapping of the Gamepad API: A, B and the pad. */
const BUTTONS: readonly (readonly [number, ScreenKey])[] = [
  [0, 'Enter'],
  [1, 'Escape'],
  [12, 'ArrowUp'],
  [13, 'ArrowDown'],
  [14, 'ArrowLeft'],
  [15, 'ArrowRight'],
];
/** A stick counts from here, and until it is back under the second. In between it stays as it is. */
const PUSHED = 0.6;
const RESTING = 0.4;
const FIRST_REPEAT_MS = 450;
const REPEAT_MS = 130;
/** A button that is down this early was pressed on the page before, and means nothing here. */
const ARRIVING_MS = 300;

export type PadState = Pick<Gamepad, 'connected' | 'mapping' | 'axes'> & {
  readonly buttons: readonly { readonly pressed: boolean }[];
};

/** What is held down on the controllers. `before` keeps a stick from trembling on its edge. */
export function heldKeys(
  pads: readonly (PadState | null)[],
  before: ReadonlySet<ScreenKey>,
): Set<ScreenKey> {
  const held = new Set<ScreenKey>();
  for (const pad of pads) {
    // Another mapping has its buttons in other places, and a wrong one could open a door.
    if (!pad?.connected || pad.mapping !== 'standard') continue;
    for (const [button, key] of BUTTONS) if (pad.buttons[button]?.pressed) held.add(key);
    const [x = 0, y = 0] = pad.axes;
    const [along, size, key]: [number, number, ScreenKey] =
      Math.abs(x) > Math.abs(y)
        ? [x, Math.abs(x), x > 0 ? 'ArrowRight' : 'ArrowLeft']
        : [y, Math.abs(y), y > 0 ? 'ArrowDown' : 'ArrowUp'];
    if (along !== 0 && size >= (before.has(key) ? RESTING : PUSHED)) held.add(key);
  }
  return held;
}

/** Watches the controllers while there is one, and presses the keys they mean. */
export class GamepadInput {
  private readonly since = new Map<ScreenKey, number>();
  private frame: number | undefined;
  private begun: number | undefined;
  private readonly old = new Set<ScreenKey>();

  constructor(
    private readonly sender: KeySender,
    private readonly read: () => readonly (PadState | null)[] = () =>
      navigator.getGamepads ? [...navigator.getGamepads()] : [],
  ) {}

  /** One look at the controllers. */
  poll(now: number): void {
    const held = heldKeys(this.read(), new Set(this.since.keys()));
    for (const key of this.since.keys()) {
      if (held.has(key)) continue;
      this.since.delete(key);
      this.sender.up(key, 'pad');
    }
    this.begun ??= now;
    if (now - this.begun < ARRIVING_MS) for (const key of held) this.old.add(key);
    for (const key of this.old) if (!held.delete(key)) this.old.delete(key);
    for (const key of held) {
      const next = this.since.get(key);
      if (next !== undefined && now < next) continue;
      this.since.set(key, now + (next === undefined ? FIRST_REPEAT_MS : REPEAT_MS));
      this.sender.down(key, 'pad', next !== undefined);
    }
  }

  private readonly tick = (now: number): void => {
    this.poll(now);
    this.frame = this.read().some((pad) => pad?.connected)
      ? requestAnimationFrame(this.tick)
      : undefined;
  };

  private readonly begin = (): void => {
    this.frame ??= requestAnimationFrame(this.tick);
  };

  /** Nothing is held any more, as when the screen goes away. */
  release(): void {
    this.since.clear();
    this.begun = undefined;
  }

  start(scope: Window = window): () => void {
    scope.addEventListener('gamepadconnected', this.begin);
    // A controller that was there before the page is told of only when it is used.
    this.begin();
    return () => {
      scope.removeEventListener('gamepadconnected', this.begin);
      if (this.frame !== undefined) cancelAnimationFrame(this.frame);
      this.frame = undefined;
      this.release();
    };
  }
}
