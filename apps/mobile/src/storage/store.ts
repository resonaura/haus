/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { StringKeyValueStore } from './mobile-persistence';

/** Session-only storage: nothing reaches the disk, so nothing is left unencrypted. */
export class MemoryStringStore implements StringKeyValueStore {
  private readonly values = new Map<string, string>();

  getString(key: string): string | undefined {
    return this.values.get(key);
  }

  set(key: string, value: string): void {
    this.values.set(key, value);
  }

  remove(key: string): boolean {
    return this.values.delete(key);
  }
}

/**
 * Opens native storage only when the installed binary contains it. Expo Go and development builds
 * made before Nitro was added do not; they get session-only storage and one warning. Errors from a
 * present native module still propagate.
 */
export function createStoreOpener<Options>(dependencies: {
  available(): boolean;
  openNative(options: Options): StringKeyValueStore;
  warn(message: string): void;
}): (options: Options) => StringKeyValueStore {
  let warned = false;
  return (options) => {
    if (dependencies.available()) return dependencies.openNative(options);
    if (!warned) {
      warned = true;
      dependencies.warn(
        'This app binary has no NitroModules (Expo Go or an outdated development build). ' +
          'Haptic settings and the offline home cache last only until the app closes, and local ' +
          'discovery is unavailable. Install a new development build: see apps/mobile/README.md.',
      );
    }
    return new MemoryStringStore();
  };
}
