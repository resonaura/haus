/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const [first = 0, second, third] = bytes.subarray(index, index + 3);
    parts.push(
      ALPHABET[first >> 2]! +
        ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)]! +
        (second === undefined ? '=' : ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)]!) +
        (third === undefined ? '=' : ALPHABET[third & 0x3f]!),
    );
  }
  return parts.join('');
}
