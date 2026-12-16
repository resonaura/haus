/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The cryptography platform adapters: OpenSSL (platform/openssl, POSIX hosts) against mbedTLS
 * with libsodium's curves (platform/mbedtls and platform/sodium, ESP-IDF; linked here as
 * haus_esp_*). Both meet the published vectors (tests/crypto/vectors.hpp), agree on random
 * inputs and on the algebra SRP relies on (tests/crypto/random.hpp), and refuse what the
 * interface refuses.
 */

#include "haus/crypto/srp.hpp"
#include "haus/platform/crypto.h"

#include "crypto/random.hpp"
#include "crypto/suite.hpp"
#include "crypto/vectors.hpp"

namespace {

using namespace cryptotest;

void refusals(const Suite &s) {
    std::uint8_t buf[600] = {}, out[600] = {};
    const std::uint8_t key[32] = {1}, nonce[12] = {};
    for (std::size_t len : {1U, 15U, 17U, 31U}) check(!s.aes(true, key, buf, len, buf), s.name, "a partial block");
    check(!s.aes(true, nullptr, buf, 16U, buf), s.name, "AES without a key");
    check(!s.aes(false, key, nullptr, 16U, buf) && !s.aes(false, key, buf, 16U, nullptr), s.name, "AES buffers");
    check(s.aes(true, key, nullptr, 0U, nullptr), s.name, "no blocks is no work");

    const haus_platform_part_t missing{nullptr, 3U};
    check(!s.sha512(&missing, 1U, out) && !s.sha512(nullptr, 1U, out) && s.sha512(nullptr, 0U, out), s.name,
          "SHA-512 of missing parts");
    check(!s.hkdf(nullptr, 0U, key, 32U, nullptr, 0U, out, 0U), s.name, "HKDF of no output");
    check(!s.hkdf(nullptr, 0U, key, 32U, nullptr, 0U, out, 255U * 64U + 1U), s.name, "HKDF beyond 255 blocks");
    check(!s.hkdf(nullptr, 0U, key, 0U, nullptr, 0U, out, 32U), s.name, "HKDF of an empty key");
    check(!s.hkdf(nullptr, 0U, key, 32U, buf, 1025U, out, 32U), s.name, "HKDF info over 1024 bytes");
    check(!s.hkdf(nullptr, 4U, key, 32U, nullptr, 0U, out, 32U), s.name, "HKDF of a missing salt");
    std::vector<std::uint8_t> most(255U * 64U);
    check(s.hkdf(nullptr, 0U, key, 32U, nullptr, 0U, most.data(), most.size()), s.name, "HKDF of 255 blocks");

    std::uint8_t tag[16] = {};
    check(!s.seal(key, nonce, nullptr, 0U, nullptr, 8U, out, tag) && !s.seal(key, nonce, nullptr, 4U, buf, 0U, out, tag),
          s.name, "AEAD of missing buffers");
    check(s.seal(key, nonce, nullptr, 0U, nullptr, 0U, nullptr, tag), s.name, "AEAD of nothing still tags");
    check(s.open(key, nonce, nullptr, 0U, nullptr, 0U, tag, nullptr), s.name, "and opens");

    // Small-order u-coordinates: 0, 1, the two of order 8, p − 1, p and p + 1 (RFC 7748 §6.1).
    for (const char *u : {"0000000000000000000000000000000000000000000000000000000000000000",
                          "0100000000000000000000000000000000000000000000000000000000000000",
                          "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
                          "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
                          "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
                          "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
                          "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"}) {
        std::uint8_t shared[32];
        std::memset(shared, 0xa5, sizeof(shared));
        check(!s.x25519(shared, key, hex(u).data()) && zero(Bytes(shared, shared + 32)), s.name,
              "a small-order point gives no secret");
    }
    check(!s.x25519(nullptr, key, key) && !s.x25519Public(out, nullptr), s.name, "X25519 of missing keys");
    check(!s.edPublic(nullptr, key) && !s.sign(out, key, nullptr, 3U) && !s.verify(out, nullptr, buf, 0U), s.name,
          "Ed25519 of missing arguments");

    const Bytes even = hex("fff0"), leading = hex("00f1"), m = hex("fff1"), e = hex("03");
    check(!s.exp(out, buf, e.data(), 1U, even.data(), 2U) && !s.mul(out, buf, buf, even.data(), 2U), s.name,
          "an even modulus");
    check(!s.add(out, buf, buf, leading.data(), 2U) && !s.sub(out, buf, buf, leading.data(), 2U), s.name,
          "a modulus with a leading zero byte");
    check(!s.exp(out, buf, e.data(), 0U, m.data(), 2U) && !s.exp(out, buf, buf, 513U, m.data(), 2U), s.name,
          "an empty or oversized exponent");
    check(!s.mul(out, buf, buf, m.data(), 0U) && !s.mul(out, buf, buf, buf, 513U) && !s.mul(nullptr, buf, buf,
                                                                                            m.data(), 2U),
          s.name, "a modulus of no or too many bytes, or no output");
}

} // namespace

int main() {
    for (const Suite &s : kSuites) {
        vectors(s);
        refusals(s);
    }
    const Bytes n(haus::srp::kN.begin(), haus::srp::kN.end());
    Random rng{0x9E3779B97F4A7C15ULL};
    Counts c;
    for (int i = 0; i < 3000; ++i) aesRandom(rng, c);
    for (int i = 0; i < 1500; ++i) {
        hashRandom(rng, c);
        aeadRandom(rng, c);
    }
    for (int i = 0; i < 500; ++i) curveRandom(rng, c);
    for (int i = 0; i < 60; ++i) modRandom(rng, c, n);
    for (int i = 0; i < 12; ++i) splitRandom(rng, c, n);
    std::printf("crypto adapters passed: OpenSSL and mbedTLS/libsodium meet the FIPS-197, SP 800-38A, FIPS 180-2, "
                "RFC 8439, RFC 7748 and RFC 8032 vectors; agree on %u AES, %u SHA-512, %u HKDF, %u AEAD (%u "
                "tampered, refused and zeroed), %u X25519 and %u Ed25519 cases (%u forgeries refused) and %u "
                "3072-bit modular cases; %u SRP exponent splits hold; small-order points and bad arguments "
                "are refused\n",
                c.aes, c.hashes, c.kdfs, c.aeads, c.tampered, c.dh, c.sigs, c.forged, c.mods, c.splits);
    return 0;
}
