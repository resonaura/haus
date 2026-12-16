/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * X25519 and Ed25519 of the cryptography platform interface over libsodium (ISC), for ESP-IDF
 * through Espressif's libsodium component. It replaces the first-party curve code that the §7.2
 * audit found branching on secrets (findings C1 to C6).
 */

#include "haus/platform/crypto.h"

#include <sodium.h>

/*
 * No sodium_init(): it seeds randombytes and picks CPU-specific implementations for every
 * primitive, so calling it links all of them (about 100 KB on ESP32). These functions use
 * neither: X25519's portable ref10 is the library's static default, and Ed25519 here is
 * deterministic signing and verification. Keys come from haus/platform/entropy.h.
 */

namespace {

/** The 64-byte signing key of a seed (seed then public key), cleared by the caller. */
bool expand(unsigned char sk[crypto_sign_ed25519_SECRETKEYBYTES], unsigned char pk[32], const uint8_t seed[32]) {
    return crypto_sign_ed25519_seed_keypair(pk, sk, seed) == 0;
}

} // namespace

extern "C" bool haus_platform_x25519(uint8_t out[32], const uint8_t scalar[32], const uint8_t point[32]) {
    if (out == nullptr || scalar == nullptr || point == nullptr) return false;
    // libsodium refuses small-order points and an all-zero result (-1).
    if (crypto_scalarmult_curve25519(out, scalar, point) == 0) return true;
    sodium_memzero(out, 32U);
    return false;
}

extern "C" bool haus_platform_x25519_public(uint8_t out[32], const uint8_t scalar[32]) {
    return out != nullptr && scalar != nullptr && crypto_scalarmult_curve25519_base(out, scalar) == 0;
}

extern "C" bool haus_platform_ed25519_public(uint8_t out[32], const uint8_t seed[32]) {
    if (out == nullptr || seed == nullptr) return false;
    unsigned char sk[crypto_sign_ed25519_SECRETKEYBYTES];
    const bool ok = expand(sk, out, seed);
    sodium_memzero(sk, sizeof(sk));
    return ok;
}

extern "C" bool haus_platform_ed25519_sign(uint8_t sig[64], const uint8_t seed[32], const uint8_t *msg, size_t len) {
    if (sig == nullptr || seed == nullptr || (msg == nullptr && len > 0U)) return false;
    static const unsigned char kEmpty[1] = {0U};
    unsigned char sk[crypto_sign_ed25519_SECRETKEYBYTES];
    unsigned char pk[crypto_sign_ed25519_PUBLICKEYBYTES];
    const bool ok = expand(sk, pk, seed) &&
                    crypto_sign_ed25519_detached(sig, nullptr, len > 0U ? msg : kEmpty, len, sk) == 0;
    sodium_memzero(sk, sizeof(sk));
    return ok;
}

extern "C" bool haus_platform_ed25519_verify(const uint8_t sig[64], const uint8_t key[32], const uint8_t *msg,
                                             size_t len) {
    if (sig == nullptr || key == nullptr || (msg == nullptr && len > 0U)) return false;
    static const unsigned char kEmpty[1] = {0U};
    return crypto_sign_ed25519_verify_detached(sig, len > 0U ? msg : kEmpty, len, key) == 0;
}
