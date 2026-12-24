/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { toBase64 } from './base64';
import { MobilePersistence, type SecureKeyValueStore } from './mobile-persistence';
import { openMmkv } from './mmkv';

const keychainOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** A 24-byte cryptographic random value encoded as exactly 32 UTF-8 bytes for MMKV AES-256. */
async function createCacheEncryptionKey(): Promise<string> {
  return toBase64(await Crypto.getRandomBytesAsync(24));
}

/** People read this error on the first screen, where the words of the system say nothing to them. */
async function secured<T>(access: Promise<T>): Promise<T> {
  try {
    return await access;
  } catch (cause) {
    throw new Error('This device did not open its secure storage. Unlock it and open Haus again.', {
      cause,
    });
  }
}

export const secureStore: SecureKeyValueStore = {
  get: (key) => secured(SecureStore.getItemAsync(key, keychainOptions)),
  set: (key, value) => secured(SecureStore.setItemAsync(key, value, keychainOptions)),
  remove: (key) => secured(SecureStore.deleteItemAsync(key, keychainOptions)),
};

export const mobilePersistence = new MobilePersistence({
  secureStore,
  openEncryptedCache: (encryptionKey) =>
    openMmkv({
      id: 'haus-home-snapshots-v1',
      encryptionKey,
      encryptionType: 'AES-256',
      recoveryStrategy: 'recover-on-error',
      compareBeforeSet: true,
    }),
  sha256: (value) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value),
  createEncryptionKey: createCacheEncryptionKey,
});
