/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The retired oracles of the pairing test: the host backend (tests/reference/net/pairing.c,
 * OpenSSL, renamed ref_hap_*) and the ESP curve code (tests/reference/net/curve.c over ed25519.h,
 * ref_esp_*), with the test's helpers and tallies.
 */

#pragma once

#include "haus/crypto/pairing.h"
#include "haus/platform/crypto.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#define HAUS_REF(name) extern "C" decltype(haus_hap_##name) ref_hap_##name;
HAUS_REF(random)
HAUS_REF(sha512)
HAUS_REF(hkdf_sha512)
HAUS_REF(aead_encrypt)
HAUS_REF(aead_decrypt)
HAUS_REF(x25519_keygen)
HAUS_REF(x25519_shared)
HAUS_REF(ed25519_keygen)
HAUS_REF(ed25519_sign)
HAUS_REF(ed25519_verify)
HAUS_REF(srp_client_step)
HAUS_REF(srp_server_start)
HAUS_REF(srp_server_verify)
#undef HAUS_REF

extern "C" decltype(haus_platform_x25519) ref_esp_x25519;
extern "C" decltype(haus_platform_x25519_public) ref_esp_x25519_public;
extern "C" decltype(haus_platform_ed25519_public) ref_esp_ed25519_public;
extern "C" decltype(haus_platform_ed25519_sign) ref_esp_ed25519_sign;
extern "C" decltype(haus_platform_ed25519_verify) ref_esp_ed25519_verify;

namespace pairingtest {

using Bytes = std::vector<std::uint8_t>;

inline void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "pairing differential FAILED: %s\n", what);
    std::exit(1);
}

inline Bytes hex(const std::string &s) {
    Bytes out;
    for (std::size_t i = 0; i + 1U < s.size(); i += 2U)
        out.push_back(static_cast<std::uint8_t>(std::stoul(s.substr(i, 2), nullptr, 16)));
    return out;
}

template <class T> bool zero(const T &bytes) {
    for (const auto b : bytes)
        if (b != 0U) return false;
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

/** What the cases covered, and where the core now behaves differently on purpose (§7.1). */
struct Stats {
    unsigned hashes = 0, kdfs = 0, aeads = 0, tampered = 0, dh = 0, sigs = 0, forged = 0, keygens = 0;
    unsigned katsSrp = 0, interop = 0, wrongPins = 0, badProofs = 0;
    struct {
        unsigned longOutputs = 0;    // HKDF output over 128 bytes: the old host refused it
        unsigned emptyKeys = 0;      // HKDF of an empty key: refused now on every platform
        unsigned smallKeys = 0;      // a signature under a small-order key, valid for every message
        unsigned outOfRange = 0;     // SRP A or B at least N but not a multiple of it
        unsigned keysAfterRefusal = 0; // a refused M1 left K and M2 in the server state
    } corrections;
};

} // namespace pairingtest
