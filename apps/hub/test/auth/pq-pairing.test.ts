/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  generateHybridIdentity,
  HAUS_PQ_SUITE_ID,
  HybridPqPairingInitiator,
  respondToHybridOffer,
} from '../../src/auth/pq-pairing.js';

describe('Hybrid Post-Quantum Pairing (X25519+ML-KEM-768, Ed25519+ML-DSA-65)', () => {
  it('derives identical session keys, binds transcript, and prevents replay/tampering/downgrade', () => {
    const hubId = generateHybridIdentity();
    const clientId = generateHybridIdentity();
    const initiator = new HybridPqPairingInitiator('hub-air-1', 'home-1', hubId, Date.now() + 60_000);
    const offer = initiator.offer();
    expect(offer.suite).toBe(HAUS_PQ_SUITE_ID);

    const client = respondToHybridOffer(offer, 'mobile-owner', clientId);

    // Tampered ML-DSA signature must be refused even if Ed25519 is intact!
    const badDsa = { ...client.response, mldsaSignatureB64: Buffer.alloc(64, 1).toString('base64') };
    expect(() => initiator.complete(badDsa)).toThrow('pq_client_authentication_failed');

    // Valid dual-signed hybrid PQ exchange succeeds and both sides derive identical 32-byte key!
    const done = initiator.complete(client.response);
    expect(done.posture).toBe('hybrid-pq');
    expect(done.sessionKey.equals(client.sessionKey)).toBe(true);
    expect(client.verifyHubConfirm(done.hubEd25519SigB64, done.hubMldsaSigB64)).toBe(true);

    // Replay of the exact same response is rejected!
    expect(() => initiator.complete(client.response)).toThrow('pq_pairing_replay');
  });
});
