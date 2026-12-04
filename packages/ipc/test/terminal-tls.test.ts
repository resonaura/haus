/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  TERMINAL_IPC_UPGRADE,
  TERMINAL_PROOF_HEADER,
  TERMINAL_TICKET_HEADER,
  validateTerminalTicketRequest,
} from '@haus/core/protocol';
import { HausTerminalClient, type HausTerminalEvent } from '../src/client.js';
import { createServerTerminalHandshake } from '../src/crypto.js';
import {
  IPC_UPGRADE_ACCEPT_BUFFER,
  RawIpcFrameReader,
  dialRawTerminalIpc,
} from '../src/transport.js';
import { hybridServerOptions, tlsProfileOptions } from '../src/tls.js';

const dir = mkdtempSync(join(tmpdir(), 'haus-terminal-tls-'));
let key: Buffer, cert: Buffer, fingerprint: string;
beforeAll(() => {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ed25519',
      '-keyout',
      join(dir, 'key'),
      '-out',
      join(dir, 'cert'),
      '-noenc',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  key = readFileSync(join(dir, 'key'));
  cert = readFileSync(join(dir, 'cert'));
  fingerprint = new X509Certificate(cert).fingerprint256;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function fixture(hybrid = true) {
  const pair = generateKeyPairSync('ed25519');
  const identity = {
    hubId: 'tls-terminal',
    signingPublicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString().trim(),
    signPayload: (payload: Buffer) =>
      sign(null, Buffer.from(payload), pair.privateKey).toString('base64url'),
  };
  const pending = new Map<string, ReturnType<typeof createServerTerminalHandshake>>();
  const sockets = new Set<Duplex>();
  let tickets = 0,
    upgrades = 0;
  const server = createServer(
    hybrid
      ? hybridServerOptions({ key, cert })
      : { ...tlsProfileOptions('legacy-restricted'), key, cert },
    (req, res) => {
      tickets++;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const request = validateTerminalTicketRequest(JSON.parse(Buffer.concat(chunks).toString()));
        const handshake = createServerTerminalHandshake({ identity, homeId: 'tls-home', request });
        pending.set(handshake.response.ticketId, handshake);
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(handshake.response));
      });
    },
  );
  server.on('tlsClientError', () => {
    /* Expected negative handshakes are observed through zero application requests. */
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket) => {
    upgrades++;
    const id = String(req.headers[TERMINAL_TICKET_HEADER]);
    const handshake = pending.get(id);
    pending.delete(id);
    if (
      !handshake ||
      !handshake.crypto.verifyClientProof(String(req.headers[TERMINAL_PROOF_HEADER])) ||
      req.headers.upgrade !== TERMINAL_IPC_UPGRADE
    ) {
      socket.destroy();
      return;
    }
    socket.write(IPC_UPGRADE_ACCEPT_BUFFER);
    socket.write(
      handshake.crypto.sealServer({
        t: 'ready',
        cols: 80,
        rows: 24,
        scope: 'host',
        hostname: 'fixture',
        shell: '/bin/sh',
      }),
    );
    const reader = new RawIpcFrameReader();
    socket.on('data', (chunk: Buffer) =>
      reader.push(chunk, (frame) => {
        const message = handshake.crypto.openClient(frame);
        if (message.t === 'data')
          socket.write(handshake.crypto.sealServer({ t: 'data', d: message.d }));
      }),
    );
    socket.once('close', () => handshake.crypto.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('fixture_address');
  return {
    origin: `https://127.0.0.1:${address.port}`,
    counts: () => ({ tickets, upgrades }),
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      for (const handshake of pending.values()) handshake.crypto.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

it('opens an IP-address Hub over fresh hybrid TLS with a certificate pin for both ticket and upgrade, then exchanges encrypted input', async () => {
  const hub = await fixture();
  const events: HausTerminalEvent[] = [];
  const client = new HausTerminalClient(
    () => ({
      url: hub.origin,
      token: 'fixture-admin',
      tls: { ca: cert, expectedFingerprint256: fingerprint },
    }),
    { getPinned: async () => undefined, pin: async () => undefined },
    (event) => events.push(event),
  );
  const id = randomUUID();
  try {
    await client.open({ sessionId: id, serverId: 'local', cols: 80, rows: 24 });
    await expect
      .poll(() => events.some((event) => event.type === 'status' && event.state === 'connected'))
      .toBe(true);
    client.writeFast(id, 'read-only fixture input');
    await expect
      .poll(() =>
        events.some(
          (event) =>
            event.type === 'data' &&
            Buffer.from(event.data).toString() === 'read-only fixture input',
        ),
      )
      .toBe(true);
    expect(hub.counts()).toEqual({ tickets: 1, upgrades: 1 });
  } finally {
    client.closeAll();
    await hub.stop();
  }
});

it('sends no ticket credentials when the TLS certificate pin changes', async () => {
  const hub = await fixture();
  const client = new HausTerminalClient(
    () => ({
      url: hub.origin,
      token: 'must-not-leak',
      tls: { ca: cert, expectedFingerprint256: 'changed' },
    }),
    { getPinned: async () => undefined, pin: async () => undefined },
    () => undefined,
  );
  try {
    await expect(
      client.open({ sessionId: randomUUID(), serverId: 'local', cols: 80, rows: 24 }),
    ).rejects.toThrow('Could not reach');
    expect(hub.counts()).toEqual({ tickets: 0, upgrades: 0 });
  } finally {
    client.closeAll();
    await hub.stop();
  }
});

it('checks the upgrade pin independently and sends no upgrade proof on rejection', async () => {
  const hub = await fixture();
  try {
    await expect(
      dialRawTerminalIpc({
        origin: hub.origin,
        path: '/api/servers/terminal',
        headers: { Authorization: 'must-not-leak' },
        tls: { ca: cert, expectedFingerprint256: 'changed' },
      }),
    ).rejects.toThrow('peer_identity_changed');
    expect(hub.counts()).toEqual({ tickets: 0, upgrades: 0 });
  } finally {
    await hub.stop();
  }
});

it('rejects classical-only TLS and untrusted certificates without exposing application bytes', async () => {
  const modern = await fixture(),
    classical = await fixture(false);
  try {
    await expect(
      dialRawTerminalIpc({
        origin: modern.origin,
        path: '/terminal',
        headers: { Authorization: 'must-not-leak' },
      }),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      dialRawTerminalIpc({
        origin: classical.origin,
        path: '/terminal',
        headers: { Authorization: 'must-not-leak' },
        tls: { ca: cert },
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(modern.counts()).toEqual({ tickets: 0, upgrades: 0 });
    expect(classical.counts()).toEqual({ tickets: 0, upgrades: 0 });
  } finally {
    await modern.stop();
    await classical.stop();
  }
});
