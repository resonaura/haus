/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { capabilityByCode, type CapabilityId, capabilityDefinition } from './registry.js';

/**
 * Compact capability sets for constrained links and firmware (Phase 78 §49.2). Bit `code` of a
 * little-endian byte string marks a capability; the string grows with the registry instead of
 * being capped at 64 bits, and a reader ignores codes it does not know. Hex is the text form.
 */

export const MAX_MASK_BYTES = 8192;

export function encodeCapabilityMask(codes: Iterable<number>): Uint8Array {
  let max = -1;
  const list: number[] = [];
  for (const code of codes) {
    if (!Number.isInteger(code) || code < 0 || code >= MAX_MASK_BYTES * 8)
      throw new RangeError(`capability code out of range: ${code}`);
    list.push(code);
    if (code > max) max = code;
  }
  const bytes = new Uint8Array(max < 0 ? 0 : (max >> 3) + 1);
  for (const code of list) bytes[code >> 3] = (bytes[code >> 3] ?? 0) | (1 << (code & 7));
  return bytes;
}

export function decodeCapabilityMask(bytes: Uint8Array): number[] {
  if (bytes.length > MAX_MASK_BYTES) throw new RangeError('capability mask too large');
  const codes: number[] = [];
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index] ?? 0;
    for (let bit = 0; bit < 8; bit += 1) if (byte & (1 << bit)) codes.push(index * 8 + bit);
  }
  return codes;
}

export function capabilityMaskToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function capabilityMaskFromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || hex.length > MAX_MASK_BYTES * 2 || !/^[0-9a-f]*$/.test(hex))
    throw new RangeError('invalid capability mask');
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1)
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

export function capabilityIdsToMask(ids: Iterable<CapabilityId>): Uint8Array {
  return encodeCapabilityMask(Array.from(ids, (id) => capabilityDefinition(id).code));
}

/** Known ids in the mask, plus the codes this build does not recognise. */
export function capabilityMaskToIds(bytes: Uint8Array): {
  ids: CapabilityId[];
  unknownCodes: number[];
} {
  const ids: CapabilityId[] = [];
  const unknownCodes: number[] = [];
  for (const code of decodeCapabilityMask(bytes)) {
    const definition = capabilityByCode(code);
    if (definition) ids.push(definition.id);
    else unknownCodes.push(code);
  }
  return { ids, unknownCodes };
}
