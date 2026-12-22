/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '@haus/core/record';

/** The part of a WebSocket the live channel uses; React Native's WebSocket satisfies it. */
export interface LiveSocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  close(): void;
}

export type OpenLiveSocket = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => LiveSocketLike;

type NativeWebSocket = new (
  url: string,
  protocols: null,
  options: { readonly headers: Record<string, string> },
) => LiveSocketLike;

/**
 * React Native's global WebSocket takes a third `{ headers }` argument and sends them on the
 * upgrade request, which the Hub needs to authorize the socket (react-native
 * `src/types/globals.d.ts`). Expo's TypeScript base types the global from the DOM library, which
 * lacks that overload, hence the one narrowed read below.
 */
export const openNativeLiveSocket: OpenLiveSocket = (url, headers) => {
  const native: unknown = Reflect.get(globalThis, 'WebSocket');
  if (typeof native !== 'function') throw new Error('websocket_unavailable');
  const Socket = native as NativeWebSocket;
  return new Socket(url, null, { headers: { ...headers } });
};

export interface LiveNotice {
  readonly topic: string;
  readonly registryChanged: boolean;
  /** New state by endpoint. A hub in firmware only says that something changed. */
  readonly stateChanges?: Record<string, Record<string, unknown>>;
}

function isStateChanges(value: unknown): value is Record<string, Record<string, unknown>> {
  return isRecord(value) && Object.values(value).every(isRecord);
}

export function parseLiveNotice(data: unknown): LiveNotice | undefined {
  if (typeof data !== 'string' || data.length > 1_000_000) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const topic: unknown = Reflect.get(value, 'topic');
  if (typeof topic !== 'string' || topic.length > 64) return undefined;
  const changes: unknown = Reflect.get(value, 'stateChanges');
  return {
    topic,
    registryChanged: Reflect.get(value, 'registryChanged') === true,
    ...(isStateChanges(changes) ? { stateChanges: changes } : {}),
  };
}

export function hubLiveUrl(base: string): string {
  const url = new URL('/api/live', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export interface HubLiveOptions {
  readonly open: OpenLiveSocket;
  /** Current Hub base URL and bearer token, or undefined while signed out. */
  readonly endpoint: () => { readonly url: string; readonly token: string } | undefined;
  readonly onNotice: (notice: LiveNotice) => void;
  readonly onConnection: (connected: boolean) => void;
  /** The Hub sends a heartbeat at least every 30 s; silence longer than this means a dead link. */
  readonly silenceMs?: number;
  /** A pinned Nano upgrades only authenticated sockets and sends no idle notices. */
  readonly compact?: boolean;
  readonly random?: () => number;
}

/**
 * Foreground live channel to the Hub (Phase 78 §26.1). It only announces that something changed;
 * data still comes through the authenticated sync endpoints. Reconnects with capped, jittered
 * backoff and never runs in the background (the OS would kill it anyway).
 */
export class HubLiveChannel {
  private socket?: LiveSocketLike;
  private retry?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private running = false;
  private connected = false;

  constructor(private readonly options: HubLiveOptions) {}

  get isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.drop();
  }

  private connect(): void {
    if (!this.running || this.socket) return;
    const endpoint = this.options.endpoint();
    if (!endpoint) return this.scheduleRetry();
    let socket: LiveSocketLike;
    try {
      socket = this.options.open(hubLiveUrl(endpoint.url), {
        Authorization: `Bearer ${endpoint.token}`,
        'X-Haus-Client': '1',
      });
    } catch {
      return this.scheduleRetry();
    }
    this.socket = socket;
    this.touch();
    const ready = () => {
      if (this.socket !== socket) return;
      if (this.options.compact) clearTimeout(this.watchdog);
      else this.touch();
      if (!this.connected) {
        this.connected = true;
        this.failures = 0;
        this.options.onConnection(true);
      }
    };
    if (this.options.compact) socket.onopen = ready;
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      const notice = parseLiveNotice(event.data);
      if (!notice) return;
      ready();
      this.options.onNotice(notice);
    };
    const lost = () => {
      if (this.socket !== socket) return;
      this.drop();
      this.scheduleRetry();
    };
    socket.onclose = lost;
    socket.onerror = lost;
  }

  private touch(): void {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      const socket = this.socket;
      this.drop();
      socket?.close();
      this.scheduleRetry();
    }, this.options.silenceMs ?? 50_000);
  }

  private drop(): void {
    clearTimeout(this.watchdog);
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
    }
    if (this.connected) {
      this.connected = false;
      this.options.onConnection(false);
    }
  }

  private scheduleRetry(): void {
    if (!this.running || this.retry) return;
    this.failures += 1;
    const base = Math.min(30_000, 1_000 * 2 ** Math.min(this.failures - 1, 5));
    const delay = base / 2 + (this.options.random ?? Math.random)() * (base / 2);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connect();
    }, delay);
  }
}
