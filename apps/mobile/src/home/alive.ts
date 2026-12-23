/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createNativePlatform } from '../platform/native';
import { MobileRuntime } from './runtime';

let alive: { readonly runtime: MobileRuntime; holders: number } | undefined;

/**
 * The one runtime of this process. The screen and the system, when it wakes the app, share it: two
 * of them would renew the same session at once, and the hub would end it.
 */
export function holdRuntime(): { readonly runtime: MobileRuntime; readonly release: () => void } {
  alive ??= { runtime: new MobileRuntime(createNativePlatform()), holders: 0 };
  const held = alive;
  held.holders++;
  let released = false;
  return {
    runtime: held.runtime,
    release: () => {
      if (released) return;
      released = true;
      if (--held.holders > 0) return;
      held.runtime.dispose();
      if (alive === held) alive = undefined;
    },
  };
}
