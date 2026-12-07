/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { isIP, type Socket } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSeq(items: readonly Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: readonly Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(bytes: Buffer): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0 && (bytes[start + 1]! & 0x80) === 0) {
    start++;
  }
  const trimmed = bytes.subarray(start);
  const prefixed =
    (trimmed[0]! & 0x80) !== 0 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed;
  return derTag(0x02, prefixed);
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0]), bytes]));
}

function derOctetString(bytes: Buffer): Buffer {
  return derTag(0x04, bytes);
}

function derOid(bytes: readonly number[]): Buffer {
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8(text: string): Buffer {
  return derTag(0x0c, Buffer.from(text, 'utf8'));
}

function derUtcOrGenTime(date: Date): Buffer {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derTag(0x18, Buffer.from(`${y}${m}${d}${hh}${mm}${ss}Z`, 'ascii'));
}

function encodeIpv4Bytes(ip: string): Buffer | undefined {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return undefined;
  }
  return Buffer.from(parts);
}

export function collectLocalLanIpv4Addresses(): readonly string[] {
  const ifaces = networkInterfaces();
  const seen = new Set<string>();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;
      seen.add(entry.address);
    }
  }
  return [...seen].sort();
}

export interface GeneratedLocalTlsCert {
  readonly keyPem: string;
  readonly certPem: string;
  readonly fingerprint256: string;
  readonly sanDns: readonly string[];
  readonly sanIps: readonly string[];
}

/**
 * Generates a pure-Node ECDSA P-256 X.509 v3 TLS certificate with full Subject Alternative Name
 * (SAN) extensions covering `localhost`, `<hostname>.local`, `127.0.0.1`, and all local LAN IPv4
 * addresses so iOS Safari and Android Chrome recognize the certificate as valid for HTTPS mic capture.
 */
export function generateLocalLanHttpsCert(options?: {
  readonly commonName?: string;
  readonly extraDns?: readonly string[];
  readonly extraIps?: readonly string[];
  readonly validityDays?: number;
}): GeneratedLocalTlsCert {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }));

  const host = hostname().replace(/[^a-zA-Z0-9.-]/g, '') || 'haus-hub';
  const sanDns = [
    ...new Set([
      'localhost',
      host,
      host.endsWith('.local') ? host : `${host}.local`,
      ...(options?.extraDns ?? []),
    ]),
  ];
  const sanIps = [
    ...new Set([
      '127.0.0.1',
      ...collectLocalLanIpv4Addresses(),
      ...(options?.extraIps ?? []).filter((ip) => isIP(ip) === 4),
    ]),
  ];

  // ecdsa-with-SHA256 (1.2.840.10045.4.3.2)
  const ecdsaSha256AlgId = derSeq([derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])]);
  const cnOid = derOid([0x55, 0x04, 0x03]);
  const orgOid = derOid([0x55, 0x04, 0x0a]);
  const name = derSeq([
    derSet([derSeq([orgOid, derUtf8('Haus Local Hub')])]),
    derSet([derSeq([cnOid, derUtf8(options?.commonName ?? sanIps[1] ?? 'localhost')])]),
  ]);

  const now = new Date();
  const days = Math.max(1, Math.min(820, options?.validityDays ?? 395));
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const notAfter = new Date(now.getTime() + days * 24 * 3600_000);
  const validity = derSeq([derUtcOrGenTime(notBefore), derUtcOrGenTime(notAfter)]);

  const sanEntries: Buffer[] = [];
  for (const dns of sanDns) {
    sanEntries.push(derTag(0x82, Buffer.from(dns, 'ascii'))); // dNSName [2]
  }
  for (const ip of sanIps) {
    const ipBytes = encodeIpv4Bytes(ip);
    if (ipBytes) sanEntries.push(derTag(0x87, ipBytes)); // iPAddress [7]
  }

  // BasicConstraints (2.5.29.19): CA=FALSE
  const basicConstraintsExt = derSeq([
    derOid([0x55, 0x1d, 0x13]),
    Buffer.from([0x01, 0x01, 0xff]), // critical = TRUE
    derOctetString(derSeq([])),
  ]);
  // KeyUsage (2.5.29.15): digitalSignature (bit 0) | keyEncipherment (bit 2) => 0xA0 (5 unused bits)
  const keyUsageExt = derSeq([
    derOid([0x55, 0x1d, 0x0f]),
    Buffer.from([0x01, 0x01, 0xff]),
    derOctetString(derTag(0x03, Buffer.from([0x05, 0xa0]))),
  ]);
  // ExtKeyUsage (2.5.29.37): id-kp-serverAuth (1.3.6.1.5.5.7.3.1)
  const ekuExt = derSeq([
    derOid([0x55, 0x1d, 0x25]),
    derOctetString(derSeq([derOid([0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01])])),
  ]);
  // SubjectAltName (2.5.29.17)
  const sanExt = derSeq([derOid([0x55, 0x1d, 0x11]), derOctetString(derSeq(sanEntries))]);

  const extensions = derTag(0xa3, derSeq([basicConstraintsExt, keyUsageExt, ekuExt, sanExt]));
  const version = derTag(0xa0, derInt(Buffer.from([2]))); // v3
  const serial = derInt(Buffer.concat([Buffer.from([0x01]), randomBytes(8)]));

  const tbs = derSeq([
    version,
    serial,
    ecdsaSha256AlgId,
    name,
    validity,
    name,
    spkiDer,
    extensions,
  ]);
  const signature = sign('sha256', tbs, privateKey);
  const fullDer = derSeq([tbs, ecdsaSha256AlgId, derBitString(signature)]);
  const b64 = fullDer.toString('base64');
  const certPem = `-----BEGIN CERTIFICATE-----\n${(b64.match(/.{1,64}/g) ?? [b64]).join('\n')}\n-----END CERTIFICATE-----\n`;
  const parsed = new X509Certificate(certPem);

  return {
    keyPem,
    certPem,
    fingerprint256: parsed.fingerprint256,
    sanDns,
    sanIps,
  };
}

