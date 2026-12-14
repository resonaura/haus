/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { CredentialCipher } from '@haus/core';
import { resolveOrProvisionMasterKey } from './key.js';

/**
 * AES-256-GCM cipher for encrypting stored network secrets in Hub local storage.
 * Output format: ivHex:authTagHex:ciphertextHex
 */
export class AesGcmCredentialCipher implements CredentialCipher {
  private readonly key: Buffer;

  constructor(keyMaterial?: Buffer | string, options?: { readonly dataDir?: string }) {
    if (keyMaterial) {
      if (typeof keyMaterial === 'string') {
        this.key = createHash('sha256').update(keyMaterial).digest();
      } else if (keyMaterial.length === 32) {
        this.key = keyMaterial;
      } else {
        this.key = createHash('sha256').update(keyMaterial).digest();
      }
    } else if (process.env.HAUS_CREDENTIAL_KEY?.trim()) {
      this.key = createHash('sha256').update(process.env.HAUS_CREDENTIAL_KEY.trim()).digest();
    } else {
      this.key = resolveOrProvisionMasterKey({ dataDir: options?.dataDir });
    }
  }

  public async encrypt(plaintext: Uint8Array): Promise<string> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  public async decrypt(ciphertext: string): Promise<Uint8Array> {
    const parts = ciphertext.split(':');
    if (parts.length !== 3) {
      throw new Error('invalid_ciphertext_format');
    }
    const [ivHex, tagHex, dataHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    const data = Buffer.from(dataHex, 'hex');

    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return new Uint8Array(decrypted);
  }
}
