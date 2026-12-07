/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  decodeSharedPreferences,
  mergePreferencePatch,
  PreferenceSync,
  sanitizePreferences,
  sharedPreferences,
  type Preferences,
} from '@haus/core/preferences';
import type { AlertsTransport, CameraPreviewSnapshot } from '@haus/core/transport';
import type { HomeAssistantConnection } from '@haus/ha/native/connection';
import {
  applyHaStateChangedEvent,
  applyHaStateDeltaToSnapshot,
  extractHaStateChangedDelta,
  readHaSnapshot,
  type HaStateChangedDelta,
} from '@haus/ha/snapshot';
import type { Snapshot } from '@haus/ha/types';
import { getSharedCameraSnapshotWorker } from '@haus/media/camera';
import { HelperLive } from '../helper-live.js';
import { HausHelper } from '../helper.js';
import type { HubConnection } from '../hub/connection.js';
import { hubConnLog, observeDesktopOperation } from '../logging/logger.js';
import type { NativeEvent } from '../types.js';
import { createHostManagementPort } from './media-bridge.js';
import { createInitialHomeState, hasHaCredentialStore, type HostHomeState } from './state.js';

export {
  applyHaStateChangedEvent,
  applyHaStateDeltaToSnapshot,
  createHostManagementPort,
  createInitialHomeState,
  decodeSharedPreferences,
  extractHaStateChangedDelta,
  hasHaCredentialStore,
  mergePreferencePatch,
  type HaStateChangedDelta,
  type HostHomeState,
};

export function createHostCameraHelper(options: {
  readonly hub: string;
  readonly sessionKind: () => 'haus-hub' | 'home-assistant';
  readonly isConnected: () => boolean;
  readonly currentUrl: () => string | undefined;
  readonly scope: () => string | undefined;
  readonly hubConnection: HubConnection;
  readonly request: <T = unknown>(message: Record<string, unknown>) => Promise<T>;
}): HausHelper {
  const checkHub = () => {
    if (options.scope() !== options.hub) throw new Error('The connected home changed.');
  };
  return new HausHelper({
    isHub: options.sessionKind() === 'haus-hub',
    serverUrl: options.hub,
    credentialScope: options.hub,
    get connected() {
      return options.isConnected() && options.currentUrl() === options.hub;
    },
    async addonSurface() {
      checkHub();
      if (options.sessionKind() === 'home-assistant') {
        throw new Error('Add-on surfaces require a Haus Hub connection.');
      }
      const surface = await options.hubConnection.addonSurface();
      if (surface.url !== `${options.hub}/`) throw new Error('The connected home changed.');
      return surface;
    },
    request(message) {
      checkHub();
      return options.request(message);
    },
  });
}

export function createHostPreferenceSync(options: {
  readonly getPreferences: () => Preferences;
  readonly applyPreferences: (next: Preferences) => void;
  readonly connection: HubConnection;
  readonly onStatus: (status: 'syncing' | 'synced' | 'offline') => void;
}): PreferenceSync {
  return new PreferenceSync({
    local: () => sharedPreferences(options.getPreferences()),
    apply: (patch) =>
      options.applyPreferences(sanitizePreferences({ ...options.getPreferences(), ...patch })),
    read: async () => decodeSharedPreferences(await options.connection.readPreferences()),
    write: async (revision, patch) =>
      decodeSharedPreferences(await options.connection.writePreferences(revision, patch)),
    status: options.onStatus,
    seedMissing: false,
  });
}

export function startHostPreferencePoll(
  sync: PreferenceSync,
  isConnected: () => boolean,
  intervalMs: number,
): ReturnType<typeof setInterval> {
  const timer = setInterval(() => {
    if (isConnected()) void sync.sync();
  }, intervalMs);
  timer.unref();
  return timer;
}

export function createHostPreferenceSession(
  options: Parameters<typeof createHostPreferenceSync>[0] & { readonly intervalMs: number },
): { sync(): Promise<void>; stop(): void } {
  const sync = createHostPreferenceSync(options);
  const timer = startHostPreferencePoll(
    sync,
    () => options.connection.connected,
    options.intervalMs,
  );
  return {
    sync: () => sync.sync(),
    stop: () => {
      sync.stop();
      clearInterval(timer);
    },
  };
}

export function handleHaRuntimeEvent(
  event: NativeEvent,
  ha: HomeAssistantConnection,
  currentSnapshot: () => Snapshot | null,
  onSnapshot: (snapshot: Snapshot) => void,
  onOffline: () => void,
  onStateDelta?: (delta: HaStateChangedDelta) => void,
): void {
  if (event.type === 'connection' && event.status !== 'connected') onOffline();
  if (event.type === 'connection' && event.status === 'connected') {
    void readHaSnapshot(ha).then(onSnapshot, onOffline);
  }
  if (event.type === 'ha-event' && event.event.event_type === 'state_changed') {
    const delta = extractHaStateChangedDelta(event.event);
    if (!delta) return;
    if (onStateDelta) {
      onStateDelta(delta);
      return;
    }
    const snapshot = currentSnapshot();
    if (snapshot) onSnapshot(applyHaStateDeltaToSnapshot(snapshot, delta));
  }
}

