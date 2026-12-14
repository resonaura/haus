/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAPABILITY_REGISTRY,
  EMBEDDED_TARGET_HARDWARE,
  MAX_CAPABILITY_CODE,
  capabilityIdsToMask,
  designCapabilities,
} from '../../src/capabilities/index.js';

// The generated C header is what firmware compiles against; it must match this registry.
const header = readFileSync(resolve('packages/native/generated/haus/caps.h'), 'utf8');

function macro(name: string): string | undefined {
  return new RegExp(`^#define ${name} (.+)$`, 'm').exec(header)?.[1]?.trim();
}

describe('generated native capability header', () => {
  it('carries every registry code', () => {
    for (const definition of CAPABILITY_REGISTRY) {
      const name = `HAUS_CAP_${definition.id
        .split('.')
        .flatMap((p) => p.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' '))
        .join('_')
        .toUpperCase()}`;
      expect(macro(name), name).toBe(`${definition.code}u`);
    }
    expect(macro('HAUS_CAP_MAX_CODE')).toBe(`${MAX_CAPABILITY_CODE}u`);
    expect(macro('HAUS_CAP_COUNT')).toBe(`${CAPABILITY_REGISTRY.length}u`);
  });

  it('carries the same design masks the TypeScript hardware rules compute', () => {
    const bytes = (MAX_CAPABILITY_CODE >> 3) + 1;
    for (const [target, hardware] of Object.entries(EMBEDDED_TARGET_HARDWARE)) {
      const expected = new Uint8Array(bytes);
      expected.set(capabilityIdsToMask(designCapabilities(hardware, CAPABILITY_REGISTRY)));
      const text = macro(`HAUS_CAP_DESIGN_${target.toUpperCase().replaceAll('-', '_')}`);
      const actual = (text ?? '')
        .replace(/[{}\s]/g, '')
        .split(',')
        .map((b) => Number.parseInt(b, 16));
      expect(actual, target).toEqual([...expected]);
    }
  });
});
