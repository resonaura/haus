/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type TLSSocket } from 'node:tls';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { effectiveSecurityPolicy } from '@haus/core/protocol';
import {
  connectSecureChannel,
  enforceFreshServerHandshake,
  hybridServerOptions,
  tlsProfileOptions,
  tlsProviderCapabilities,
} from '../src/tls.js';

const dir = mkdtempSync(join(tmpdir(), 'haus-hybrid-tls-'));
let cert: Buffer, key: Buffer;
beforeAll(() => {
  // Disposable test identity only; no installed Hub keys or platform trust stores.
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
  cert = readFileSync(join(dir, 'cert'));
  key = readFileSync(join(dir, 'key'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function fixture(hybrid = true) {
  const sockets = new Set<TLSSocket>();
  const server = createServer(
    hybrid
      ? hybridServerOptions({ key, cert })
      : { ...tlsProfileOptions('legacy-restricted'), key, cert },
    (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      if (hybrid) {
        try {
          enforceFreshServerHandshake(socket);
        } catch {
          socket.destroy();
          return;
        }
      }
      socket.on('data', () => socket.write('verified'));
    },
  );
  let rejected = 0;
  server.on('tlsClientError', () => {
    rejected++;
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('tls_fixture_not_listening');
  return {
    port: addr.port,
    rejected: () => rejected,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

it('negotiates authenticated fresh X25519MLKEM768 in the actual native provider and preserves certificate authentication', async () => {
  expect(tlsProviderCapabilities()).toMatchObject({
    hybridContextSupported: true,
    negotiatedGroupObservable: true,
  });
  const server = await fixture();
  try {
    const start = performance.now();
    const first = await connectSecureChannel({
      host: '127.0.0.1',
      servername: 'localhost',
      port: server.port,
      ca: cert,
    });
    expect(first.security).toMatchObject({
      protocol: 'TLSv1.3',
      negotiatedGroup: 'X25519MLKEM768',
      keyEstablishment: 'hybrid',
      certificateAuthenticated: true,
      authentication: 'classical-certificate',
      resumed: false,
    });
    first.socket.destroy();
    const second = await connectSecureChannel({
      host: '127.0.0.1',
      servername: 'localhost',
      port: server.port,
      ca: cert,
    });
    expect(second.security.resumed).toBe(false);
    second.socket.destroy();
    expect(performance.now() - start).toBeLessThan(5000);
  } finally {
    await server.stop();
  }
});

it('rejects stripped hybrid support, a changed peer certificate pin and unauthenticated certificates without fallback', async () => {
  const modern = await fixture(),
    legacy = await fixture(false);
  try {
    await expect(
      connectSecureChannel({ host: '127.0.0.1', port: legacy.port, ca: cert }),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      connectSecureChannel({
        host: '127.0.0.1',
        port: modern.port,
        ca: cert,
        expectedFingerprint256: 'untrusted-replacement',
      }),
    ).rejects.toThrow('peer_identity_changed');
    await expect(
      connectSecureChannel({ host: '127.0.0.1', port: modern.port }),
    ).rejects.toBeInstanceOf(Error);
    expect(effectiveSecurityPolicy('legacy-restricted', true)).toBe('hybrid-required');
  } finally {
    await Promise.all([modern.stop(), legacy.stop()]);
  }
});