export async function readHostCameraSnapshot(
  sessionKind: 'haus-hub' | 'home-assistant',
  hubConnection: HubConnection,
  haConnection: HomeAssistantConnection | undefined,
  entityId: string,
  allowWorker = false,
  cachedOnly = false,
): Promise<CameraPreviewSnapshot | null> {
  return observeDesktopOperation('haus:camera-snapshot', async () => {
    if (cachedOnly) {
      const last =
        sessionKind === 'home-assistant' && haConnection
          ? await haConnection.cameraLastSnapshot(entityId)
          : await hubConnection.cameraLastSnapshot(entityId);
      if (last) return { ...last, fresh: false };
    }
    if (sessionKind === 'haus-hub' && allowWorker && !cachedOnly) {
      const token = hubConnection.getBearerToken();
      const url = hubConnection.serverUrl;
      const homeId = hubConnection.credentialScope;
      if (token && url && homeId) {
        const workerResult = await getSharedCameraSnapshotWorker().fetchSnapshot(
          url,
          token,
          homeId,
          entityId,
        );
        if (workerResult) return { ...workerResult, image: workerResult.filePath };
      }
    }
    const frame =
      sessionKind === 'home-assistant' && haConnection
        ? await haConnection.cameraLastSnapshot(entityId)
        : await hubConnection.cameraSnapshot(entityId, cachedOnly);
    if (!frame) return null;
    return 'fresh' in frame && typeof frame.fresh === 'boolean'
      ? { ...frame, fresh: frame.fresh }
      : frame.image;
  });
}

export function readHostStatistics(
  connected: boolean,
  message: Record<string, unknown>,
  request: <T = unknown>(msg: Record<string, unknown>) => Promise<T>,
): Promise<unknown> {
  if (!connected) return Promise.reject(new Error('Reconnect to the Hub.'));
  if (
    ![
      'recorder/list_statistic_ids',
      'recorder/statistics_during_period',
      'history/history_during_period',
    ].includes(String(message.type))
  ) {
    return Promise.reject(new Error('Unsupported statistics request.'));
  }
  return request(message);
}

export function createHostAlertsTransport(options: {
  readonly sessionKind: () => 'haus-hub' | 'home-assistant';
  readonly isConnected: () => boolean;
  readonly request: <T = unknown>(message: Record<string, unknown>) => Promise<T>;
  readonly hubConnection: HubConnection;
}): AlertsTransport {
  return {
    get connected() {
      return options.isConnected();
    },
    get supportsPairingRequests() {
      return options.sessionKind() === 'haus-hub';
    },
    get reportNotificationLoadError() {
      return options.sessionKind() === 'home-assistant';
    },
    request: (message) => options.request(message),
    management: (input) => options.hubConnection.management(input),
  };
}

export function createHostHubLiveClient(options: {
  readonly enabled: boolean;
  readonly isHubSession: () => boolean;
  readonly hubConnection: HubConnection;
  readonly syncPreferences: () => void;
  readonly onMediaMeters?: (
    stateChanges: Readonly<Record<string, Record<string, unknown>>> | undefined,
  ) => void;
}): HelperLive | undefined {
  if (!options.enabled) return undefined;
  return new HelperLive(
    async () => {
      const url = options.hubConnection.serverUrl;
      const token = options.hubConnection.getBearerToken();
      if (!url || !token) throw new Error('Hub live stream requires a Hub session.');
      return { url, token };
    },
    () => (options.isHubSession() ? options.hubConnection.serverUrl : undefined),
    (event) => {
      if (event.type !== 'helper-live' || !event.online) return;
      if (!options.isHubSession() || !options.hubConnection.connected) return;
      if (event.topic === 'media-meters') {
        options.onMediaMeters?.(event.stateChanges);
        return;
      }
      if (event.topic === 'devices' && event.stateChanges && !event.registryChanged) {
        options.hubConnection.applyLiveStateChanges(event.stateChanges);
        return;
      }
      if (['devices', 'scenes', 'apps', 'home'].includes(event.topic ?? '')) {
        void options.hubConnection
          .refresh(Boolean(event.registryChanged) || event.topic === 'scenes')
          .catch((err) =>
            hubConnLog.warnThrottled('live-refresh', 'Live refresh deferred', 15_000, err),
          );
      }
      if (event.topic === 'preferences' || !event.topic || event.topic === 'home') {
        options.syncPreferences();
      }
    },
  );
}

export function createHostRuntimePorts(options: {
  readonly sessionKind: () => 'haus-hub' | 'home-assistant';
  readonly isConnected: () => boolean;
  readonly request: <T = unknown>(message: Record<string, unknown>) => Promise<T>;
  readonly hubConnection: HubConnection;
  readonly haConnection?: HomeAssistantConnection;
  readonly liveEnabled: boolean;
  readonly syncPreferences: () => void;
  readonly onMediaMeters?: (
    stateChanges: Readonly<Record<string, Record<string, unknown>>> | undefined,
  ) => void;
}) {
  return {
    alertsTransport: createHostAlertsTransport(options),
    managementPort: createHostManagementPort(options),
    hubLive: createHostHubLiveClient({
      enabled: options.liveEnabled,
      isHubSession: () => options.sessionKind() === 'haus-hub',
      hubConnection: options.hubConnection,
      syncPreferences: options.syncPreferences,
      onMediaMeters: options.onMediaMeters,
    }),
  };
}
