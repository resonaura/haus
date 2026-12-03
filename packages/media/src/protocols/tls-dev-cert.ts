/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

function encodeDerLength(len: number): Buffer {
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
  return Buffer.concat([Buffer.from([tag]), encodeDerLength(content.length), content]);
}

function derSequence(items: readonly Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: readonly Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  const needsZero = (bytes[0]! & 0x80) !== 0;
  const val = needsZero ? Buffer.concat([Buffer.from([0]), bytes]) : bytes;
  return derTag(0x02, val);
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0]), bytes]));
}

function derOid(bytes: readonly number[]): Buffer {
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8(text: string): Buffer {
  return derTag(0x0c, Buffer.from(text, 'utf8'));
}

function derGeneralizedTime(date: Date): Buffer {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derTag(0x18, Buffer.from(`${y}${m}${d}${hh}${mm}${ss}Z`, 'ascii'));
}

/**
 * Generates a pure-Node self-signed X.509 v3 certificate & RSA-2048 private key in PEM format
 * for local Open Screen developer CastV2 TLS listeners (`experimental-dev-cert`).
 */
export function generateSelfSignedDevTlsCert(commonName = 'Haus Open Screen Dev Receiver'): {
  readonly keyPem: string;
  readonly certPem: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }));

  const sha256WithRsaAlgId = derSequence([
    derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), // 1.2.840.113549.1.1.11
    Buffer.from([0x05, 0x00]), // NULL
  ]);
  const commonNameOid = derOid([0x55, 0x04, 0x03]); // 2.5.4.3
  const name = derSequence([derSet([derSequence([commonNameOid, derUtf8(commonName)])])]);

  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + 365 * 24 * 3600_000);
  const validity = derSequence([derGeneralizedTime(notBefore), derGeneralizedTime(notAfter)]);

  const version = derTag(0xa0, derInteger(Buffer.from([2]))); // v3
  const serial = derInteger(randomBytes(8));

  const tbsCertificate = derSequence([
    version,
    serial,
    sha256WithRsaAlgId,
    name,
    validity,
    name,
    spkiDer,
  ]);

  const signature = sign('sha256', tbsCertificate, privateKey);
  const fullCertDer = derSequence([tbsCertificate, sha256WithRsaAlgId, derBitString(signature)]);
  const b64 = fullCertDer.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  const certPem = `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;

  return { keyPem, certPem };
}
