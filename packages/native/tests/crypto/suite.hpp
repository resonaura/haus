/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The two adapter suites side by side, and the helpers the crypto test shares. */

#pragma once

#include "haus/platform/crypto.h"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#define HAUS_ESP(name) extern "C" decltype(haus_platform_##name) haus_esp_##name;
HAUS_ESP(aes128_ecb)
HAUS_ESP(sha512)
HAUS_ESP(hkdf_sha512)
HAUS_ESP(aead_seal)
HAUS_ESP(aead_open)
HAUS_ESP(x25519)
HAUS_ESP(x25519_public)
HAUS_ESP(ed25519_public)
HAUS_ESP(ed25519_sign)
HAUS_ESP(ed25519_verify)
HAUS_ESP(mod_exp)
HAUS_ESP(mod_mul)
HAUS_ESP(mod_add)
HAUS_ESP(mod_sub)
#undef HAUS_ESP

namespace cryptotest {

/** One implementation of the interface: OpenSSL's, or mbedTLS's with libsodium's curves. */
struct Suite {
    const char *name;
    decltype(&haus_platform_aes128_ecb) aes;
    decltype(&haus_platform_sha512) sha512;
    decltype(&haus_platform_hkdf_sha512) hkdf;
    decltype(&haus_platform_aead_seal) seal;
    decltype(&haus_platform_aead_open) open;
    decltype(&haus_platform_x25519) x25519;
    decltype(&haus_platform_x25519_public) x25519Public;
    decltype(&haus_platform_ed25519_public) edPublic;
    decltype(&haus_platform_ed25519_sign) sign;
    decltype(&haus_platform_ed25519_verify) verify;
    decltype(&haus_platform_mod_exp) exp;
    decltype(&haus_platform_mod_mul) mul;
    decltype(&haus_platform_mod_add) add;
    decltype(&haus_platform_mod_sub) sub;
};

inline constexpr std::array<Suite, 2> kSuites{{
    {"openssl", haus_platform_aes128_ecb, haus_platform_sha512, haus_platform_hkdf_sha512, haus_platform_aead_seal,
     haus_platform_aead_open, haus_platform_x25519, haus_platform_x25519_public, haus_platform_ed25519_public,
     haus_platform_ed25519_sign, haus_platform_ed25519_verify, haus_platform_mod_exp, haus_platform_mod_mul,
     haus_platform_mod_add, haus_platform_mod_sub},
    {"mbedtls+sodium", haus_esp_aes128_ecb, haus_esp_sha512, haus_esp_hkdf_sha512, haus_esp_aead_seal,
     haus_esp_aead_open, haus_esp_x25519, haus_esp_x25519_public, haus_esp_ed25519_public, haus_esp_ed25519_sign,
     haus_esp_ed25519_verify, haus_esp_mod_exp, haus_esp_mod_mul, haus_esp_mod_add, haus_esp_mod_sub},
}};

using Bytes = std::vector<std::uint8_t>;

inline void check(bool ok, const char *suite, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "crypto adapters FAILED: %s: %s\n", suite, what);
    std::exit(1);
}

inline Bytes hex(const std::string &s) {
    Bytes out;
    for (std::size_t i = 0; i + 1U < s.size(); i += 2U)
        out.push_back(static_cast<std::uint8_t>(std::stoul(s.substr(i, 2), nullptr, 16)));
    return out;
}

inline Bytes text(const std::string &s) { return Bytes(s.begin(), s.end()); }

inline bool zero(const Bytes &b) {
    for (const std::uint8_t x : b)
        if (x != 0U) return false;
    return true;
}

struct Random {
    std::uint64_t state;
    std::uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    std::uint8_t byte() { return static_cast<std::uint8_t>(next() >> 56U); }
    std::size_t below(std::size_t n) { return static_cast<std::size_t>(next() % n); }
    Bytes bytes(std::size_t n) {
        Bytes b(n);
        for (std::uint8_t &x : b) x = byte();
        return b;
    }
};

} // namespace cryptotest
