/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, X509Certificate } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createServer } from 'node:https';
import { WebSocketServer } from 'ws';
import { it, expect } from 'vitest';
import { HubMonitor } from '../../src/hub/management/monitor.js';
import { openEmbedded } from '../../src/hub/security/embedded.js';

it('uses verified WSS and coalesces resync notices behind one active pull', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haus-wss-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-keyout',
        join(dir, 'key'),
        '-out',
        join(dir, 'cert'),
        '-noenc',
        '-days',
        '1',
        '-subj',
        '/CN=local-test',
      ],
      { stdio: 'ignore' },
    );
    const cert = readFileSync(join(dir, 'cert'));
    const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
    const server = createServer({ key: readFileSync(join(dir, 'key')), cert }, (_req, res) => {
      res.end(
        JSON.stringify({
          hub: { hubId: 'test', homeId: 'room', product: 'nano', tlsFingerprint: pin },
        }),
      );
    });
    const token = randomUUID();
    const ws = new WebSocketServer({
      server,
      path: '/api/live',
      verifyClient: ({ req }: { req: IncomingMessage }) =>
        req.headers.authorization === 'Bearer ' + token,
    });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pulls = 0,
      active = 0,
      peak = 0,
      notices = 0;
    ws.on('connection', (socket) => {
      for (let n = 0; n < 50; n++)
        socket.send(JSON.stringify({ type: 'sync.resync', topic: 'sync', homeRevision: n }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no_listener');
    const url = 'https://127.0.0.1:' + address.port;
    const { transport } = await openEmbedded(url, pin);
    const monitor = new HubMonitor(
      {
        status: 'connected',
        bearer: () => ({ url, token }),
        embedded: transport,
        reconnect: async () => true,
      },
      (event) => {
        if (event.type === 'ha-event') notices++;
      },
      async () => {
        ++pulls;
        peak = Math.max(peak, ++active);
        await gate;
        --active;
      },
      async () => {},
      () => 'test',
    );
    try {
      monitor.start();
      await expect.poll(() => notices, { timeout: 2500 }).toBe(50);
      expect(pulls).toBe(1);
      release();
      await expect.poll(() => pulls).toBe(2);
      expect(peak).toBe(1);
    } finally {
      release();
      monitor.stop();
      transport.close();
      for (const client of ws.clients) client.terminate();
      ws.close();
      server.closeAllConnections();
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
