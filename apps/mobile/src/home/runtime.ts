/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { Preferences } from '@haus/core/preferences';
import type { HausHomeStore } from '@haus/ha/store';
import type { HaSession } from '../storage/mobile-persistence.js';

export interface MobileHomeRuntime {
  store: HausHomeStore;
  session: HaSession;
  readonly preferences: Preferences;
  subscribePairing?: (listener: () => void) => () => void;
  subscribePreferences(listener: () => void): () => void;
  patchPreferences?: (patch: Partial<Preferences>) => Promise<void>;
  requestHub?: (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Record<string, unknown>,
  ) => Promise<unknown>;
  setActive(active: boolean): void;
  reconnect(): Promise<void>;
  logout(): Promise<void>;
  dispose(): void;
}
