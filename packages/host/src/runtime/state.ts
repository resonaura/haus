/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CapabilityManifest } from '@haus/core/capabilities';
import type { HubSecuritySnapshot } from '@haus/core/hub';
import { defaults, type Preferences } from '@haus/core/preferences';
import type { CredentialStore } from '@haus/ha/native-types';
import type { HomeAssistantConnection } from '@haus/ha/native/connection';
import type { Snapshot } from '@haus/ha/types';
import type { HttpFetch } from '@haus/ipc/http';
import type { HubSessionManagerDependencies } from '../hub-session.js';
import { FULL_RIGHTS, type HomeRights } from '../home/rights.js';
import type { HubConnection } from '../hub/connection.js';
import type { DiscoveredServer, NativeSession } from '../types.js';

export interface HostHomeBrandIconsContext {
  readonly sessionKind: () => 'haus-hub' | 'home-assistant';
  readonly isConnected: () => boolean;
  readonly hubConnection: HubConnection;
  readonly haConnection?: HomeAssistantConnection;
  readonly subscribeInvalidation: (listener: (revision?: string) => void) => () => void;
}

export interface HostHomeRuntimeOptions<TBrandIcons = undefined> {
  readonly stateDirectory: string;
  readonly runtimeLabel?: string;
  readonly openBrowser?: (url: string, hub: string) => Promise<void>;
  readonly onMediaMeters?: (
    stateChanges: Readonly<Record<string, Record<string, unknown>>> | undefined,
  ) => void;
  readonly createBrandIcons?: (context: HostHomeBrandIconsContext) => TBrandIcons;
}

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
  readonly capabilities?: CapabilityManifest;
  /** What the person may do here. The hub checks again, whatever this says. */
  readonly rights: HomeRights;
}

export interface HostHomeAppearance {
  readonly theme: Preferences['theme'];
  save(theme: Preferences['theme']): Promise<void>;
}

export function createHostScopedFetch(
  fetchFn: HttpFetch | undefined,
  lifetime: AbortSignal,
): HttpFetch {
  const resolvedFetch: HttpFetch = fetchFn ?? globalThis.fetch.bind(globalThis);
  return (input, init) =>
    resolvedFetch(input, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([lifetime, init?.signal ?? AbortSignal.timeout(10000)]),
    });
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
    rights: FULL_RIGHTS,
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