export async function loadOrCreatePersistedLocalTlsCert(
  dataDirectory: string,
): Promise<GeneratedLocalTlsCert> {
  const tlsDir = join(dataDirectory, 'tls');
  const keyPath = join(tlsDir, 'local-https-key.pem');
  const certPath = join(tlsDir, 'local-https-cert.pem');
  const currentLanIps = collectLocalLanIpv4Addresses();

  try {
    const [keyPem, certPem] = await Promise.all([
      readFile(keyPath, 'utf8'),
      readFile(certPath, 'utf8'),
    ]);
    const parsed = new X509Certificate(certPem);
    const expiresAt = Date.parse(parsed.validTo);
    const san = parsed.subjectAltName ?? '';
    const coversAllLanIps = currentLanIps.every((ip) => san.includes(`IP Address:${ip}`));
    if (
      Number.isFinite(expiresAt) &&
      expiresAt - Date.now() > 30 * 24 * 3600_000 &&
      coversAllLanIps
    ) {
      return {
        keyPem,
        certPem,
        fingerprint256: parsed.fingerprint256,
        sanDns: [],
        sanIps: ['127.0.0.1', ...currentLanIps],
      };
    }
  } catch {
    // Missing or unreadable persisted cert; generate fresh below
  }

  const generated = generateLocalLanHttpsCert();
  try {
    await mkdir(tlsDir, { recursive: true, mode: 0o700 });
    await writeFile(keyPath, generated.keyPem, { mode: 0o600 });
    await writeFile(certPath, generated.certPem, { mode: 0o644 });
  } catch {
    // Read-only data directory: still serve in-memory generated TLS cert cleanly
  }
  return generated;
}

export interface LocalBrowserHttpsListener {
  readonly port: number;
  readonly certPem: string;
  readonly fingerprint256: string;
  readonly selfSigned: boolean;
  close(): Promise<void>;
}

/**
 * Opens a standard browser-compatible HTTPS listener (TLS 1.2/1.3, X25519/P-256) sharing the
 * exact same NestJS HTTP routes so smartphone browsers (iOS Safari / Android Chrome) receive a
 * secure context for QR acoustic microphone calibration without breaking the strict PQ hybrid listener.
 */
export async function openLocalBrowserHttpsListener(
  http: HttpServer,
  input: {
    readonly dataDirectory: string;
    readonly address: string;
    readonly httpPort: number;
    readonly env: NodeJS.ProcessEnv;
  },
): Promise<LocalBrowserHttpsListener | undefined> {
  if (input.env.HAUS_LOCAL_HTTPS === '0') return undefined;
  const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
  const explicitlyRequested =
    input.env.HAUS_LOCAL_HTTPS === '1' || input.env.HAUS_LOCAL_HTTPS_PORT !== undefined;
  if (isTestEnv && !explicitlyRequested) return undefined;

  const explicitPort =
    input.env.HAUS_LOCAL_HTTPS_PORT !== undefined
      ? Number(input.env.HAUS_LOCAL_HTTPS_PORT)
      : undefined;
  if (
    explicitPort !== undefined &&
    (!Number.isInteger(explicitPort) || explicitPort < 0 || explicitPort > 65535)
  ) {
    throw new Error('invalid_local_https_port');
  }

  const material = await loadOrCreatePersistedLocalTlsCert(input.dataDirectory);
  const sockets = new Set<Socket>();
  const server = createHttpsServer(
    {
      key: material.keyPem,
      cert: material.certPem,
      minVersion: 'TLSv1.2',
      ecdhCurve: 'X25519:prime256v1:secp384r1',
      handshakeTimeout: 8000,
    },
    (req, res) => {
      http.emit('request', req, res);
    },
  );
  server.maxConnections = 64;
  server.headersTimeout = 12_000;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    http.emit('upgrade', req, socket, head);
  });
  server.on('tlsClientError', (_err, socket) => socket.destroy());

  const close = async () => {
    for (const s of sockets) s.destroy();
    if (server.listening) {
      await new Promise<void>((done, reject) =>
        server.close((err) => (err ? reject(err) : done())),
      );
    }
  };

  const tryListen = (port: number) =>
    new Promise<void>((done, reject) => {
      const onError = (err: Error) => reject(err);
      server.once('error', onError);
      server.listen(port, input.address, () => {
        server.off('error', onError);
        done();
      });
    });

  try {
    const preferredPort =
      explicitPort !== undefined
        ? explicitPort
        : input.httpPort > 0 && input.httpPort < 65535
          ? input.httpPort + 1
          : 0;
    try {
      await tryListen(preferredPort);
    } catch (err) {
      // If httpPort + 1 is occupied and port was not explicitly forced, fall back to an ephemeral port.
      if (explicitPort === undefined && preferredPort !== 0) {
        await tryListen(0);
      } else {
        throw err;
      }
    }
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw new Error('local_https_address_unavailable');
    return {
      port: bound.port,
      certPem: material.certPem,
      fingerprint256: material.fingerprint256,
      selfSigned: true,
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}
