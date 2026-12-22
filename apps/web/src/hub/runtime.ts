/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CameraHttpViewer, CameraStreamPort } from '@haus/client/camera';
import { AssistHelper } from '@haus/client/assist';
import { HomeController, hubSource } from '@haus/client/session';
import type { ClientSessionView } from '@haus/core/auth';
import type { HubIdentity } from '@haus/core/pairing';
import type { CameraPreviewSnapshot } from '@haus/core/transport';
import { ingestHubMediaMetersStateChanges } from '@haus/ui/components';
import { WebHubTransport, describeWebError } from '../api/client.js';
import { WebLiveSocket, type WebLiveFrame } from '../api/live.js';
import { createWebMediaClient, type WebMediaClient } from './media.js';
import { createInitialWebRuntimeState, type WebRuntimeState } from './state.js';
import { createWebHubSync } from './sync.js';

const SESSION_REFRESH_MS = 30 * 60 * 1000;

/**
 * Browser session-bound runtime for `@haus/web`: pairing, the session and its live socket. The
 * home itself is the shared `HomeController`.
 * Uses exclusively same-origin HttpOnly cookies + in-memory CSRF tokens and single-use
 * `/api/live` WebSocket tickets — zero credentials are ever exposed to browser storage or URLs.
 */
export class WebHubRuntime {
  private readonly transport: WebHubTransport;
  private readonly live: WebLiveSocket;
  private readonly media: WebMediaClient;
  private readonly sync = createWebHubSync();
  private readonly listeners = new Set<() => void>();
  private refreshTimer?: number;
  private stopHome?: () => void;
  private generation = 0;
  private disposed = false;
  private state: WebRuntimeState = createInitialWebRuntimeState();

  readonly streams: CameraStreamPort;

  constructor() {
    this.transport = new WebHubTransport(() => this.handleSessionRevoked());
    this.media = createWebMediaClient(this.transport);
    this.streams = this.media.streams;
    this.live = new WebLiveSocket(this.transport, {
      onOpen: () => this.state.home?.setOnline(true),
      onFrame: (frame) => this.onLiveFrame(frame),
      onDisconnect: () => this.state.home?.setOnline(false),
      onRevoked: () => this.handleSessionRevoked(),
    });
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

  private onLiveFrame(frame: WebLiveFrame): void {
    const { home } = this.state;
    if (!home) return;
    if (frame.topic === 'media-meters' && frame.stateChanges) {
      ingestHubMediaMetersStateChanges(frame.stateChanges);
    } else if (frame.topic) {
      this.state.helpers?.receive(frame.topic);
      home.receive({
        topic: frame.topic,
        registryChanged: frame.registryChanged ?? false,
        stateChanges: frame.stateChanges,
      });
    }
  }

  private closeHome(): void {
    this.generation += 1;
    this.live.stop();
    this.stopHome?.();
    this.stopHome = undefined;
    this.state.home?.dispose();
    this.state.helpers?.dispose();
    if (this.refreshTimer !== undefined) window.clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
  }

  /** Leaves the home and drops what this browser kept of it. */
  private endSession(notice: string): void {
    this.closeHome();
    void this.sync.clear().catch(() => undefined);
    this.media.clearCache();
    this.update({
      phase: 'pairing',
      session: null,
      home: null,
      helpers: null,
      pendingPairing: null,
      busy: false,
      error: null,
      notice,
    });
  }

  private handleSessionRevoked(): void {
    if (this.state.phase === 'pairing' && !this.state.session) return;
    this.transport.clearTokens();
    this.endSession('This browser session ended or was revoked. Pair again to reconnect.');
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
    this.closeHome();
    const { generation } = this;
    const home = new HomeController({
      source: hubSource({
        api: (path, init) => this.transport.api(path, init),
        client: { id: 'haus-web', name: 'Haus Web' },
        hubName: () => hub.homeName || hub.name || 'Haus Hub',
        role: () => session.clientRole,
        sync: this.sync,
      }),
      scope: window.location.origin,
      describeError: describeWebError,
      capabilities: this.sync.capabilities,
    });
    void this.sync.capabilities
      ?.restore()
      .then(() => this.sync.capabilities?.refresh())
      .catch(() => undefined);
    this.stopHome = home.subscribe(() => this.update({}));
    const helpers = new AssistHelper({
      api: (path, init) => this.transport.api(path, init),
      device: {
        surface: 'desktop',
        conditions: () => ({ network: 'none', charging: true, saver: false }),
      },
      consent: { read: async () => false, write: async () => undefined },
    });
    this.update({ phase: 'loading', busy: true, error: null, home, helpers });
    try {
      await home.open();
      if (generation !== this.generation || this.disposed) return;
      this.live.start();
      helpers.setActive(true);
      this.refreshTimer = window.setInterval(() => {
        void this.transport.refreshSession().catch(() => undefined);
      }, SESSION_REFRESH_MS);
      this.update({ phase: 'ready', busy: false, error: null });
    } catch (error) {
      if (generation !== this.generation || this.disposed) return;
      this.update({
        busy: false,
        error: describeWebError(error, 'Could not load Home state from this Hub.'),
      });
    }
  }

  async logout(): Promise<void> {
    this.closeHome();
    await this.transport.logout().catch(() => undefined);
    this.endSession('Signed out. This browser session has been revoked.');
  }

  readCameraSnapshot = (id: string, cachedOnly = false): Promise<CameraPreviewSnapshot | null> =>
    this.media.readCameraSnapshot(id, cachedOnly, this.state.home?.connected ?? false);

  createCameraViewer = (): CameraHttpViewer => this.media.createCameraViewer();

  dispose(): void {
    this.closeHome();
    this.disposed = true;
    this.listeners.clear();
  }
}
