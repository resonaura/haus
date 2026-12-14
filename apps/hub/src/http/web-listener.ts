/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';
import { createHubLogger } from '../platform/logger.js';

/** Dedicated unique TCP port for the Haus Web UI (`4287` = `HAUS` on T9 keypad). */
export const DEFAULT_HAUS_WEB_PORT = 4287;

const log = createHubLogger('WebPort');

export interface HubWebListeners {
  readonly ports: readonly number[];
  close(): Promise<void>;
}

function parsePortList(
  env: NodeJS.ProcessEnv,
  httpPort: number,
): { readonly ports: readonly number[]; readonly explicit: ReadonlySet<number> } {
  const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
  const ports: number[] = [];
  const explicit = new Set<number>();

  if (env.HAUS_WEB_PORT !== '0') {
    const rawPrimary = env.HAUS_WEB_PORT?.trim();
    if (rawPrimary !== undefined && rawPrimary.length > 0) {
      const parsed = Number(rawPrimary);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error('invalid_web_port');
      }
      if (parsed !== httpPort) {
        ports.push(parsed);
        explicit.add(parsed);
      }
    } else if (!isTestEnv && DEFAULT_HAUS_WEB_PORT !== httpPort) {
      ports.push(DEFAULT_HAUS_WEB_PORT);
    }
  }

  const extraRaw = env.HAUS_WEB_EXTRA_PORTS?.trim();
  if (extraRaw) {
    for (const token of extraRaw.split(',')) {
      const cleaned = token.trim();
      if (!cleaned) continue;
      const parsed = Number(cleaned);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error('invalid_web_extra_port');
      }
      if (parsed !== httpPort && !ports.includes(parsed)) {
        ports.push(parsed);
      }
    }
  }

  return { ports, explicit };
}

async function openSingleWebListener(
  http: HttpServer,
  address: string,
  port: number,
): Promise<{ readonly port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const server = createHttpServer((req, res) => {
    http.emit('request', req, res);
  });
  server.maxConnections = 128;
  server.headersTimeout = 15_000;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    http.emit('upgrade', req, socket, head);
  });

  const close = async () => {
    for (const s of sockets) s.destroy();
    if (server.listening) {
      await new Promise<void>((done, reject) =>
        server.close((err) => (err ? reject(err) : done())),
      );
    }
  };

  try {
    await new Promise<void>((done, reject) => {
      const onError = (err: Error) => reject(err);
      server.once('error', onError);
      server.listen(port, address, () => {
        server.off('error', onError);
        done();
      });
    });
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw new Error('web_listener_address_unavailable');
    return { port: bound.port, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Opens the dedicated Haus Web UI HTTP/WebSocket listener (`4287` by default, plus any
 * `HAUS_WEB_EXTRA_PORTS` such as `80` when permitted) forwarding directly onto the Hub Fastify
 * server so same-origin cookies, CSRF, CSP, and `/api/live` WebSockets work natively on every port.
 */
export async function openHubWebListeners(
  http: HttpServer,
  input: {
    readonly address: string;
    readonly httpPort: number;
    readonly env: NodeJS.ProcessEnv;
  },
): Promise<HubWebListeners | undefined> {
  const { ports, explicit } = parsePortList(input.env, input.httpPort);
  if (ports.length === 0) return undefined;

  const opened: Array<{ readonly port: number; close(): Promise<void> }> = [];
  for (const port of ports) {
    try {
      const listener = await openSingleWebListener(http, input.address, port);
      opened.push(listener);
      log.info(`Haus Web UI listening on http://${input.address}:${listener.port}`);
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (explicit.has(port) && code !== 'EACCES') {
        for (const existing of opened) await existing.close().catch(() => undefined);
        throw error;
      }
      log.warn(
        `Could not bind Haus Web UI port ${port} (${code || (error instanceof Error ? error.message : 'error')}); continuing on primary Hub port ${input.httpPort}.`,
      );
    }
  }

  if (opened.length === 0) return undefined;
  return {
    ports: opened.map((item) => item.port),
    async close() {
      for (const item of opened) {
        await item.close().catch(() => undefined);
      }
    },
  };
}
