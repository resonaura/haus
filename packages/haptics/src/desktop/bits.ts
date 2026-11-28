/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** sysfs prints native-word bitmaps, most significant word first. */
export function kernelBit(bitmap: string, bit: number): boolean {
  const encoded = bitmap.trim();
  if (
    !Number.isSafeInteger(bit) ||
    bit < 0 ||
    bitmap.length > 4096 ||
    !/^[\da-f]{1,16}(?:\s+[\da-f]{1,16})*$/i.test(encoded)
  )
    return false;
  const words = encoded.split(/\s+/).reverse();
  const word = words[Math.floor(bit / 64)];
  return word !== undefined && (BigInt('0x' + word) & (1n << BigInt(bit % 64))) !== 0n;
}
