/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ScreenPlatform } from '../platform.js';
import { screenKey } from './keys.js';
import type { KeySender } from './sender.js';

/** Turns what the remote sends into the keys that the page knows. */
export function listenToRemote(
  platform: ScreenPlatform,
  sender: KeySender,
  scope: Window = window,
): () => void {
  const listen = (event: KeyboardEvent) => {
    // What this app made itself has gone through here already.
    if (!event.isTrusted && event.keyCode === 0) return;
    const key = screenKey(platform, event.keyCode);
    if (!key) return;
    const down = event.type === 'keydown';
    if (event.key === key && key !== 'Escape') {
      if (sender.passes(key, down)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (down) sender.down(key, 'keys', event.repeat);
    else sender.up(key, 'keys');
  };
  scope.addEventListener('keydown', listen, true);
  scope.addEventListener('keyup', listen, true);
  return () => {
    scope.removeEventListener('keydown', listen, true);
    scope.removeEventListener('keyup', listen, true);
  };
}
