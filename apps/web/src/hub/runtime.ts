/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CameraHttpViewer, CameraStreamPort } from '@haus/client/camera';
import type { ClientSessionView } from '@haus/core/auth';
import type { HostMediaManagementPort } from '@haus/core/media';
import type { HubIdentity } from '@haus/core/pairing';
import {
  PreferenceSync,
  decodeSharedPreferences,
  sanitizePreferences,
  sharedPreferences,
  type Preferences,
} from '@haus/core/preferences';
import type { AlertsTransport, CameraPreviewSnapshot } from '@haus/core/transport';
import { extractHaStateChangedDelta } from '@haus/ha/snapshot';
import type { HausAction, Snapshot } from '@haus/ha/types';
import { OptimisticHomeBridge } from '@haus/ha/ui/optimistic-bridge';
import type { RegistryController } from '@haus/ha/ui/registry';
import {
  availableDeviceActions,
  updateFavorite,
  type DeviceIntent,
  type DeviceTarget,
} from '@haus/ha/view/home/actions';
import type { NativeEvent } from '@haus/host/types';
import {
  ingestHubMediaMetersStateChanges,
  type BrandIconPort,
  type PortableServersManagementPort,
} from '@haus/ui/components';
import { WebHubTransport, describeWebError } from '../api/client.js';
import { WebLiveSocket, type WebLiveFrame } from '../api/live.js';
import { WebHubConnection } from './connection.js';
import { createWebMediaClient, type WebMediaClient } from './media.js';
import { createWebRuntimePorts } from './ports.js';
import { createInitialWebRuntimeState, type WebRuntimeState } from './state.js';

const PREFERENCES_POLL_MS = 15_000;
const SESSION_REFRESH_MS = 30 * 60 * 1000;

/**
 * Browser session-bound runtime for `@haus/web`.
 * Uses exclusively same-origin HttpOnly cookies + in-memory CSRF tokens and single-use
 * `/api/live` WebSocket tickets — zero credentials are ever exposed to browser storage or URLs.
 */
export class WebHubRuntime {
  private readonly transport: WebHubTransport;
  private readonly connection: WebHubConnection;
  private readonly live: WebLiveSocket;
  private readonly media: WebMediaClient;
  private readonly optimistic: OptimisticHomeBridge;
  private readonly listeners = new Set<() => void>();
  private readonly brandInvalidationListeners = new Set<(revision?: string) => void>();
  private preferenceSync?: PreferenceSync;
  private prefTimer?: number;
  private refreshTimer?: number;
  private generation = 0;
  private disposed = false;
  private state: WebRuntimeState = createInitialWebRuntimeState();

  readonly registry: RegistryController;
  readonly alertsTransport: AlertsTransport;
  readonly managementPort: HostMediaManagementPort;
  readonly serversPort: PortableServersManagementPort;
  readonly brandIcons: BrandIconPort;
  readonly streams: CameraStreamPort;

  constructor() {
    this.transport = new WebHubTransport(() => this.handleSessionRevoked());
    this.connection = new WebHubConnection(this.transport, (event) => this.onHubEvent(event));
    this.media = createWebMediaClient(this.transport);
    this.streams = this.media.streams;
    this.live = new WebLiveSocket(this.transport, {
      onOpen: () => {
        if (this.state.offline) {
          this.update({ offline: false });
          void this.refreshLiveHome();
        }
      },
      onFrame: (frame) => this.onLiveFrame(frame),
      onDisconnect: () => {
        if (this.state.phase === 'ready') this.update({ offline: true });
      },
      onRevoked: () => this.handleSessionRevoked(),
    });
    this.optimistic = new OptimisticHomeBridge({
      send: (action) => this.requestRpc({ type: 'call_service', ...action }),
      onProjectedSnapshot: (snapshot) => this.update({ snapshot }),
      onNotice: (error) => this.update({ error }),
    });

    const ports = createWebRuntimePorts({
      transport: this.transport,
      connection: this.connection,
      getConfirmedSnapshot: () => this.optimistic.confirmed ?? this.state.snapshot,
      commitSnapshot: (snapshot) => this.commitServerSnapshot(snapshot),
      getGeneration: () => this.generation,
      isConnected: () => Boolean(this.state.session && !this.state.offline),
      requestRpc: this.requestRpc,
      subscribeBrandInvalidation: (listener) => {
        this.brandInvalidationListeners.add(listener);
        return () => {
          this.brandInvalidationListeners.delete(listener);
        };
      },
    });
    this.registry = ports.registry;
    this.alertsTransport = ports.alertsTransport;
    this.managementPort = ports.managementPort;
    this.serversPort = ports.serversPort;
    this.brandIcons = ports.brandIcons;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): WebRuntimeState => this.state;

