/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { AssistedJobCoordinator } from '../../src/hub/assisted-jobs.js';
import {
  catalogCanonicalDigest,
  evaluateOtaCatalog,
  type SignedOtaCatalog,
} from '../../src/protocol/ota-catalog.js';

describe('Client-Assisted Scoped Jobs & Signed OTA Catalog (Stage J)', () => {
  it('enforces single-executor ownership, scopes, expiry, and Hub-side result validation', () => {
    let now = 10_000;
    const coord = new AssistedJobCoordinator(() => now);
    const j1 = coord.create({
      jobId: 'job-1',
      kind: 'discovery',
      capability: 'device.discovery',
      scope: 'commissioning:lan',
      idempotencyKey: 'idem-1',
      ttlMs: 30_000,
    });
    // Idempotency returns identical job.
    expect(coord.create({ ...j1, jobId: 'job-dup', ttlMs: 30_000 }).jobId).toBe('job-1');

    // Unauthorized client scope cannot claim job.
    expect(coord.claim('job-1', 'phone-guest', ['read:state'])).toBeUndefined();
    // First authorized phone claims exclusively; second phone cannot steal it.
    const claimed = coord.claim('job-1', 'phone-owner', ['commissioning:lan']);
    expect(claimed?.executorClientId).toBe('phone-owner');
    expect(coord.claim('job-1', 'phone-2', ['commissioning:lan'])).toBeUndefined();

    // Hub rejects camera discovery injection on Nano!
    const rejected = coord.complete(
      'job-1',
      'phone-owner',
      { deviceType: 'camera' },
      (_job, res) =>
        (res as { deviceType?: string }).deviceType === 'camera'
          ? { ok: false, reason: 'camera_refused_on_nano' }
          : { ok: true },
    );
    expect(rejected.status).toBe('rejected');
    expect(rejected.rejectionReason).toBe('camera_refused_on_nano');

    // TTL expiry works cleanly when no client completes a job.
    coord.create({
      jobId: 'job-2',
      kind: 'oauth_flow',
      capability: 'device.commissioning',
      scope: 'oauth:hue',
      idempotencyKey: 'idem-2',
      ttlMs: 5_000,
    });
    now += 10_000;
    expect(coord.get('job-2')?.status).toBe('expired');
  });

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
