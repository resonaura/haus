/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HubSecuritySnapshot } from '@haus/core/hub';
import { defaults, type Preferences } from '@haus/core/preferences';
import type { CredentialStore } from '@haus/ha/native-types';
import type { Snapshot } from '@haus/ha/types';
import type { HubSessionManagerDependencies } from '../hub-session.js';
import type { DiscoveredServer, NativeSession } from '../types.js';

export interface HostHomeState {
  readonly session: NativeSession | null;
  readonly sessionKind: 'haus-hub' | 'home-assistant';
  readonly snapshot: Snapshot | null;
  readonly preferences: Preferences;
  readonly preferenceStatus: 'syncing' | 'synced' | 'offline';
  readonly servers: readonly DiscoveredServer[];
  readonly scanning: boolean;
  readonly busy: boolean;
  readonly offline: boolean;
  readonly pairingUrl: string | null;
  readonly error: string | null;
  readonly hubSecurity?: HubSecuritySnapshot;
}

export function createInitialHomeState(defaultTheme?: Preferences['theme']): HostHomeState {
  return {
    session: null,
    sessionKind: 'haus-hub',
    snapshot: null,
    preferences: defaultTheme ? { ...defaults, theme: defaultTheme } : defaults,
    preferenceStatus: 'offline',
    servers: [],
    scanning: false,
    busy: false,
    offline: false,
    pairingUrl: null,
    error: null,
  };
}

export function hasHaCredentialStore(
  store: HubSessionManagerDependencies['store'] & Partial<CredentialStore>,
): store is HubSessionManagerDependencies['store'] & CredentialStore {
  return (
    typeof store.loadSession === 'function' &&
    typeof store.saveSession === 'function' &&
    typeof store.clearSession === 'function' &&
    typeof store.loadHomeCache === 'function' &&
    typeof store.saveHomeCache === 'function' &&
    Boolean(store.cameraSnapshots)
  );
}
