/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { AssistDevice } from '../../../../../packages/client/src/assist/index.js';
import type { ClientSessionCredentials } from '@haus/core/auth';
import type { KeyValuePersistence } from '@haus/core/sync';
import WebSocket from 'ws';
import type { LiveSocketLike } from '../../../../../packages/client/src/session/live.js';
import { MobileHubSessionManager } from '../../../../mobile/src/auth/hub-session.js';
import type { MobileHome } from '../../../../mobile/src/home/contract.js';
import { openMobileHub } from '../../../../mobile/src/home/hub.js';

/** One phone: what it keeps in the keychain and in its encrypted store survives a restart. */
export class Phone {
  credentials: ClientSessionCredentials | null = null;
  readonly stored = new Map<string, string>();
  readonly persistence: KeyValuePersistence = {
    getItem: (key) => this.stored.get(key) ?? null,
    setItem: (key, value) => void this.stored.set(key, value),
    removeItem: (key) => void this.stored.delete(key),
  };
  readonly requests: string[] = [];
  reachable = true;
  private readonly sockets = new Set<WebSocket>();

  /** What it can do for a hub, if anything. */
  constructor(private readonly assist?: AssistDevice) {}

  manager() {
    return new MobileHubSessionManager({
      storage: {
        loadHubSession: async () => this.credentials,
        saveHubSession: async (value) => {
          this.credentials = value;
        },
        clearHubSession: async () => {
          this.credentials = null;
        },
      },
      fetchFn: this.fetch,
    });
  }

  fetch: typeof fetch = async (input, init) => {
    if (!this.reachable) throw new TypeError('Network request failed');
    this.requests.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
    return fetch(input, init);
  };

  open(manager: MobileHubSessionManager): MobileHome {
    return openMobileHub(manager, undefined, {
      fetchFn: this.fetch,
      persistence: this.persistence,
      pollIntervalMs: 200,
      ...(this.assist ? { assist: () => this.assist } : {}),
      openLiveSocket: (url, headers) => {
        if (!this.reachable) throw new Error('unreachable');
        const socket = new WebSocket(url, { headers });
        this.sockets.add(socket);
        const like: LiveSocketLike = {
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          close: () => socket.terminate(),
        };
        socket.on('open', () => like.onopen?.());
        socket.on('message', (data) => like.onmessage?.({ data: String(data) }));
        socket.on('close', () => like.onclose?.());
        socket.on('error', () => like.onerror?.());
        return like;
      },
    });
  }

  loseNetwork() {
    this.reachable = false;
    for (const socket of this.sockets) socket.terminate();
    this.sockets.clear();
  }
}
