/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The suites against each other on random inputs, the algebra SRP relies on, and the refusals the
 * interface promises. OpenSSL and mbedTLS/libsodium are independent implementations, so agreement
 * on thousands of random inputs is evidence for both.
 */

#pragma once

#include "suite.hpp"

#include <cstring>

namespace cryptotest {

struct Counts {
    unsigned aes = 0, hashes = 0, kdfs = 0, aeads = 0, tampered = 0, dh = 0, sigs = 0, forged = 0, mods = 0,
             splits = 0;
};

/** E = a + u·x as a big-endian integer of a.size() + u.size() + x.size() bytes (test-side bignum). */
inline Bytes mulAdd(const Bytes &a, const Bytes &u, const Bytes &x) {
    const std::size_t n = u.size() + x.size() + 1U;
    std::vector<std::uint32_t> acc(n, 0U); // little-endian base-256 digits with room for carries
    for (std::size_t i = 0; i < u.size(); ++i)
        for (std::size_t j = 0; j < x.size(); ++j)
            acc[i + j] += static_cast<std::uint32_t>(u[u.size() - 1U - i]) * x[x.size() - 1U - j];
    for (std::size_t i = 0; i < a.size(); ++i) acc[i] += a[a.size() - 1U - i];
    for (std::size_t i = 0; i + 1U < n; ++i) {
        acc[i + 1U] += acc[i] >> 8U;
        acc[i] &= 0xffU;
    }
    Bytes out(n);
    for (std::size_t i = 0; i < n; ++i) out[n - 1U - i] = static_cast<std::uint8_t>(acc[i]);
    return out;
}

inline void aesRandom(Random &rng, Counts &c) {
    const Bytes key = rng.bytes(16U), plain = rng.bytes(16U * rng.below(65U));
    Bytes a(plain.size()), b(plain.size());
    check(kSuites[0].aes(true, key.data(), plain.data(), plain.size(), a.data()), "openssl", "AES encrypts");
    check(kSuites[1].aes(true, key.data(), plain.data(), plain.size(), b.data()), "mbedtls", "AES encrypts");
    check(a == b, "both", "AES agrees");
    for (const Suite &s : kSuites) { // decrypt in place
        Bytes back = a;
        check(s.aes(false, key.data(), back.data(), back.size(), back.data()) && back == plain, s.name, "AES back");
    }
    ++c.aes;
}

inline void hashRandom(Random &rng, Counts &c) {
    const Bytes msg = rng.bytes(rng.below(400U)), salt = rng.bytes(rng.below(80U)), ikm = rng.bytes(1U + rng.below(80U)),
                info = rng.bytes(rng.below(120U));
    const std::size_t cut = msg.empty() ? 0U : rng.below(msg.size());
    const haus_platform_part_t parts[2] = {{msg.data(), cut}, {msg.data() + cut, msg.size() - cut}};
    std::uint8_t h[2][64];
    const std::size_t len = 1U + rng.below(300U);
    Bytes k[2] = {Bytes(len), Bytes(len)};
    for (std::size_t i = 0; i < 2U; ++i) {
        check(kSuites[i].sha512(parts, 2U, h[i]), kSuites[i].name, "SHA-512");
        check(kSuites[i].hkdf(salt.data(), salt.size(), ikm.data(), ikm.size(), info.data(), info.size(), k[i].data(),
                              len),
              kSuites[i].name, "HKDF");
    }
    check(std::memcmp(h[0], h[1], 64U) == 0, "both", "SHA-512 agrees");
    check(k[0] == k[1], "both", "HKDF agrees");
    ++c.hashes;
    ++c.kdfs;
}

inline void aeadRandom(Random &rng, Counts &c) {
    const Bytes key = rng.bytes(32U), nonce = rng.bytes(12U), aad = rng.bytes(rng.below(40U)),
                plain = rng.bytes(rng.below(300U));
    Bytes ct[2] = {plain, plain}; // sealed in place
    std::uint8_t tag[2][16];
    for (std::size_t i = 0; i < 2U; ++i)
        check(kSuites[i].seal(key.data(), nonce.data(), aad.data(), aad.size(), ct[i].data(), ct[i].size(),
                              ct[i].data(), tag[i]),
              kSuites[i].name, "AEAD seals");
    check(ct[0] == ct[1] && std::memcmp(tag[0], tag[1], 16U) == 0, "both", "AEAD agrees");
    for (const Suite &s : kSuites) {
        Bytes out(plain.size());
        check(s.open(key.data(), nonce.data(), aad.data(), aad.size(), ct[0].data(), ct[0].size(), tag[0],
                     out.data()) &&
                  out == plain,
              s.name, "AEAD opens");
        // One flipped bit anywhere (ciphertext, tag or AAD) is refused, and nothing is released.
        Bytes bad = ct[0], badAad = aad;
        std::uint8_t badTag[16];
        std::memcpy(badTag, tag[0], 16U);
        const std::size_t where = rng.below(3U);
        if (where == 0U && !bad.empty()) bad[rng.below(bad.size())] ^= static_cast<std::uint8_t>(1U << rng.below(8U));
        else if (where == 1U && !badAad.empty()) badAad[rng.below(badAad.size())] ^= 0x01U;
        else badTag[rng.below(16U)] ^= 0x80U;
        std::fill(out.begin(), out.end(), 0xa5U);
        check(!s.open(key.data(), nonce.data(), badAad.data(), badAad.size(), bad.data(), bad.size(), badTag,
                      out.data()) &&
                  zero(out),
              s.name, "a tampered AEAD message is refused and zeroed");
    }
    ++c.aeads;
    ++c.tampered;
}

inline void curveRandom(Random &rng, Counts &c) {
    const Bytes a = rng.bytes(32U), b = rng.bytes(32U), u = rng.bytes(32U);
    std::uint8_t pa[2][32], pb[2][32], s1[2][32], s2[2][32], su[2][32];
    bool oku[2];
    for (std::size_t i = 0; i < 2U; ++i) {
        const Suite &s = kSuites[i];
        check(s.x25519Public(pa[i], a.data()) && s.x25519Public(pb[i], b.data()), s.name, "X25519 public keys");
        check(s.x25519(s1[i], a.data(), pb[i]) && s.x25519(s2[i], b.data(), pa[i]), s.name, "X25519 agreement");
        check(std::memcmp(s1[i], s2[i], 32U) == 0, s.name, "both sides derive the same secret");
        oku[i] = s.x25519(su[i], a.data(), u.data()); // any u: on the curve or its twist
    }
    check(std::memcmp(pa[0], pa[1], 32U) == 0 && std::memcmp(s1[0], s1[1], 32U) == 0, "both", "X25519 agrees");
    check(oku[0] == oku[1] && (!oku[0] || std::memcmp(su[0], su[1], 32U) == 0), "both", "X25519 of any u agrees");
    ++c.dh;

    const Bytes seed = rng.bytes(32U), msg = rng.bytes(rng.below(300U));
    std::uint8_t key[2][32], sig[2][64];
    for (std::size_t i = 0; i < 2U; ++i) {
        check(kSuites[i].edPublic(key[i], seed.data()), kSuites[i].name, "Ed25519 public key");
        check(kSuites[i].sign(sig[i], seed.data(), msg.data(), msg.size()), kSuites[i].name, "Ed25519 signs");
    }
    check(std::memcmp(key[0], key[1], 32U) == 0 && std::memcmp(sig[0], sig[1], 64U) == 0, "both", "Ed25519 agrees");
    for (const Suite &s : kSuites) {
        check(s.verify(sig[0], key[0], msg.data(), msg.size()), s.name, "a signature verifies");
        Bytes m = msg;
        std::uint8_t forged[64];
        std::memcpy(forged, sig[0], 64U);
        if (!m.empty() && rng.below(2U) == 0U) m[rng.below(m.size())] ^= 0x10U;
        else forged[rng.below(64U)] ^= static_cast<std::uint8_t>(1U << rng.below(8U));
        check(!s.verify(forged, key[0], m.data(), m.size()), s.name, "a forged signature fails");
    }
    ++c.sigs;
    ++c.forged;
}

inline void modRandom(Random &rng, Counts &c, const Bytes &n) {
    const Bytes a = rng.bytes(n.size()), b = rng.bytes(n.size()), e = rng.bytes(1U + rng.below(64U));
    Bytes r[2][4] = {{Bytes(n.size()), Bytes(n.size()), Bytes(n.size()), Bytes(n.size())},
                     {Bytes(n.size()), Bytes(n.size()), Bytes(n.size()), Bytes(n.size())}};
    for (std::size_t i = 0; i < 2U; ++i) {
        const Suite &s = kSuites[i];
        check(s.exp(r[i][0].data(), a.data(), e.data(), e.size(), n.data(), n.size()) &&
                  s.mul(r[i][1].data(), a.data(), b.data(), n.data(), n.size()) &&
                  s.add(r[i][2].data(), a.data(), b.data(), n.data(), n.size()) &&
                  s.sub(r[i][3].data(), a.data(), b.data(), n.data(), n.size()),
              s.name, "modular arithmetic");
    }
    for (std::size_t k = 0; k < 4U; ++k) check(r[0][k] == r[1][k], "both", "modular arithmetic agrees");
    ++c.mods;
}

/** base^(a + u·x) = base^a · (base^u)^x, the identity src/pairing's SRP client relies on. */
inline void splitRandom(Random &rng, Counts &c, const Bytes &n) {
    const Bytes base = rng.bytes(n.size()), a = rng.bytes(32U), u = rng.bytes(64U), x = rng.bytes(64U);
    const Bytes e = mulAdd(a, u, x);
    for (const Suite &s : kSuites) {
        Bytes whole(n.size()), t1(n.size()), t2(n.size()), t3(n.size()), split(n.size());
        check(s.exp(whole.data(), base.data(), e.data(), e.size(), n.data(), n.size()) &&
                  s.exp(t1.data(), base.data(), a.data(), a.size(), n.data(), n.size()) &&
                  s.exp(t2.data(), base.data(), u.data(), u.size(), n.data(), n.size()) &&
                  s.exp(t3.data(), t2.data(), x.data(), x.size(), n.data(), n.size()) &&
                  s.mul(split.data(), t1.data(), t3.data(), n.data(), n.size()) && whole == split,
              s.name, "base^(a + u·x) equals base^a · (base^u)^x");
    }
    ++c.splits;
}

} // namespace cryptotest
