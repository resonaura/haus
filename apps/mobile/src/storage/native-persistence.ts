/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { createMMKV } from 'react-native-mmkv';
import { toBase64 } from './base64';
import { MobilePersistence, type SecureKeyValueStore } from './mobile-persistence';

const keychainOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** A 24-byte cryptographic random value encoded as exactly 32 UTF-8 bytes for MMKV AES-256. */
async function createCacheEncryptionKey(): Promise<string> {
  return toBase64(await Crypto.getRandomBytesAsync(24));
}

export const secureStore: SecureKeyValueStore = {
  get: (key) => SecureStore.getItemAsync(key, keychainOptions),
  set: (key, value) => SecureStore.setItemAsync(key, value, keychainOptions),
  remove: (key) => SecureStore.deleteItemAsync(key, keychainOptions),
};

export const mobilePersistence = new MobilePersistence({
  secureStore,
  openEncryptedCache: (encryptionKey) =>
    createMMKV({
      id: 'haus-home-snapshots-v1',
      encryptionKey,
      encryptionType: 'AES-256',
      recoveryStrategy: 'recover-on-error',
      compareBeforeSet: true,
    }),
  sha256: (value) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value),
  createEncryptionKey: createCacheEncryptionKey,
});
