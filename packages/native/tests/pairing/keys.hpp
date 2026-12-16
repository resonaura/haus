/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The core's pairing primitives against the retired host backend (OpenSSL) and, for the curves,
 * the retired ESP code: identical outputs on random inputs, the same refusals of tampering, and
 * the deliberate differences counted in Stats::corrections.
 */

#pragma once

#include "ref.hpp"

#include <algorithm>
#include <cstring>

namespace pairingtest {

inline void hashOp(Random &rng, Stats &st) {
    const Bytes msg = rng.bytes(rng.below(500U));
    std::uint8_t a[64], b[64];
    check(haus_hap_sha512(msg.data(), msg.size(), a) && ref_hap_sha512(msg.data(), msg.size(), b) &&
              std::memcmp(a, b, 64U) == 0,
          "SHA-512 agrees");
    ++st.hashes;

    // HKDF within the old host's limits (output and info up to 128 bytes, a key of one byte or more).
    const Bytes salt = rng.bytes(rng.below(70U)), ikm = rng.bytes(1U + rng.below(70U)),
                info = rng.bytes(rng.below(129U));
    const std::size_t len = 1U + rng.below(128U);
    Bytes x(len), y(len);
    const std::uint8_t *s = salt.empty() && rng.below(2U) == 0U ? nullptr : salt.data();
    check(haus_hap_hkdf_sha512(s, salt.size(), ikm.data(), ikm.size(), info.data(), info.size(), x.data(), len) &&
              ref_hap_hkdf_sha512(s, salt.size(), ikm.data(), ikm.size(), info.data(), info.size(), y.data(), len) &&
              x == y,
          "HKDF agrees");
    ++st.kdfs;
    // Longer outputs: RFC 5869 allows 255 blocks, which the old ESP backend gave and the host refused.
    const std::size_t longer = 129U + rng.below(400U);
    Bytes l(longer), shortOut(64U);
    check(haus_hap_hkdf_sha512(s, salt.size(), ikm.data(), ikm.size(), info.data(), info.size(), l.data(), longer) &&
              !ref_hap_hkdf_sha512(s, salt.size(), ikm.data(), ikm.size(), info.data(), info.size(), l.data(),
                                   longer),
          "a long HKDF output is served now");
    check(haus_hap_hkdf_sha512(s, salt.size(), ikm.data(), ikm.size(), info.data(), info.size(), shortOut.data(), 64U) &&
              std::equal(shortOut.begin(), shortOut.end(), l.begin()),
          "a longer output extends the shorter one");
    ++st.corrections.longOutputs;
    // An empty key: OpenSSL's HKDF refuses it, so the interface does on every platform.
    if (rng.below(8U) == 0U) {
        check(!haus_hap_hkdf_sha512(s, salt.size(), ikm.data(), 0U, info.data(), info.size(), x.data(), len) &&
                  ref_hap_hkdf_sha512(s, salt.size(), ikm.data(), 0U, info.data(), info.size(), y.data(), len),
              "an empty HKDF key is refused now");
        ++st.corrections.emptyKeys;
    }
}

inline void aeadOp(Random &rng, Stats &st) {
    const Bytes key = rng.bytes(32U), nonce = rng.bytes(12U), aad = rng.bytes(rng.below(20U)),
                plain = rng.bytes(rng.below(1100U));
    Bytes a(plain.size()), b(plain.size());
    std::uint8_t ta[16], tb[16];
    check(haus_hap_aead_encrypt(key.data(), nonce.data(), aad.data(), aad.size(), plain.data(), plain.size(), a.data(),
                                ta) &&
              ref_hap_aead_encrypt(key.data(), nonce.data(), aad.data(), aad.size(), plain.data(), plain.size(),
                                   b.data(), tb) &&
              a == b && std::memcmp(ta, tb, 16U) == 0,
          "AEAD agrees");
    Bytes out(plain.size());
    check(haus_hap_aead_decrypt(key.data(), nonce.data(), aad.data(), aad.size(), a.data(), a.size(), ta, out.data()) &&
              out == plain,
          "AEAD opens the old backend's message");
    ++st.aeads;
    if (a.empty()) return;
    a[rng.below(a.size())] ^= 0x04U;
    Bytes o1(plain.size(), 0xa5U), o2(plain.size(), 0xa5U);
    check(!haus_hap_aead_decrypt(key.data(), nonce.data(), aad.data(), aad.size(), a.data(), a.size(), ta, o1.data()) &&
              !ref_hap_aead_decrypt(key.data(), nonce.data(), aad.data(), aad.size(), a.data(), a.size(), ta,
                                    o2.data()) &&
              zero(o1) && zero(o2),
          "a tampered frame is refused and zeroed by both");
    ++st.tampered;
}

inline void curveOp(Random &rng, Stats &st) {
    const Bytes a = rng.bytes(32U), b = rng.bytes(32U);
    std::uint8_t pa[32], pb[32], qa[32], s1[32], s2[32], s3[32];
    check(haus_platform_x25519_public(pa, a.data()) && haus_platform_x25519_public(pb, b.data()) &&
              ref_esp_x25519_public(qa, a.data()) && std::memcmp(pa, qa, 32U) == 0,
          "X25519 public keys agree with the old ESP code");
    check(haus_hap_x25519_shared(a.data(), pb, s1) && ref_hap_x25519_shared(a.data(), pb, s2) &&
              ref_esp_x25519(s3, a.data(), pb) && std::memcmp(s1, s2, 32U) == 0 && std::memcmp(s1, s3, 32U) == 0,
          "X25519 secrets agree with both old backends");
    ++st.dh;

    const Bytes seed = rng.bytes(32U), msg = rng.bytes(rng.below(200U));
    std::uint8_t key[32], oldKey[32], sig[64], hostSig[64], espSig[64];
    check(haus_platform_ed25519_public(key, seed.data()) && ref_esp_ed25519_public(oldKey, seed.data()) &&
              std::memcmp(key, oldKey, 32U) == 0,
          "Ed25519 public keys agree with the old ESP code");
    check(haus_hap_ed25519_sign(seed.data(), msg.data(), msg.size(), sig) &&
              ref_hap_ed25519_sign(seed.data(), msg.data(), msg.size(), hostSig) &&
              ref_esp_ed25519_sign(espSig, seed.data(), msg.data(), msg.size()) && std::memcmp(sig, hostSig, 64U) == 0 &&
              std::memcmp(sig, espSig, 64U) == 0,
          "Ed25519 signatures agree with both old backends");
    check(haus_hap_ed25519_verify(key, msg.data(), msg.size(), sig) &&
              ref_hap_ed25519_verify(key, msg.data(), msg.size(), sig) &&
              ref_esp_ed25519_verify(sig, key, msg.data(), msg.size()),
          "all three verify");
    ++st.sigs;
    Bytes m = msg;
    std::uint8_t forged[64];
    std::memcpy(forged, sig, 64U);
    if (!m.empty() && rng.below(2U) == 0U) m[rng.below(m.size())] ^= 0x01U;
    else forged[rng.below(64U)] ^= static_cast<std::uint8_t>(1U << rng.below(8U));
    check(!haus_hap_ed25519_verify(key, m.data(), m.size(), forged) &&
              !ref_hap_ed25519_verify(key, m.data(), m.size(), forged) &&
              !ref_esp_ed25519_verify(forged, key, m.data(), m.size()),
          "a forgery fails everywhere");
    ++st.forged;
}

/**
 * The identity as a public key (y = 1, or its non-canonical spelling p + 1) with R = identity and
 * S = 0 verifies for every message: [0]B = O = R + [h]O. Both old backends accepted it.
 */
inline void smallKeyOp(Random &rng, Stats &st) {
    const Bytes msg = rng.bytes(rng.below(64U));
    std::uint8_t sig[64] = {0x01};
    for (const char *key : {"0100000000000000000000000000000000000000000000000000000000000000",
                            "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"}) {
        const Bytes k = hex(key);
        check(!haus_hap_ed25519_verify(k.data(), msg.data(), msg.size(), sig), "a small-order key is refused");
        check(ref_esp_ed25519_verify(sig, k.data(), msg.data(), msg.size()), "the old ESP code accepted it");
        ++st.corrections.smallKeys;
    }
    const Bytes identity = hex("0100000000000000000000000000000000000000000000000000000000000000");
    check(ref_hap_ed25519_verify(identity.data(), msg.data(), msg.size(), sig), "the old host backend accepted it");
}

inline void keygenOp(Stats &st) {
    std::uint8_t sk[32], pk[32], again[32], seed[32], key[32], buf[48] = {};
    check(haus_hap_x25519_keygen(sk, pk) && haus_platform_x25519_public(again, sk) && std::memcmp(pk, again, 32U) == 0,
          "an X25519 pair belongs together");
    check(haus_hap_ed25519_keygen(seed, key) && haus_platform_ed25519_public(again, seed) &&
              std::memcmp(key, again, 32U) == 0,
          "an Ed25519 pair belongs together");
    check(!zero(Bytes(sk, sk + 32)) && !zero(Bytes(seed, seed + 32)) && std::memcmp(sk, seed, 32U) != 0,
          "fresh keys differ");
    check(haus_hap_random(buf, sizeof(buf)) && !zero(Bytes(buf, buf + 48)), "random bytes arrive");
    check(!haus_hap_random(buf, 0U) && !ref_hap_random(buf, 0U) && !haus_hap_random(nullptr, 4U),
          "no bytes is refused, as before");
    ++st.keygens;
}

} // namespace pairingtest
