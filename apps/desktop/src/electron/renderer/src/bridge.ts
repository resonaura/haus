/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useState } from 'react';
import type { CameraStreamPort } from '@haus/client/camera';
import type { ClientLiveHomeRuntime, ClientPlatformPort } from '@haus/client/home';
import type { ClientSystemAudioProps } from '@haus/client/media';
import type { HostMediaManagementPort } from '@haus/core/media';
import { defaults } from '@haus/core/preferences';
import type {
  AddClusterHubSubmitResult,
  AlertsTransport,
  ClientTerminalPort,
  ClusterMeshStatusView,
  DiscoveredClusterHubCandidate,
  ServerSummaryRecord,
} from '@haus/core/transport';
import type { Area } from '@haus/ha/types';
import type { MoveResult, RegistryController } from '@haus/ha/ui/registry';
import { DEFAULT_HAPTICS } from '@kgx/haptics';
import { TouchBarController } from '@kgx/touchbar';
import {
  ingestHubMediaMetersStateChanges,
  type BrandIconPort,
  type PortableServersManagementPort,
  type SystemDriverUiStatus,
} from '@haus/ui/components';
import type { HapticPort, HapticState } from '@kgx/haptics';
import { openBrowserTalk } from '@haus/ui/web';
import type { ElectronWindowChrome } from '@kgx/host-electron/shared';
import type { ElectronHostState, HausElectronBridge } from '../../shared/electron-bridge.js';

function createInitialState(): ElectronHostState {
  return {
    session: null,
    sessionKind: 'haus-hub',
    snapshot: null,
    preferences: defaults,
    preferenceStatus: 'offline',
    servers: [],
    scanning: false,
    busy: false,
    offline: false,
    pairingUrl: null,
    error: null,
  };
}

function createLeaseId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `lease-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function fetchMediaThumbnail(eventId: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(`haus-media://recordings/${encodeURIComponent(eventId)}/thumbnail`, {
    signal,
  });
  if (!response.ok) throw new Error('Thumbnail unavailable.');
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Invalid thumbnail.'));
    reader.onerror = () => reject(new Error('Could not decode thumbnail.'));
    reader.readAsDataURL(blob);
  });
}

export interface ElectronClientContext {
  readonly runtime: ClientLiveHomeRuntime;
  readonly registry: Pick<
    RegistryController,
    'saveRoom' | 'deleteRoom' | 'moveDevices' | 'updateDevice' | 'updateEntity'
  >;
  readonly alertsTransport: AlertsTransport;
  readonly managementPort: HostMediaManagementPort;
  readonly serversPort: PortableServersManagementPort;
  readonly terminalPort: ClientTerminalPort;
  readonly brandIcons: BrandIconPort;
  readonly haptics: HapticPort;
  readonly streams: CameraStreamPort;
  readonly touchBar: TouchBarController;
  readonly requestRpc: <T = unknown>(message: Record<string, unknown>) => Promise<T>;
  readonly getPlatform: (chrome: ElectronWindowChrome) => ClientPlatformPort;
  dispose(): void;
}

