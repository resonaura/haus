/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { WebApiError, type WebHubTransport } from './client.js';

const WEB_LIVE_SUBPROTOCOL = 'haus-web-live';
const WEB_LIVE_TICKET_PREFIX = 'ticket.';
const REVOKED_CLOSE_CODE = 4001;
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000] as const;

export interface WebLiveFrame {
  readonly protocol?: number;
  readonly instance?: string;
  readonly sequence?: number;
  readonly topic?: string;
  readonly revision?: string;
  readonly connected?: boolean;
  readonly stateChanges?: Record<string, Record<string, unknown>>;
  readonly registryChanged?: boolean;
}

export interface WebLiveSocketCallbacks {
  readonly onOpen?: () => void;
  readonly onFrame: (frame: WebLiveFrame) => void;
  readonly onDisconnect?: () => void;
  readonly onRevoked?: () => void;
}

function buildLiveWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/live`;
}

function parseLiveFrame(raw: unknown): WebLiveFrame | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as WebLiveFrame;
  } catch {
    return null;
  }
}

/**
 * CSWSH-safe browser WebSocket client for Hub `/api/live`.
 * Requests a single-use short-lived ticket via CSRF-protected POST and sends it solely inside
 * `Sec-WebSocket-Protocol` alongside the HttpOnly SameSite=Strict session cookie (zero URL tokens).
 */
export class WebLiveSocket {
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private connectAbort: AbortController | null = null;
  private stopped = true;
  private attempt = 0;

  constructor(
    private readonly transport: WebHubTransport,
    private readonly callbacks: WebLiveSocketCallbacks,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearReconnectTimer();
    this.connectAbort?.abort();
    this.connectAbort = null;
    if (this.socket) {
      const active = this.socket;
      this.socket = null;
      try {
        active.close(1000, 'Client closed');
      } catch {
        // Ignore close errors on already-closing sockets
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.clearReconnectTimer();
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]!;
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.connectAbort?.abort();
    const controller = new AbortController();
    this.connectAbort = controller;

    let ticket: string;
    try {
      const issued = await this.transport.issueLiveTicket(controller.signal);
      ticket = issued.ticket;
    } catch (error) {
      if (this.stopped || controller.signal.aborted) return;
      if (error instanceof WebApiError && (error.status === 401 || error.status === 403)) {
        this.stop();
        this.callbacks.onRevoked?.();
        return;
      }
      this.callbacks.onDisconnect?.();
      this.scheduleReconnect();
      return;
    }

    if (this.stopped || controller.signal.aborted) return;

    const ws = new WebSocket(buildLiveWsUrl(), [
      WEB_LIVE_SUBPROTOCOL,
      `${WEB_LIVE_TICKET_PREFIX}${ticket}`,
    ]);
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.attempt = 0;
      this.callbacks.onOpen?.();
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws) return;
      const frame = parseLiveFrame(event.data);
      if (frame) this.callbacks.onFrame(frame);
    };

    ws.onerror = () => {
      // Close event handles teardown and retry scheduling cleanly.
    };

    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.socket = null;
      if (this.stopped) return;
      if (event.code === REVOKED_CLOSE_CODE || event.code === 1008) {
        this.stop();
        this.callbacks.onRevoked?.();
        return;
      }
      this.callbacks.onDisconnect?.();
      this.scheduleReconnect();
    };
  }
}