  private update(patch: Partial<WebRuntimeState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private commitServerSnapshot(snapshot: Snapshot): void {
    const projected = this.optimistic.commitSnapshot(snapshot);
    const prefs = this.optimistic.mergeLightMemoryPreferences(
      window.location.origin,
      this.state.preferences,
    );
    this.update({ ...(prefs ? { preferences: prefs } : {}), snapshot: projected });
  }

  private onHubEvent(event: NativeEvent): void {
    if (event.type === 'brand-icons-invalidated') {
      for (const listener of this.brandInvalidationListeners) listener(event.version);
      return;
    }
    if (event.type === 'ha-event') {
      if (event.event.event_type === 'state_changed') {
        const delta = extractHaStateChangedDelta(event.event);
        if (delta) {
          const next = this.optimistic.applyDelta(delta);
          if (next && next !== 'ignored') this.update({ snapshot: next, offline: false });
          return;
        }
      }
      const next = this.connection.currentSnapshot();
      if (next) this.commitServerSnapshot(next);
    }
  }

  private onLiveFrame(frame: WebLiveFrame): void {
    if (frame.topic === 'media-meters' && frame.stateChanges) {
      ingestHubMediaMetersStateChanges(frame.stateChanges);
      return;
    }
    if (frame.registryChanged) {
      void this.refreshLiveHome();
      return;
    }
    if (frame.stateChanges && Object.keys(frame.stateChanges).length > 0) {
      this.connection.applyLiveStateChanges(frame.stateChanges);
      return;
    }
    if (frame.topic === 'preferences') {
      void this.preferenceSync?.sync();
    }
  }

  private stopLiveBackground(): void {
    this.live.stop();
    this.preferenceSync?.stop();
    this.preferenceSync = undefined;
    if (this.prefTimer !== undefined) {
      window.clearInterval(this.prefTimer);
      this.prefTimer = undefined;
    }
    if (this.refreshTimer !== undefined) {
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  private handleSessionRevoked(): void {
    if (this.state.phase === 'pairing' && !this.state.session) return;
    this.generation += 1;
    this.stopLiveBackground();
    this.connection.reset();
    this.optimistic.reset(true);
    this.media.clearCache();
    this.transport.clearTokens();
    this.update({
      phase: 'pairing',
      session: null,
      snapshot: null,
      pendingPairing: null,
      preferenceStatus: 'offline',
      busy: false,
      offline: false,
      error: null,
      notice: 'This browser session ended or was revoked. Pair again to reconnect.',
    });
  }

  async start(): Promise<void> {
    this.update({ phase: 'checking', busy: true, error: null });
    try {
      const status = await this.transport.getStatus();
      if (status.authenticated && status.session) {
        this.update({
          hub: status.hub,
          transport: status.transport,
          session: status.session,
          pendingPairing: null,
          notice: null,
        });
        await this.enterAuthenticatedHome(status.hub, status.session);
        return;
      }
      this.update({
        phase: 'pairing',
        hub: status.hub,
        transport: status.transport,
        session: null,
        pendingPairing: status.pendingPairing ?? null,
        busy: false,
        offline: false,
      });
    } catch (error) {
      this.update({
        phase: 'pairing',
        busy: false,
        error: describeWebError(error, 'Could not reach the Haus Hub.'),
      });
    }
  }

  async startPairing(clientName?: string): Promise<void> {
    this.update({ busy: true, error: null, notice: null });
    try {
      const offer = await this.transport.startPairing();
      this.update({
        hub: offer.hub,
        pendingPairing: {
          pairingSessionId: offer.pairingSessionId,
          expiresAt: offer.expiresAt,
          firstOnboarding: offer.firstOnboarding,
          csrfToken: offer.csrfToken,
        },
      });
      if (offer.firstOnboarding) {
        await this.completePairing('', clientName);
        return;
      }
      this.update({ busy: false });
    } catch (error) {
      this.update({
        busy: false,
        error: describeWebError(error, 'Could not start browser pairing.'),
      });
    }
  }

  async completePairing(challengeCode: string, clientName?: string): Promise<void> {
    const pending = this.state.pendingPairing;
    if (!pending) {
      this.update({ error: 'Request a pairing code first.' });
      return;
    }
    this.update({ busy: true, error: null, notice: null });
    try {
      const result = await this.transport.completePairing({
        pairingSessionId: pending.pairingSessionId,
        challengeCode: challengeCode.trim() || undefined,
        clientName: clientName?.trim() || undefined,
      });
      this.update({
        hub: result.hub,
        session: result.session,
        pendingPairing: null,
        notice: null,
      });
      await this.enterAuthenticatedHome(result.hub, result.session);
    } catch (error) {
      this.update({
        busy: false,
        pendingPairing: null,
        error: describeWebError(error, 'Pairing could not be verified.'),
      });
    }
  }

  async cancelPairing(): Promise<void> {
    this.update({ busy: true, error: null });
    await this.transport.cancelPairing();
    this.update({ busy: false, pendingPairing: null, error: null });
  }

  private async enterAuthenticatedHome(
    hub: HubIdentity,
    session: ClientSessionView,
  ): Promise<void> {
    this.generation += 1;
    const currentGen = this.generation;
    this.stopLiveBackground();
    this.connection.reset();
    this.optimistic.reset(true);
    this.connection.configureSession(hub.homeName ?? hub.name, session.clientRole === 'admin');
    this.update({ phase: 'loading', busy: true, offline: false, error: null });

    try {
      await this.connection.refresh(true);
      if (currentGen !== this.generation || this.disposed) return;
      const snapshot = this.connection.currentSnapshot();
      if (!snapshot) throw new Error('Could not load home state from the Hub.');
      this.commitServerSnapshot(snapshot);
      this.connection.brandIcons.probeVersion();
      this.startPreferenceSync();
      this.live.start();
      this.refreshTimer = window.setInterval(() => {
        void this.transport.refreshSession().catch(() => undefined);
      }, SESSION_REFRESH_MS);
      this.update({ phase: 'ready', busy: false, offline: false, error: null });
    } catch (error) {
      if (currentGen !== this.generation || this.disposed) return;
      this.update({
        busy: false,
        offline: true,
        error: describeWebError(error, 'Could not load Home state from this Hub.'),
      });
    }
  }

  private startPreferenceSync(): void {
    const sync = new PreferenceSync({
      local: () => sharedPreferences(this.state.preferences),
      apply: (patch) => {
        const next = sanitizePreferences({ ...this.state.preferences, ...patch });
        this.optimistic.hydrateLightMemory(window.location.origin, next);
        const snapshot = this.optimistic.confirmed ? this.optimistic.project() : undefined;
        this.update({ preferences: next, ...(snapshot !== undefined ? { snapshot } : {}) });
      },
      read: async () => decodeSharedPreferences(await this.connection.readPreferences()),
      write: async (revision, patch) =>
        decodeSharedPreferences(await this.connection.writePreferences(revision, patch)),
      status: (preferenceStatus) => this.update({ preferenceStatus }),
      seedMissing: false,
    });
    this.preferenceSync = sync;
    void sync.sync();
    this.prefTimer = window.setInterval(() => {
      if (!this.state.offline && this.state.session) void sync.sync();
    }, PREFERENCES_POLL_MS);
  }

  async refreshLiveHome(): Promise<void> {
    if (!this.state.session) return;
    try {
      await this.connection.refresh(true);
      const snapshot = this.connection.currentSnapshot();
      if (snapshot) this.commitServerSnapshot(snapshot);
      this.update({ offline: false, error: null });
    } catch (error) {
      this.update({ error: describeWebError(error, 'Could not refresh home state.') });
    }
  }

  async logout(): Promise<void> {
    this.generation += 1;
    this.stopLiveBackground();
    this.connection.reset();
    this.optimistic.reset(true);
    this.media.clearCache();
    await this.transport.logout().catch(() => undefined);
    this.update({
      phase: 'pairing',
      session: null,
      snapshot: null,
      pendingPairing: null,
      preferenceStatus: 'offline',
      busy: false,
      offline: false,
      error: null,
      notice: 'Signed out. This browser session has been revoked.',
    });
  }

  requestRpc = <T = unknown>(message: Record<string, unknown>): Promise<T> =>
    this.connection.request<T>(message);

  readStatistics = (message: Record<string, unknown>): Promise<unknown> => {
    if (!this.state.session || this.state.offline) {
      return Promise.reject(new Error('Reconnect to the Hub.'));
    }
    if (
      ![
        'recorder/list_statistic_ids',
        'recorder/statistics_during_period',
        'history/history_during_period',
      ].includes(String(message.type))
    ) {
      return Promise.reject(new Error('Unsupported statistics request.'));
    }
    return this.requestRpc(message);
  };

  readCameraSnapshot = (id: string, cachedOnly = false): Promise<CameraPreviewSnapshot | null> =>
    this.media.readCameraSnapshot(
      id,
      cachedOnly,
      Boolean(this.state.session && !this.state.offline),
    );

  createCameraViewer = (): CameraHttpViewer => this.media.createCameraViewer();

  applySceneEntities = (entities: Record<string, unknown>): Promise<void> =>
    this.dispatchActions(
      [
        {
          domain: 'scene',
          service: 'apply',
          target: { entity_id: 'scene.preview' },
          service_data: { entities },
        },
      ],
      'Could not preview scene.',
    );

  async controlDevice(target: DeviceTarget, intent: DeviceIntent, value?: unknown): Promise<void> {
    const snapshot = this.state.snapshot;
    if (!snapshot || this.state.busy || this.state.offline) return;
    const actions = availableDeviceActions(snapshot, target, intent, value);
    if (actions.length === 0) return;
    await this.dispatchActions(actions, 'Could not control that device.');
  }

  private async dispatchActions(actions: readonly HausAction[], fallback: string): Promise<void> {
    try {
      await this.optimistic.executeBatch(actions);
    } catch (error) {
      this.update({ error: describeWebError(error, fallback) });
    }
  }

  setFavorite = (id: string, favorite: boolean): void => {
    const { snapshot, preferences } = this.state;
    if (!snapshot) return;
    const next = updateFavorite(snapshot, preferences, id, favorite);
    if (!next) return;
    this.update({ preferences: next });
    void this.preferenceSync?.sync();
  };

  setTheme = (theme: Preferences['theme']): void => {
    this.update({ preferences: { ...this.state.preferences, theme } });
  };

  setLightGrouping = (autoGroupLights: boolean): void => {
    this.savePreferences({ autoGroupLights });
  };

  resetSeparatedLightGroups = (): void => {
    this.savePreferences({ disabledLightGroups: [] });
  };

  savePreferences = (patch: Partial<Preferences>): void => {
    const next = sanitizePreferences({ ...this.state.preferences, ...patch });
    this.update({ preferences: next });
    void this.preferenceSync?.sync();
  };

  dispose(): void {
    this.disposed = true;
    this.optimistic.dispose();
    this.stopLiveBackground();
    this.listeners.clear();
    this.brandInvalidationListeners.clear();
  }
}
