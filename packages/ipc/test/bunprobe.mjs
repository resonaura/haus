/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:tls';
import { connectSecureChannel, hybridServerOptions } from '../src/tls.ts';

const dir = mkdtempSync(join(tmpdir(), 'haus-bun-hybrid-tls-'));
const certPath = join(dir, 'cert');
const keyPath = join(dir, 'key');
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'ed25519',
    '-keyout',
    keyPath,
    '-out',
    certPath,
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

const server = createServer(
  hybridServerOptions({
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
  }),
  (socket) => socket.on('data', () => socket.write('ok')),
);
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('bun_tls_fixture_not_listening');
  const result = await connectSecureChannel({
    host: '127.0.0.1',
    servername: 'localhost',
    port: address.port,
    ca: readFileSync(certPath),
  });
  console.log(
    JSON.stringify({ runtime: process.versions.bun ? 'bun' : 'node', security: result.security }),
  );
  result.socket.destroy();
} finally {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  rmSync(dir, { recursive: true, force: true });
}
