/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * SRP-6a as HomeKit Pair Setup uses it (RFC 5054): the 3072-bit group with g = 5, SHA-512,
 * username "Pair-Setup", and the RFC 2945 proofs M1 = H(H(N) xor H(g), H(I), s, A, B, K) and
 * M2 = H(A, M1, K). One implementation for every platform (§6.2): the hashes and the modular
 * arithmetic come from the platform's vetted library (haus/platform/crypto.h), whose
 * exponentiation takes the secret exponents a, b and x on its constant-time path where it has one.
 *
 * The client's S = (B − k·v)^(a + u·x) is computed as base^a · (base^u)^x, which is the same
 * number and keeps every exponent a value the platform interface takes.
 */

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <span>
#include <string_view>

#include "haus/crypto/secure.hpp"
#include "haus/platform/crypto.h"

namespace haus::srp {

inline constexpr std::size_t kBytes = 384;  // N, A, B, S and v
inline constexpr std::size_t kHash = 64;    // SHA-512
inline constexpr std::size_t kSalt = 16;
inline constexpr std::size_t kSecret = 32;  // a and b
inline constexpr std::size_t kPinMax = 52;  // "Pair-Setup:" and the code within 63 bytes, as before

using Number = std::array<std::uint8_t, kBytes>;
using Hash = std::array<std::uint8_t, kHash>;
using Salt = std::array<std::uint8_t, kSalt>;
using Secret = std::array<std::uint8_t, kSecret>;

/** The RFC 5054 3072-bit group's prime (RFC 3526 group 15). */
inline constexpr Number kN = {
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xc9, 0x0f, 0xda, 0xa2, 0x21, 0x68, 0xc2, 0x34, 0xc4, 0xc6, 0x62,
    0x8b, 0x80, 0xdc, 0x1c, 0xd1, 0x29, 0x02, 0x4e, 0x08, 0x8a, 0x67, 0xcc, 0x74, 0x02, 0x0b, 0xbe, 0xa6, 0x3b, 0x13,
    0x9b, 0x22, 0x51, 0x4a, 0x08, 0x79, 0x8e, 0x34, 0x04, 0xdd, 0xef, 0x95, 0x19, 0xb3, 0xcd, 0x3a, 0x43, 0x1b, 0x30,
    0x2b, 0x0a, 0x6d, 0xf2, 0x5f, 0x14, 0x37, 0x4f, 0xe1, 0x35, 0x6d, 0x6d, 0x51, 0xc2, 0x45, 0xe4, 0x85, 0xb5, 0x76,
    0x62, 0x5e, 0x7e, 0xc6, 0xf4, 0x4c, 0x42, 0xe9, 0xa6, 0x37, 0xed, 0x6b, 0x0b, 0xff, 0x5c, 0xb6, 0xf4, 0x06, 0xb7,
    0xed, 0xee, 0x38, 0x6b, 0xfb, 0x5a, 0x89, 0x9f, 0xa5, 0xae, 0x9f, 0x24, 0x11, 0x7c, 0x4b, 0x1f, 0xe6, 0x49, 0x28,
    0x66, 0x51, 0xec, 0xe4, 0x5b, 0x3d, 0xc2, 0x00, 0x7c, 0xb8, 0xa1, 0x63, 0xbf, 0x05, 0x98, 0xda, 0x48, 0x36, 0x1c,
    0x55, 0xd3, 0x9a, 0x69, 0x16, 0x3f, 0xa8, 0xfd, 0x24, 0xcf, 0x5f, 0x83, 0x65, 0x5d, 0x23, 0xdc, 0xa3, 0xad, 0x96,
    0x1c, 0x62, 0xf3, 0x56, 0x20, 0x85, 0x52, 0xbb, 0x9e, 0xd5, 0x29, 0x07, 0x70, 0x96, 0x96, 0x6d, 0x67, 0x0c, 0x35,
    0x4e, 0x4a, 0xbc, 0x98, 0x04, 0xf1, 0x74, 0x6c, 0x08, 0xca, 0x18, 0x21, 0x7c, 0x32, 0x90, 0x5e, 0x46, 0x2e, 0x36,
    0xce, 0x3b, 0xe3, 0x9e, 0x77, 0x2c, 0x18, 0x0e, 0x86, 0x03, 0x9b, 0x27, 0x83, 0xa2, 0xec, 0x07, 0xa2, 0x8f, 0xb5,
    0xc5, 0x5d, 0xf0, 0x6f, 0x4c, 0x52, 0xc9, 0xde, 0x2b, 0xcb, 0xf6, 0x95, 0x58, 0x17, 0x18, 0x39, 0x95, 0x49, 0x7c,
    0xea, 0x95, 0x6a, 0xe5, 0x15, 0xd2, 0x26, 0x18, 0x98, 0xfa, 0x05, 0x10, 0x15, 0x72, 0x8e, 0x5a, 0x8a, 0xaa, 0xc4,
    0x2d, 0xad, 0x33, 0x17, 0x0d, 0x04, 0x50, 0x7a, 0x33, 0xa8, 0x55, 0x21, 0xab, 0xdf, 0x1c, 0xba, 0x64, 0xec, 0xfb,
    0x85, 0x04, 0x58, 0xdb, 0xef, 0x0a, 0x8a, 0xea, 0x71, 0x57, 0x5d, 0x06, 0x0c, 0x7d, 0xb3, 0x97, 0x0f, 0x85, 0xa6,
    0xe1, 0xe4, 0xc7, 0xab, 0xf5, 0xae, 0x8c, 0xdb, 0x09, 0x33, 0xd7, 0x1e, 0x8c, 0x94, 0xe0, 0x4a, 0x25, 0x61, 0x9d,
    0xce, 0xe3, 0xd2, 0x26, 0x1a, 0xd2, 0xee, 0x6b, 0xf1, 0x2f, 0xfa, 0x06, 0xd9, 0x8a, 0x08, 0x64, 0xd8, 0x76, 0x02,
    0x73, 0x3e, 0xc8, 0x6a, 0x64, 0x52, 0x1f, 0x2b, 0x18, 0x17, 0x7b, 0x20, 0x0c, 0xbb, 0xe1, 0x17, 0x57, 0x7a, 0x61,
    0x5d, 0x6c, 0x77, 0x09, 0x88, 0xc0, 0xba, 0xd9, 0x46, 0xe2, 0x08, 0xe2, 0x4f, 0xa0, 0x74, 0xe5, 0xab, 0x31, 0x43,
    0xdb, 0x5b, 0xfc, 0xe0, 0xfd, 0x10, 0x8e, 0x4b, 0x82, 0xd1, 0x20, 0xa9, 0x3a, 0xd2, 0xca, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff};

inline constexpr std::uint8_t kG = 5U;
inline constexpr std::string_view kUser = "Pair-Setup";

/** A client's step after the accessory's salt and B: what M3 sends and M4 must prove. */
struct Client {
    Number pub{};         // A
    Hash key{};           // K
    Hash proof{};         // M1
    Hash serverProof{};   // the M2 to expect
};

/** An accessory's side (the tests' and fixtures' accessory). */
struct Server {
    Salt salt{};
    Number verifier{};    // v
    Secret priv{};        // b
    Number pub{};         // B
    Hash key{};           // K, set only by a verified proof
    Hash proof{};         // M2, likewise
};

namespace detail {

inline haus_platform_part_t part(std::span<const std::uint8_t> bytes) { return {bytes.data(), bytes.size()}; }

inline bool hash(std::initializer_list<haus_platform_part_t> parts, Hash &out) {
    return haus_platform_sha512(parts.begin(), parts.size(), out.data());
}

/** A hash as a number below N (right-aligned). */
inline Number number(const Hash &h) {
    Number n{};
    for (std::size_t i = 0; i < kHash; ++i) n[kBytes - kHash + i] = h[i];
    return n;
}

inline Number generator() {
    Number g{};
    g[kBytes - 1U] = kG;
    return g;
}

/** 0 < v < N (RFC 5054 §2.5.4 requires refusing A or B ≡ 0; values ≥ N are malformed too). */
inline bool inRange(const Number &v) {
    if (!crypto::nonzero(v)) return false;
    for (std::size_t i = 0; i < kBytes; ++i)
        if (v[i] != kN[i]) return v[i] < kN[i];
    return false;
}

inline bool exp(Number &out, const Number &base, std::span<const std::uint8_t> e) {
    return haus_platform_mod_exp(out.data(), base.data(), e.data(), e.size(), kN.data(), kBytes);
}

inline bool mul(Number &out, const Number &a, const Number &b) {
    return haus_platform_mod_mul(out.data(), a.data(), b.data(), kN.data(), kBytes);
}

/** k = H(N, PAD(g)). */
inline bool multiplier(Number &k) {
    const Number g = generator();
    Hash h{};
    const bool ok = hash({part(kN), part(g)}, h);
    k = number(h);
    return ok;
}

/** x = H(s, H(I ":" P)), the private key the verifier and S raise g and the base to. */
inline bool privateKey(std::string_view pin, const Salt &salt, Hash &x) {
    if (pin.size() > kPinMax) return false;
    const std::uint8_t colon = ':';
    Hash inner{};
    const bool ok =
        hash({part({reinterpret_cast<const std::uint8_t *>(kUser.data()), kUser.size()}), part({&colon, 1U}),
              part({reinterpret_cast<const std::uint8_t *>(pin.data()), pin.size()})},
             inner) &&
        hash({part(salt), part(inner)}, x);
    crypto::zeroize(inner);
    return ok;
}

/** u = H(PAD(A), PAD(B)); zero is refused (RFC 5054 §2.6). */
inline bool scrambler(const Number &a, const Number &b, Hash &u) {
    return hash({part(a), part(b)}, u) && crypto::nonzero(u);
}

/** M1 = H(H(N) xor H(g), H(I), s, A, B, K) and M2 = H(A, M1, K). */
inline bool proofs(const Salt &salt, const Number &a, const Number &b, const Hash &key, Hash &m1, Hash &m2) {
    Hash hn{}, hg{}, hi{};
    const std::uint8_t g = kG;
    if (!hash({part(kN)}, hn) || !hash({part({&g, 1U})}, hg) ||
        !hash({part({reinterpret_cast<const std::uint8_t *>(kUser.data()), kUser.size()})}, hi))
        return false;
    for (std::size_t i = 0; i < kHash; ++i) hn[i] = static_cast<std::uint8_t>(hn[i] ^ hg[i]);
    return hash({part(hn), part(hi), part(salt), part(a), part(b), part(key)}, m1) &&
           hash({part(a), part(m1), part(key)}, m2);
}

} // namespace detail

/**
 * The client's step from the PIN, the accessory's salt and B, and the 32-byte secret a. False
 * for a PIN over kPinMax bytes, B outside (0, N), u = 0 or a library failure; `out` is then
 * cleared.
 */
inline bool client(std::string_view pin, const Salt &salt, const Number &serverPub, const Secret &a, Client &out) {
    using namespace detail;
    out = Client{};
    Hash x{}, u{};
    Number k{}, v{}, kv{}, base{}, t1{}, t2{}, t3{}, s{};
    bool ok = inRange(serverPub) && multiplier(k) && exp(out.pub, generator(), a) &&
              scrambler(out.pub, serverPub, u) && privateKey(pin, salt, x) && exp(v, generator(), x) &&
              mul(kv, k, v) &&
              haus_platform_mod_sub(base.data(), serverPub.data(), kv.data(), kN.data(), kBytes) &&
              exp(t1, base, a) && exp(t2, base, u) && exp(t3, t2, x) && mul(s, t1, t3) &&
              hash({part(s)}, out.key) && proofs(salt, out.pub, serverPub, out.key, out.proof, out.serverProof);
    crypto::zeroize(x);
    for (Number *n : {&v, &kv, &base, &t1, &t2, &t3, &s}) crypto::zeroize(*n);
    if (!ok) crypto::zeroize(out);
    return ok;
}

/**
 * The accessory's start from the PIN, a 16-byte salt and the 32-byte secret b: verifier and B.
 * K and M2 stay clear until verify() accepts a proof.
 */
inline bool serverStart(std::string_view pin, const Salt &salt, const Secret &b, Server &out) {
    using namespace detail;
    out = Server{};
    out.salt = salt;
    out.priv = b;
    Hash x{};
    Number k{}, kv{}, gb{};
    const bool ok = privateKey(pin, salt, x) && exp(out.verifier, generator(), x) && multiplier(k) &&
                    exp(gb, generator(), b) && mul(kv, k, out.verifier) &&
                    haus_platform_mod_add(out.pub.data(), kv.data(), gb.data(), kN.data(), kBytes);
    crypto::zeroize(x);
    crypto::zeroize(kv);
    crypto::zeroize(gb);
    if (!ok) crypto::zeroize(out);
    return ok;
}

/**
 * Checks the client's A and M1. Only an accepted proof sets K and M2: a refused one leaves them
 * zero, so no caller can use a key the client never proved.
 */
inline bool serverVerify(Server &srv, const Number &clientPub, const Hash &clientProof) {
    using namespace detail;
    Hash u{}, key{}, m1{}, m2{};
    Number vu{}, avu{}, s{};
    bool ok = inRange(clientPub) && scrambler(clientPub, srv.pub, u) && exp(vu, srv.verifier, u) &&
              mul(avu, clientPub, vu) && exp(s, avu, srv.priv) && hash({part(s)}, key) &&
              proofs(srv.salt, clientPub, srv.pub, key, m1, m2) && crypto::equal(m1, clientProof);
    if (ok) {
        srv.key = key;
        srv.proof = m2;
    } else {
        crypto::zeroize(srv.key);
        crypto::zeroize(srv.proof);
    }
    crypto::zeroize(key);
    crypto::zeroize(m1);
    crypto::zeroize(m2);
    crypto::zeroize(vu);
    crypto::zeroize(avu);
    crypto::zeroize(s);
    return ok;
}

} // namespace haus::srp