export function createElectronClientBridge(electron: HausElectronBridge): ElectronClientContext {
  let state: ElectronHostState = createInitialState();
  const stateListeners = new Set<() => void>();
  const publishState = (next: ElectronHostState) => {
    state = next;
    for (const listener of stateListeners) listener();
  };

  let hapticState: HapticState = {
    preferences: DEFAULT_HAPTICS,
    capability: 'unsupported',
    description: 'Checking haptic capability…',
  };
  const hapticListeners = new Set<() => void>();
  const publishHaptics = (next: HapticState) => {
    hapticState = next;
    for (const listener of hapticListeners) listener();
  };

  const stopState = electron.onState(publishState);
  const stopHaptics = electron.onHapticsChanged(publishHaptics);
  const stopMeters = electron.onMediaMeters((changes) => ingestHubMediaMetersStateChanges(changes));
  void electron.getState().then(publishState, () => undefined);
  void electron.hapticsGet().then(publishHaptics, () => undefined);

  const touchBar = new TouchBarController();
  const stopTouchBarOut = touchBar.subscribe(() => {
    electron.touchBarUpdate(touchBar.getSnapshot());
  });
  const stopTouchBarIn = electron.onTouchBarAction((evt) => {
    touchBar.dispatch(evt.id, evt.revision);
  });

  const registry: ElectronClientContext['registry'] = {
    saveRoom: (value, id) => electron.registry({ op: 'saveRoom', value, id }) as Promise<Area>,
    deleteRoom: (id) => electron.registry({ op: 'deleteRoom', id }) as Promise<void>,
    moveDevices: (plan) => electron.registry({ op: 'moveDevices', plan }) as Promise<MoveResult[]>,
    updateDevice: (id, patch) =>
      electron.registry({ op: 'updateDevice', id, patch }) as Promise<void>,
    updateEntity: (id, patch) =>
      electron.registry({ op: 'updateEntity', id, patch }) as Promise<void>,
  };

  const alertsTransport: AlertsTransport = {
    get connected() {
      return Boolean(state.session && !state.offline);
    },
    get supportsPairingRequests() {
      return state.sessionKind === 'haus-hub';
    },
    get reportNotificationLoadError() {
      return state.sessionKind === 'home-assistant';
    },
    request: (message) => electron.requestRpc(message),
    management: (input) => electron.alertsManagement(input),
  };

  const managementPort: HostMediaManagementPort = {
    management: (input) => electron.management(input),
    callService: (action) => electron.callService(action),
    startSystemAudio: (routeId, onError, onDiagnostics) => {
      const stopEvents = electron.onSystemAudioEvent((event) => {
        if (event.type === 'error' && event.routeId === routeId) onError(new Error(event.message));
        else if (event.type === 'diagnostics' && event.routeId === routeId) {
          onDiagnostics?.(event.diagnostics);
        }
      });
      void electron.systemAudioStartRoute(routeId).catch(onError);
      return () => {
        stopEvents();
        void electron.systemAudioStopRoute(routeId).catch(() => undefined);
      };
    },
  };

  const serversPort: PortableServersManagementPort = {
    loadServers: () => electron.servers({ op: 'loadServers' }) as Promise<ServerSummaryRecord[]>,
    setServerEnabled: (serverId, enabled) =>
      electron.servers({ op: 'setServerEnabled', serverId, enabled }) as Promise<void>,
    setStorageLimit: (serverId, local, limitBytes) =>
      electron.servers({ op: 'setStorageLimit', serverId, local, limitBytes }) as Promise<void>,
    removeServer: (serverId, kind) =>
      electron.servers({ op: 'removeServer', serverId, kind }) as Promise<void>,
    loadCluster: () =>
      electron.servers({ op: 'loadCluster' }) as Promise<ClusterMeshStatusView | undefined>,
    transferLeadership: (targetHubId) =>
      electron.servers({ op: 'transferLeadership', targetHubId }) as Promise<void>,
    rebalanceCluster: () => electron.servers({ op: 'rebalanceCluster' }) as Promise<void>,
    reconcileCluster: () => electron.servers({ op: 'reconcileCluster' }) as Promise<void>,
    discoverCandidateHubs: () =>
      electron.servers({ op: 'discoverCandidateHubs' }) as Promise<DiscoveredClusterHubCandidate[]>,
    enrollHub: (input) =>
      electron.servers({ op: 'enrollHub', input }) as Promise<AddClusterHubSubmitResult>,
  };

  const terminalPort: ClientTerminalPort = {
    open: (req) => electron.terminalOpen(req),
    write: (sessionId, data) => electron.terminalWrite(sessionId, data),
    resize: (sessionId, cols, rows) => electron.terminalResize(sessionId, cols, rows),
    ack: (sessionId, bytes) => electron.terminalAck(sessionId, bytes),
    close: (sessionId) => electron.terminalClose(sessionId),
    subscribe: (listener) => electron.onTerminalEvent(listener),
  };

  const brandIcons: BrandIconPort = {
    resolveTile: (kind, id, style, hint) => electron.brandIconTile(kind, id, style, hint),
    resolveSource: (kind, id, dark, hint) => electron.brandIconSource(kind, id, dark, hint),
    subscribeInvalidation: (listener) => electron.onBrandInvalidated(listener),
  };

  const haptics: HapticPort = {
    getSnapshot: () => hapticState,
    subscribe: (listener) => {
      hapticListeners.add(listener);
      return () => {
        hapticListeners.delete(listener);
      };
    },
    update: async (patch) => {
      publishHaptics(await electron.hapticsUpdate(patch));
    },
    perform: (kind) => electron.hapticsPerform(kind),
  };

  const lease = (hub: string, id: string, action: 'hold' | 'prewarm', signal: AbortSignal) => {
    const leaseId = createLeaseId();
    let released = false;
    const stop = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', stop);
      void electron.cameraWarm(hub, id, 'release', leaseId).catch(() => undefined);
    };
    signal.addEventListener('abort', stop, { once: true });
    void electron.cameraWarm(hub, id, action, leaseId).catch(() => undefined);
    return stop;
  };

  const unsupportedFrames = () => ({
    [Symbol.asyncIterator]: () => ({
      next: () =>
        Promise.reject(new Error('Electron camera playback uses hardware video elements.')),
    }),
  });

  const streams: CameraStreamPort = {
    hold: (hub, id, signal) => lease(hub, id, 'hold', signal),
    prewarm: (hub, id, signal) => lease(hub, id, 'prewarm', signal),
    open: unsupportedFrames,
    openRecording: unsupportedFrames,
    thumbnail: (_hub, eventId, signal) => fetchMediaThumbnail(eventId, signal),
    talk: (hub, cameraId) => ({
      open: (signal) =>
        openBrowserTalk(
          {
            start: () => electron.talkStart(hub, cameraId),
            write: (bytes) => electron.talkWrite(bytes),
            stop: () => electron.talkStop(),
          },
          signal,
        ),
    }),
  };

  const runtime: ClientLiveHomeRuntime = {
    subscribe: (listener) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    registry,
    alertsTransport,
    managementPort,
    readStatistics: (msg) => electron.readStatistics(msg),
    readCameraSnapshot: (id, cachedOnly) => electron.readCameraSnapshot(id, cachedOnly),
    applySceneEntities: (entities) => electron.applySceneEntities(entities),
    createCameraViewer: (hub) => ({
      request: (input) => electron.helperRequest(hub, input),
      clear: () => undefined,
    }),
    start: () => electron.start(),
    scan: (explicitHa) => electron.scan(explicitHa),
    connect: (address, code, explicitHa) => electron.connect(address, code, explicitHa),
    cancelPairing: () => void electron.cancelPairing(),
    reconnect: () => electron.reconnect(),
    disconnect: () => electron.disconnect(),
    controlDevice: (target, intent, value) => electron.controlDevice(target, intent, value),
    setFavorite: (id, favorite) => electron.setFavorite(id, favorite),
    setTheme: (theme) => electron.setTheme(theme),
    setLightGrouping: (enabled) => electron.setLightGrouping(enabled),
    savePreferences: (patch) => electron.savePreferences(patch),
    resetSeparatedLightGroups: () => electron.resetSeparatedLightGroups(),
    openDeviceAddress: (url) => electron.openDeviceAddress(url),
  };

  return {
    runtime,
    registry,
    alertsTransport,
    managementPort,
    serversPort,
    terminalPort,
    brandIcons,
    haptics,
    streams,
    touchBar,
    requestRpc: (msg) => electron.requestRpc(msg),
    getPlatform: (chrome) => ({
      haptics,
      windowControls: chrome.controls,
      trafficLights: chrome.trafficLights,
      preferNativeContextMenu: chrome.platform === 'darwin',
      isFullscreen: () => chrome.fullscreen,
      toggleFullscreen: () => void electron.windowAction('fullscreen'),
      openExternal: (url) => electron.openExternal(url),
      clipboard: {
        readText: () => electron.clipboardRead(),
        writeText: (text) => electron.clipboardWrite(text),
      },
      showContextMenu: (items) => electron.showContextMenu(items),
      pickTextFile: (options) => electron.pickTextFile(options),
    }),
    dispose() {
      stopState();
      stopHaptics();
      stopMeters();
      stopTouchBarOut();
      stopTouchBarIn();
      touchBar.close();
      stateListeners.clear();
      hapticListeners.clear();
    },
  };
}

