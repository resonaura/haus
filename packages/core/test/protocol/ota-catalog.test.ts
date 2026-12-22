/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  catalogCanonicalDigest,
  evaluateOtaCatalog,
  type SignedOtaCatalog,
} from '../../src/protocol/ota-catalog.js';

describe('Signed OTA catalog (Stage J)', () => {
  it('evaluates signed GitHub Releases OTA catalog with DEV/PROD separation & multi-MCU order', () => {
    const body = {
      schema: 'haus.ota.catalog.v1' as const,
      domain: 'production' as const,
      catalogVersion: 3,
      publishedAtMs: 1_800_000_000_000,
      expiresAtMs: 1_900_000_000_000,
      entries: [
        {
          downloadUrl: 'https://github.com/resonaura/haus/releases/download/v1.2.0/mini-p4.bin',
          multiMcuOrder: ['rcp', 'net', 'main'],
          manifest: {
            schema: 'haus.release.v1' as const,
            product: 'mini' as const,
            domain: 'production' as const,
            channel: 'stable',
            releaseId: 'v1.2.0',
            sequence: 12,
            version: '1.2.0',
            buildId: 'b12',
            commit: 'abcdef123456',
            dirty: false,
            timestamp: 1_800_000_000,
            expires: 1_900_000_000,
            keyGeneration: 1,
            target: {
              board: 'mini-p4-c5-h2',
              os: 'esp-idf',
              arch: 'riscv32',
              runtime: 'idf5.5',
              protocol: 1,
            },
            minimumSequence: 10,
            epoch: 1,
            data: { min: 1, max: 1, next: 1, reversible: true },
            dependencies: [],
            requiredBytes: 1_000_000,
            changelog: 'OTA update',
            sbomSha256: 'a'.repeat(64),
            oci: null,
            artifacts: [],
          },
        },
      ],
    };
    const digest = catalogCanonicalDigest(body);
    const catalog: SignedOtaCatalog = { ...body, bodySha256: digest, signatureB64: 'sig-ok' };

    // Wrong trust domain refused!
    expect(
      evaluateOtaCatalog(catalog, {
        expectedDomain: 'dev',
        product: 'mini',
        board: 'mini-p4-c5-h2',
        currentSequence: 11,
        minCatalogVersion: 2,
        nowMs: 1_850_000_000_000,
        verifySignature: () => true,
      }).reason,
    ).toBe('trust_domain_mismatch');

    const ok = evaluateOtaCatalog(catalog, {
      expectedDomain: 'production',
      product: 'mini',
      board: 'mini-p4-c5-h2',
      currentSequence: 11,
      minCatalogVersion: 2,
      nowMs: 1_850_000_000_000,
      verifySignature: (d, s) => d === digest && s === 'sig-ok',
    });
    expect(ok.eligible).toBe(true);
    expect(ok.applyOrder).toEqual(['rcp', 'net', 'main']);
  });
});
