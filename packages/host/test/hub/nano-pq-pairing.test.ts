/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * End-to-end interoperability test for HAUS hybrid post-quantum pairing (`haus-pq-v1`, Phase 78 A16):
 * pairs the authoritative Node.js / OpenSSL 3.5+ `respondToHybridOffer()` from
 * `apps/hub/src/auth/pq-pairing.ts` directly against the real C++23 Nano runtime (`nano-tls-server`)
 * over pinned TLS, verifying exact transcript hash, dual Ed25519 + ML-DSA-65 signatures,
 * byte-for-byte identical HKDF-SHA256 hybrid sessionKey, downgrade/replay/tamper rejections,
 * and concurrent automation/status responsiveness during PQ handshakes.
 */

import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  generateHybridIdentity,
  HAUS_PQ_SUITE_ID,
  respondToHybridOffer,
  type HybridPairingOffer,
} from '../../../../apps/hub/src/auth/pq-pairing.ts';
import { ensureNanoTlsServerBinary, NanoProcess, pinnedHttps } from './nano-slice-harness.ts';

describe('Nano hybrid post-quantum pairing interoperability (haus-pq-v1)', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'haus-nano-pq-'));
  const bin = ensureNanoTlsServerBinary(true);

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('completes byte-for-byte interoperable X25519+ML-KEM-768 / Ed25519+ML-DSA-65 enrollment over pinned TLS', async () => {
    const flash = join(workDir, 'nano-pq.flash');
    const { proc, boot } = await NanoProcess.spawn(bin, flash);
    try {
      // 1. Request hybrid PQ offer from Nano.
      const offerRes = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/pq/offer',
      });
      expect(offerRes.status).toBe(200);
      const offer = offerRes.body as HybridPairingOffer & { posture: string };
      expect(offer.posture).toBe('hybrid-pq');
      expect(offer.suite).toBe(HAUS_PQ_SUITE_ID);
      expect(offer.hubId).toBe(boot.hubId);
      expect(offer.homeId).toBe(boot.homeId);

      // 2. Run unmodified apps/hub/src/auth/pq-pairing.ts client responder!
      const clientId = generateHybridIdentity();
      const clientSide = respondToHybridOffer(offer, 'desktop-pq-client', clientId, 0);

      // 3. Reject downgrade attempt.
      const downRes = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/pq/complete',
        body: { ...clientSide.response, suite: 'classical-only', setupPop: boot.setupPop },
      });
      expect(downRes.status).toBe(400);
      expect((downRes.body as { error: string }).error).toBe('pq_downgrade_rejected');

      // 4. Reject tampered ML-DSA-65 signature (even though Ed25519 is intact).
      const tamperedSig = Buffer.from(clientSide.response.mldsaSignatureB64, 'base64');
      tamperedSig[10] ^= 0xff;
      const badDsaRes = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/pq/complete',
        body: {
          ...clientSide.response,
          mldsaSignatureB64: tamperedSig.toString('base64'),
          setupPop: boot.setupPop,
        },
      });
      expect(badDsaRes.status).toBe(401);
      expect((badDsaRes.body as { error: string }).error).toBe('pq_client_authentication_failed');

      // 5. Complete valid hybrid PQ pairing with setupPop.
      const completeRes = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/pq/complete',
        body: {
          ...clientSide.response,
          setupPop: boot.setupPop,
          clientName: 'MacBook PQ',
        },
      });
      expect(completeRes.status).toBe(200);
      const done = completeRes.body as {
        posture: string;
        suite: string;
        transcriptHashHex: string;
        hubEd25519SigB64: string;
        hubMldsaSigB64: string;
        sessionKeyProofHex: string;
        sessionId: string;
        sessionToken: string;
        refreshToken: string;
        role: string;
      };
      expect(done.posture).toBe('hybrid-pq');
      expect(done.suite).toBe(HAUS_PQ_SUITE_ID);
      expect(done.role).toBe('admin');

      // Verify BOTH Hub Ed25519 + ML-DSA-65 confirmation signatures with Node/OpenSSL!
      expect(clientSide.verifyHubConfirm(done.hubEd25519SigB64, done.hubMldsaSigB64)).toBe(true);

      // Verify BOTH sides derived the EXACT same 32-byte hybrid sessionKey!
      const expectedProof = createHmac('sha256', clientSide.sessionKey)
        .update('HAUS-PQ-SESSION-BIND:')
        .update(done.sessionId)
        .update(Buffer.from(done.transcriptHashHex, 'hex'))
        .digest('hex');
      expect(done.sessionKeyProofHex).toBe(expectedProof);

      // 6. Replay of the completed payload is strictly rejected.
      const replayRes = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/pq/complete',
        body: { ...clientSide.response, setupPop: boot.setupPop },
      });
      expect(replayRes.status).toBe(409);
      expect((replayRes.body as { error: string }).error).toBe('pq_pairing_replay');

      // 7. Issued session authenticates cleanly and advertises security.pqPairing = available.
      const capRes = await pinnedHttps(boot.staPort, boot.certPem, {
        path: '/api/capabilities',
        bearer: done.sessionToken,
      });
      expect(capRes.status).toBe(200);
      const caps = (capRes.body as { capabilities: Array<{ id: string; state: string }> })
        .capabilities;
      expect(caps.find((c) => c.id === 'security.pqPairing')?.state).toBe('available');

      // 8. Second client requires admin-approved grant; pairing with grantId succeeds over PQ!
      const req2 = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/challenge',
        bearer: done.sessionToken,
        body: { clientName: 'Mobile PQ', role: 'member' },
      });
      expect(req2.status).toBe(201);
      const r2 = req2.body as { sessionId: string; challengeCode: string; nonce: string };
      const conf2 = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/confirm',
        body: {
          sessionId: r2.sessionId,
          challengeCode: r2.challengeCode,
          nonce: r2.nonce,
          clientId: 'mobile-pq-1',
          clientName: 'Mobile PQ',
          expectedHomeId: boot.homeId,
          expectedHubId: boot.hubId,
        },
      });
      expect(conf2.status).toBe(201);
      const grantId = (conf2.body as { grant: { grantId: string } }).grant.grantId;

      const offer2Res = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/auth/pq/offer',
      });
      expect(offer2Res.status).toBe(200);
      const offer2 = offer2Res.body as HybridPairingOffer;
      // Hub's ML-DSA-65 identity public key must be identical across handshakes!
      expect(offer2.hubMldsaPublicPem).toBe(offer.hubMldsaPublicPem);

      const client2 = respondToHybridOffer(offer2, 'mobile-pq-1', generateHybridIdentity(), 0);
      const [pq2, statusDuringPq] = await Promise.all([
        pinnedHttps(boot.staPort, boot.certPem, {
          method: 'POST',
          path: '/api/auth/pq/complete',
          body: { ...client2.response, grantId },
        }),
        pinnedHttps(boot.staPort, boot.certPem, {
          path: '/api/status',
          bearer: done.sessionToken,
        }),
      ]);
      expect(pq2.status).toBe(200);
      expect(statusDuringPq.status).toBe(200);
      const done2 = pq2.body as {
        hubEd25519SigB64: string;
        hubMldsaSigB64: string;
        role: string;
      };
      expect(done2.role).toBe('member');
      expect(client2.verifyHubConfirm(done2.hubEd25519SigB64, done2.hubMldsaSigB64)).toBe(true);
    } finally {
      await proc.stop();
    }
  });
});
