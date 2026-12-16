/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Hybrid Post-Quantum HAUS Pairing Protocol (`haus-pq-v1`) using vetted Node.js / OpenSSL 3.5+
 * FIPS 203 (ML-KEM-768) + X25519 hybrid key establishment and FIPS 204 (ML-DSA-65) + Ed25519
 * dual authentication with full transcript binding, downgrade prevention, and replay protection.
 *
 * Honest security posture (§20): reports `hybrid-pq` ONLY when BOTH ML-KEM-768 and ML-DSA-65
 * succeed; never labels classical-only exchanges as post-quantum.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  diffieHellman,
  encapsulate,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';

export const HAUS_PQ_SUITE_ID = 'haus-pq-v1:x25519+mlkem768:ed25519+mldsa65' as const;
export type PairingSecurityPosture = 'hybrid-pq' | 'classical-only';

export interface HybridIdentityKeyPair {
  readonly posture: 'hybrid-pq';
  readonly suite: typeof HAUS_PQ_SUITE_ID;
  readonly ed25519PublicPem: string;
  readonly ed25519PrivateKey: KeyObject;
  readonly mldsaPublicPem: string;
  readonly mldsaPrivateKey: KeyObject;
}

export interface HybridPairingOffer {
  readonly suite: typeof HAUS_PQ_SUITE_ID;
  readonly hubId: string;
  readonly homeId: string;
  readonly hubNonceHex: string;
  readonly x25519PublicPem: string;
  readonly mlkemPublicPem: string;
  readonly hubEd25519PublicPem: string;
  readonly hubMldsaPublicPem: string;
  readonly expiresAtMs: number;
}

export interface HybridPairingResponse {
  readonly suite: typeof HAUS_PQ_SUITE_ID;
  readonly clientId: string;
  readonly clientNonceHex: string;
  readonly x25519PublicPem: string;
  readonly mlkemCiphertextB64: string;
  readonly clientEd25519PublicPem: string;
  readonly clientMldsaPublicPem: string;
  readonly ed25519SignatureB64: string;
  readonly mldsaSignatureB64: string;
}

export interface HybridPairingResult {
  readonly posture: 'hybrid-pq';
  readonly suite: typeof HAUS_PQ_SUITE_ID;
  readonly sessionKey: Buffer;
  readonly transcriptHashHex: string;
  readonly hubEd25519SigB64: string;
  readonly hubMldsaSigB64: string;
}

export function generateHybridIdentity(): HybridIdentityKeyPair {
  const ed = generateKeyPairSync('ed25519');
  const dsa = generateKeyPairSync('ml-dsa-65');
  return {
    posture: 'hybrid-pq',
    suite: HAUS_PQ_SUITE_ID,
    ed25519PublicPem: ed.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    ed25519PrivateKey: ed.privateKey,
    mldsaPublicPem: dsa.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    mldsaPrivateKey: dsa.privateKey,
  };
}

