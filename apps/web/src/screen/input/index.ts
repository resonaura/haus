/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ScreenPlatform } from '../platform.js';
import { GamepadInput } from './gamepad.js';
import { listenToRemote } from './remote.js';
import { KeySender } from './sender.js';

export interface ScreenInput {
  /** What Back does when nothing on the page wanted it. */
  onLeave(leave: (() => void) | undefined): void;
  /** Forgets what is held down. */
  release(): void;
}

/** Remotes, keyboards and controllers, all as the few keys that the page is used with. */
export function startInput(platform: ScreenPlatform): ScreenInput {
  const sender = new KeySender();
  const gamepad = new GamepadInput(sender);
  listenToRemote(platform, sender);
  gamepad.start();
  return {
    onLeave: (leave) => {
      sender.onLeave = leave;
    },
    release: () => {
      sender.release();
      gamepad.release();
    },
  };
}
