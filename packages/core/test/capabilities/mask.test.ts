/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  MAX_CAPABILITY_CODE,
  capabilityIdsToMask,
  capabilityMaskFromHex,
  capabilityMaskToHex,
  capabilityMaskToIds,
  decodeCapabilityMask,
  encodeCapabilityMask,
} from '../../src/capabilities/index.js';

describe('capability masks', () => {
  it('round-trips codes beyond 64 bits', () => {
    const codes = [1, 7, 8, 63, 64, 65, 200];
    const bytes = encodeCapabilityMask(codes);
    expect(bytes.length).toBe(26);
    expect(decodeCapabilityMask(bytes)).toEqual(codes);
    expect(capabilityMaskFromHex(capabilityMaskToHex(bytes))).toEqual(bytes);
  });

  it('uses little-endian bit order within each byte', () => {
    expect(capabilityMaskToHex(encodeCapabilityMask([0, 9]))).toBe('0102');
    expect(capabilityMaskToHex(encodeCapabilityMask([]))).toBe('');
  });

  it('maps registry ids and reports codes this build does not know', () => {
    const mask = capabilityIdsToMask(['hub.core', 'camera.live']);
    const withFuture = encodeCapabilityMask([
      ...decodeCapabilityMask(mask),
      MAX_CAPABILITY_CODE + 5,
    ]);
    expect(capabilityMaskToIds(withFuture)).toEqual({
      ids: ['hub.core', 'camera.live'],
      unknownCodes: [MAX_CAPABILITY_CODE + 5],
    });
  });

  it('rejects out-of-range codes and malformed text', () => {
    expect(() => encodeCapabilityMask([-1])).toThrow(RangeError);
    expect(() => encodeCapabilityMask([1.5])).toThrow(RangeError);
    expect(() => encodeCapabilityMask([1 << 20])).toThrow(RangeError);
    expect(() => capabilityMaskFromHex('abc')).toThrow(RangeError);
    expect(() => capabilityMaskFromHex('zz')).toThrow(RangeError);
    expect(() => capabilityMaskFromHex('AB')).toThrow(RangeError);
  });
});
