/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign as edSign,
  verify as edVerify,
  type KeyObject,
} from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export interface ClusterPublicIdentity {
  readonly hubId: string;
  readonly signingPublicKey: string;
  readonly exchangePublicKey: string;
  readonly keyFingerprint: string;
}

interface PersistedIdentityFile {
  readonly version: 1;
  readonly hubId: string;
  readonly signingPublicKey: string;
  readonly signingPrivateKey: string;
  readonly exchangePublicKey: string;
  readonly exchangePrivateKey: string;
}

const IDENTITY_FILENAME = 'cluster-identity.json';

function computeKeyFingerprint(signingPublicKey: string, exchangePublicKey: string): string {
  return createHash('sha256')
    .update(signingPublicKey)
    .update('\n')
    .update(exchangePublicKey)
    .digest('hex');
}

function generateKeyMaterial(hubId: string): PersistedIdentityFile {
  const ed = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const x25519 = generateKeyPairSync('x25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    version: 1,
    hubId,
    signingPublicKey: ed.publicKey,
    signingPrivateKey: ed.privateKey,
    exchangePublicKey: x25519.publicKey,
    exchangePrivateKey: x25519.privateKey,
  };
}

function isValidPersistedIdentity(
  value: unknown,
  expectedHubId: string,
): value is PersistedIdentityFile {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.version === 1 &&
    obj.hubId === expectedHubId &&
    typeof obj.signingPublicKey === 'string' &&
    typeof obj.signingPrivateKey === 'string' &&
    typeof obj.exchangePublicKey === 'string' &&
    typeof obj.exchangePrivateKey === 'string'
  );
}

/**
 * Per-Hub cryptographic identity combining Ed25519 authentication/fencing signatures
 * and X25519 key agreement for forward-secret E2EE credential/config/cache envelopes.
 */
export class ClusterCryptoIdentity {
  readonly hubId: string;
  readonly signingPublicKey: string;
  readonly exchangePublicKey: string;
  readonly keyFingerprint: string;
  private readonly signingPrivateKeyObj: KeyObject;
  private readonly exchangePrivateKeyObj: KeyObject;

  private constructor(material: PersistedIdentityFile) {
    this.hubId = material.hubId;
    this.signingPublicKey = material.signingPublicKey;
    this.exchangePublicKey = material.exchangePublicKey;
    this.keyFingerprint = computeKeyFingerprint(
      material.signingPublicKey,
      material.exchangePublicKey,
    );
    this.signingPrivateKeyObj = createPrivateKey(material.signingPrivateKey);
    this.exchangePrivateKeyObj = createPrivateKey(material.exchangePrivateKey);
  }

  static loadOrCreate(hubId: string, dataDir?: string): ClusterCryptoIdentity {
    if (dataDir === undefined) return new ClusterCryptoIdentity(generateKeyMaterial(hubId));
    if (!dataDir.trim()) throw new Error('cluster_identity_directory_required');
    const filePath = join(resolve(dataDir.trim()), IDENTITY_FILENAME);
    const readIdentity = (): ClusterCryptoIdentity => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
          throw error;
        throw new Error('cluster_identity_unreadable');
      }
      if (!isValidPersistedIdentity(parsed, hubId)) throw new Error('cluster_identity_invalid');
      try {
        const identity = new ClusterCryptoIdentity(parsed);
        const signing = createPublicKey(identity.signingPrivateKeyObj).export({
          type: 'spki',
          format: 'der',
        });
        const exchange = createPublicKey(identity.exchangePrivateKeyObj).export({
          type: 'spki',
          format: 'der',
        });
        if (
          identity.signingPrivateKeyObj.asymmetricKeyType !== 'ed25519' ||
          identity.exchangePrivateKeyObj.asymmetricKeyType !== 'x25519' ||
          !signing.equals(
            createPublicKey(parsed.signingPublicKey).export({ type: 'spki', format: 'der' }),
          ) ||
          !exchange.equals(
            createPublicKey(parsed.exchangePublicKey).export({ type: 'spki', format: 'der' }),
          )
        ) {
          throw new Error('mismatch');
        }
        return identity;
      } catch {
        throw new Error('cluster_identity_key_mismatch');
      }
    };
    try {
      return readIdentity();
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT')
        throw error;
    }
    const generated = generateKeyMaterial(hubId);
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    const fd = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    try {
      try {
        writeFileSync(fd, JSON.stringify(generated), 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      // Publish a complete file atomically without ever overwriting another identity.
      try {
        linkSync(temporary, filePath);
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST')
          throw error;
      }
      return readIdentity();
    } finally {
      unlinkSync(temporary);
    }
  }

  publicIdentity(): ClusterPublicIdentity {
    return {
      hubId: this.hubId,
      signingPublicKey: this.signingPublicKey,
      exchangePublicKey: this.exchangePublicKey,
      keyFingerprint: this.keyFingerprint,
    };
  }

  getExchangePrivateKey(): KeyObject {
    return this.exchangePrivateKeyObj;
  }

  signPayload(payload: Uint8Array): string {
    return edSign(null, payload, this.signingPrivateKeyObj).toString('base64url');
  }

  static verifySignature(
    publicKeyPem: string,
    payload: Uint8Array,
    signatureBase64Url: string,
  ): boolean {
    try {
      const publicKey = createPublicKey(publicKeyPem);
      const signature = Buffer.from(signatureBase64Url, 'base64url');
      if (signature.length !== 64) return false;
      return edVerify(null, payload, publicKey, signature);
    } catch {
      return false;
    }
  }

  static validatePeerPublicIdentity(candidate: unknown): candidate is ClusterPublicIdentity {
    if (!candidate || typeof candidate !== 'object') return false;
    const obj = candidate as Record<string, unknown>;
    if (
      typeof obj.hubId !== 'string' ||
      !obj.hubId ||
      typeof obj.signingPublicKey !== 'string' ||
      typeof obj.exchangePublicKey !== 'string'
    ) {
      return false;
    }
    try {
      const signKey = createPublicKey(obj.signingPublicKey);
      const exchKey = createPublicKey(obj.exchangePublicKey);
      return signKey.asymmetricKeyType === 'ed25519' && exchKey.asymmetricKeyType === 'x25519';
    } catch {
      return false;
    }
  }
}
