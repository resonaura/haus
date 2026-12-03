/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { isIP, type Socket } from 'node:net';
import { X509Certificate } from 'node:crypto';
import { TLSSocket } from 'node:tls';
import { enforceFreshServerHandshake, hybridServerOptions } from '@haus/ipc/tls';

export interface HybridHubListener {
  readonly port: number;
  readonly certificateFingerprint256: string;
  close(): Promise<void>;
}

/** Parallel TLS admission shares the exact same Nest routes, identities and application sessions. */
export async function openHybridHubListener(
  http: HttpServer,
  input: {
    readonly env: NodeJS.ProcessEnv;
    readonly address: string;
  },
): Promise<HybridHubListener | undefined> {
  const {
    HAUS_TLS_CERT_FILE: certFile,
    HAUS_TLS_KEY_FILE: keyFile,
    HAUS_TLS_PORT: rawPort,
  } = input.env;
  if (certFile === undefined && keyFile === undefined && rawPort === undefined) return undefined;
  const port = Number(rawPort);
  const address = input.env.HAUS_TLS_BIND_ADDRESS ?? input.address;
  if (
    !certFile ||
    !keyFile ||
    rawPort === undefined ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !isIP(address)
  ) {
    throw new Error('invalid_hybrid_tls_listener_configuration');
  }
  const [cert, key] = await Promise.all([readFile(certFile), readFile(keyFile)]);
  if (cert.length > 256 * 1024 || key.length > 256 * 1024)
    throw new Error('tls_identity_exceeds_limit');
  const certificate = new X509Certificate(cert);
  const sockets = new Set<Socket>();
  const server = createServer(
    { ...hybridServerOptions({ key, cert }), handshakeTimeout: 5000 },
    (req, res) => {
      try {
        if (!(req.socket instanceof TLSSocket)) throw new Error('tls_socket_required');
        enforceFreshServerHandshake(req.socket);
        http.emit('request', req, res);
      } catch {
        req.socket.destroy();
      }
    },
  );
  server.maxConnections = 64;
  server.headersTimeout = 10_000;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    try {
      if (!(req.socket instanceof TLSSocket)) throw new Error('tls_socket_required');
      enforceFreshServerHandshake(req.socket);
      http.emit('upgrade', req, socket, head);
    } catch {
      socket.destroy();
    }
  });
  server.on('secureConnection', (socket) => {
    try {
      enforceFreshServerHandshake(socket);
    } catch {
      socket.destroy();
    }
  });
  // Malformed/unsupported handshakes have no application owner or effect.
  server.on('tlsClientError', (_error, socket) => socket.destroy());
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening)
      await new Promise<void>((done, reject) =>
        server.close((error) => (error ? reject(error) : done())),
      );
  };
  try {
    await new Promise<void>((done, reject) => {
      const failed = (error: Error) => reject(error);
      server.once('error', failed);
      server.listen(port, address, () => {
        server.off('error', failed);
        done();
      });
    });
    const bound = server.address();
    if (!bound || typeof bound === 'string')
      throw new Error('hybrid_tls_listener_address_unavailable');
    return { port: bound.port, certificateFingerprint256: certificate.fingerprint256, close };
  } catch (error) {
    await close();
    throw error;
  }
}