export function useElectronSystemAudio(
  electron: HausElectronBridge | undefined,
): ClientSystemAudioProps | undefined {
  const [status, setStatus] = useState<SystemDriverUiStatus | undefined>();
  const [activeRouteId, setActiveRouteId] = useState<string | undefined>();

  useEffect(() => {
    if (!electron) return;
    let alive = true;
    void electron.systemAudioStatus().then(
      (initial) => {
        if (alive) setStatus(initial);
      },
      () => undefined,
    );
    const stop = electron.onSystemAudioEvent((event) => {
      if (!alive) return;
      if (event.type === 'status') setStatus(event.status);
      else if (event.type === 'error') {
        setStatus((prev) => ({
          platform: prev?.platform ?? electron.platform,
          state: 'degraded',
          coreAudioPresent: prev?.coreAudioPresent ?? false,
          isDefaultOutput: prev?.isDefaultOutput ?? false,
          lastError: event.message,
        }));
      } else if (event.type === 'diagnostics') {
        setStatus((prev) =>
          prev ? { ...prev, capture: event.diagnostics, lastError: undefined } : prev,
        );
      }
    });
    return () => {
      alive = false;
      stop();
    };
  }, [electron]);

  useEffect(() => {
    if (!electron || !activeRouteId || !status?.isDefaultOutput) return;
    void electron.systemAudioStartRoute(activeRouteId).catch(() => undefined);
    return () => {
      void electron.systemAudioStopRoute(activeRouteId).catch(() => undefined);
    };
  }, [activeRouteId, electron, status?.isDefaultOutput]);

  const onInstall = useCallback(async () => {
    if (!electron) return;
    setStatus(await electron.systemAudioInstall(true));
  }, [electron]);

  const onSelectDefault = useCallback(async () => {
    if (!electron) return;
    setStatus(await electron.systemAudioSelectDefault());
  }, [electron]);

  const onRestore = useCallback(async () => {
    if (!electron) return;
    await electron.systemAudioRestoreDefault();
    setStatus(await electron.systemAudioStatus());
  }, [electron]);

  if (!electron) return undefined;
  return {
    systemDriverStatus: status,
    firstTimeHausAudioPrompt: Boolean(status?.isDefaultOutput),
    onActiveRouteChange: setActiveRouteId,
    onInstallSystemDriver: onInstall,
    onSelectSystemAudioAsDefault: onSelectDefault,
    restorePreviousOsOutput: onRestore,
  };
}