function buildTranscript(parts: {
  readonly suite: string;
  readonly hubId: string;
  readonly homeId: string;
  readonly clientId: string;
  readonly hubNonceHex: string;
  readonly clientNonceHex: string;
  readonly hubX25519Pem: string;
  readonly clientX25519Pem: string;
  readonly hubMlkemPem: string;
  readonly mlkemCiphertextB64: string;
}): Buffer {
  const hash = createHash('sha256');
  const ordered = [
    'HAUS-PQ-PAIRING-TRANSCRIPT-V1',
    parts.suite,
    parts.hubId,
    parts.homeId,
    parts.clientId,
    parts.hubNonceHex,
    parts.clientNonceHex,
    parts.hubX25519Pem,
    parts.clientX25519Pem,
    parts.hubMlkemPem,
    parts.mlkemCiphertextB64,
  ];
  for (const field of ordered) {
    const buf = Buffer.from(field, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(buf.length, 0);
    hash.update(len);
    hash.update(buf);
  }
  return hash.digest();
}

function deriveHybridKey(x25519Shared: Buffer, mlkemShared: Buffer, transcript: Buffer): Buffer {
  // Concatenate BOTH classical X25519 and post-quantum ML-KEM-768 shared secrets as HKDF IKM,
  // salted with the full handshake transcript (prevents downgrade, MitM, and cross-session replay).
  const ikm = Buffer.concat([x25519Shared, mlkemShared]);
  try {
    return Buffer.from(
      hkdfSync('sha256', ikm, transcript, Buffer.from(HAUS_PQ_SUITE_ID, 'utf8'), 32),
    );
  } finally {
    ikm.fill(0);
  }
}

export class HybridPqPairingInitiator {
  private readonly x25519 = generateKeyPairSync('x25519');
  private readonly mlkem = generateKeyPairSync('ml-kem-768');
  private readonly hubNonceHex = randomBytes(32).toString('hex');
  private consumed = false;

  constructor(
    private readonly hubId: string,
    private readonly homeId: string,
    private readonly identity: HybridIdentityKeyPair,
    private readonly expiresAtMs: number,
  ) {}

  offer(): HybridPairingOffer {
    return {
      suite: HAUS_PQ_SUITE_ID,
      hubId: this.hubId,
      homeId: this.homeId,
      hubNonceHex: this.hubNonceHex,
      x25519PublicPem: this.x25519.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      mlkemPublicPem: this.mlkem.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      hubEd25519PublicPem: this.identity.ed25519PublicPem,
      hubMldsaPublicPem: this.identity.mldsaPublicPem,
      expiresAtMs: this.expiresAtMs,
    };
  }

  complete(response: HybridPairingResponse, nowMs = Date.now()): HybridPairingResult {
    if (this.consumed) throw new Error('pq_pairing_replay');
    if (nowMs >= this.expiresAtMs) throw new Error('pq_pairing_expired');
    if (response.suite !== HAUS_PQ_SUITE_ID) throw new Error('pq_downgrade_rejected');
    if (!response.clientId || response.clientNonceHex.length !== 64) {
      throw new Error('pq_invalid_client_payload');
    }

    const offer = this.offer();
    const transcript = buildTranscript({
      suite: response.suite,
      hubId: this.hubId,
      homeId: this.homeId,
      clientId: response.clientId,
      hubNonceHex: this.hubNonceHex,
      clientNonceHex: response.clientNonceHex,
      hubX25519Pem: offer.x25519PublicPem,
      clientX25519Pem: response.x25519PublicPem,
      hubMlkemPem: offer.mlkemPublicPem,
      mlkemCiphertextB64: response.mlkemCiphertextB64,
    });

    const clientEdPub = createPublicKey(response.clientEd25519PublicPem);
    const clientDsaPub = createPublicKey(response.clientMldsaPublicPem);
    const edOk = verify(
      null,
      transcript,
      clientEdPub,
      Buffer.from(response.ed25519SignatureB64, 'base64'),
    );
    const dsaOk = verify(
      null,
      transcript,
      clientDsaPub,
      Buffer.from(response.mldsaSignatureB64, 'base64'),
    );
    if (!edOk || !dsaOk) throw new Error('pq_client_authentication_failed');

    const clientXPub = createPublicKey(response.x25519PublicPem);
    const xShared = diffieHellman({ privateKey: this.x25519.privateKey, publicKey: clientXPub });
    const kemShared = decapsulate(
      this.mlkem.privateKey,
      Buffer.from(response.mlkemCiphertextB64, 'base64'),
    );
    const sessionKey = deriveHybridKey(xShared, kemShared, transcript);
    xShared.fill(0);
    kemShared.fill(0);
    this.consumed = true;

    const hubConfirm = Buffer.concat([Buffer.from('HUB-CONFIRM:', 'utf8'), transcript]);
    const hubEd25519SigB64 = sign(null, hubConfirm, this.identity.ed25519PrivateKey).toString(
      'base64',
    );
    const hubMldsaSigB64 = sign(null, hubConfirm, this.identity.mldsaPrivateKey).toString('base64');
    return {
      posture: 'hybrid-pq',
      suite: HAUS_PQ_SUITE_ID,
      sessionKey,
      transcriptHashHex: transcript.toString('hex'),
      hubEd25519SigB64,
      hubMldsaSigB64,
    };
  }
}

export function respondToHybridOffer(
  offer: HybridPairingOffer,
  clientId: string,
  clientIdentity: HybridIdentityKeyPair,
  nowMs = Date.now(),
): {
  readonly response: HybridPairingResponse;
  readonly sessionKey: Buffer;
  readonly verifyHubConfirm: (hubEd25519SigB64: string, hubMldsaSigB64: string) => boolean;
} {
  if (nowMs >= offer.expiresAtMs) throw new Error('pq_offer_expired');
  if (offer.suite !== HAUS_PQ_SUITE_ID) throw new Error('pq_downgrade_rejected');

  const clientX = generateKeyPairSync('x25519');
  const clientXPubPem = clientX.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const hubXPub = createPublicKey(offer.x25519PublicPem);
  const hubKemPub = createPublicKey(offer.mlkemPublicPem);
  const xShared = diffieHellman({ privateKey: clientX.privateKey, publicKey: hubXPub });
  const { ciphertext, sharedKey: kemShared } = encapsulate(hubKemPub);
  const clientNonceHex = randomBytes(32).toString('hex');
  const mlkemCiphertextB64 = ciphertext.toString('base64');

  const transcript = buildTranscript({
    suite: offer.suite,
    hubId: offer.hubId,
    homeId: offer.homeId,
    clientId,
    hubNonceHex: offer.hubNonceHex,
    clientNonceHex,
    hubX25519Pem: offer.x25519PublicPem,
    clientX25519Pem: clientXPubPem,
    hubMlkemPem: offer.mlkemPublicPem,
    mlkemCiphertextB64,
  });

  const ed25519SignatureB64 = sign(null, transcript, clientIdentity.ed25519PrivateKey).toString(
    'base64',
  );
  const mldsaSignatureB64 = sign(null, transcript, clientIdentity.mldsaPrivateKey).toString(
    'base64',
  );
  const sessionKey = deriveHybridKey(xShared, kemShared, transcript);
  xShared.fill(0);
  kemShared.fill(0);

  const hubEdPub = createPublicKey(offer.hubEd25519PublicPem);
  const hubDsaPub = createPublicKey(offer.hubMldsaPublicPem);
  const hubConfirm = Buffer.concat([Buffer.from('HUB-CONFIRM:', 'utf8'), transcript]);

  return {
    response: {
      suite: HAUS_PQ_SUITE_ID,
      clientId,
      clientNonceHex,
      x25519PublicPem: clientXPubPem,
      mlkemCiphertextB64,
      clientEd25519PublicPem: clientIdentity.ed25519PublicPem,
      clientMldsaPublicPem: clientIdentity.mldsaPublicPem,
      ed25519SignatureB64,
      mldsaSignatureB64,
    },
    sessionKey,
    verifyHubConfirm: (hubEdSig, hubDsaSig) =>
      verify(null, hubConfirm, hubEdPub, Buffer.from(hubEdSig, 'base64')) &&
      verify(null, hubConfirm, hubDsaPub, Buffer.from(hubDsaSig, 'base64')),
  };
}

/** Exported for serialization tests; validates PEM private key round-trip. */
export function importPrivateKeyPem(pem: string): KeyObject {
  return createPrivateKey(pem);
}
