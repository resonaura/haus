/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of SHA-256/HMAC/HKDF and HBus v2 in the native core: the C ABI build
 * (src/sha256, src/hbus), the C++ API and the retired C11 code (tests/reference/sha256.c and
 * hbus.c, linked under ref_* names). The two HBus fixes are checked against the C11 behaviour
 * they replace: oversized unauthenticated payloads are refused, and the watchdog's reset count
 * survives handshakes until a heartbeat. HBus has fixed protocol sizes, so there is no host
 * profile to size.
 */

#include "hbus/common.hpp"
#include "hbus/digest.hpp"
#include "hbus/frames.hpp"
#include "hbus/supervisor.hpp"

#include <array>
#include <cstdio>
#include <vector>

namespace {

using namespace hbustest;

void millionA() {
    gPart = "known answer";
    const std::vector<uint8_t> a(1000000U, static_cast<uint8_t>('a'));
    constexpr std::array<uint8_t, 32> want = {0xcd, 0xc7, 0x6e, 0x5c, 0x99, 0x14, 0xfb, 0x92, 0x81, 0xa1, 0xc7,
                                              0xe2, 0x84, 0xd7, 0x3e, 0x67, 0xf1, 0x80, 0x9a, 0x48, 0xa4, 0x97,
                                              0x20, 0x0e, 0x04, 0x6d, 0x39, 0xcc, 0xc7, 0x11, 0x2c, 0xd0};
    std::array<uint8_t, 32> got{};
    haus_sha256(a.data(), a.size(), got.data());
    check(got == want && haus::crypto::sha256(a) == want, "a million 'a' (FIPS 180-2)");
}

/** The C ABI tolerates null pointers; the C11 code crashed on most of these. */
void nulls() {
    gPart = "null pointers";
    std::array<uint8_t, 32> out{};
    std::array<uint8_t, 32> empty{};
    std::array<uint8_t, 100> key{};
    haus_hmac_sha256(nullptr, 100U, key.data(), 10U, out.data());
    haus_hmac_sha256(key.data(), 0U, key.data(), 10U, empty.data());
    check(out == empty, "a null key is the empty key, whatever its length");
    haus_sha256(nullptr, 9U, out.data());
    check(out == haus::crypto::sha256({}), "null data is empty data");
    haus_sha256_final(nullptr, out.data());
    haus_sha256_update(nullptr, key.data(), 3U);
    haus_zeroize(nullptr, 4U);
    check(haus_ct_eq(nullptr, key.data(), 0U) == 1 && haus_ct_eq(nullptr, key.data(), 3U) == 0, "ct_eq");
    check(haus_hkdf_sha256(nullptr, 0U, nullptr, 0U, nullptr, 0U, nullptr, 32U) == 0, "HKDF without output");
    check(haus_crc16_ccitt(nullptr, 5U) == 0xffffU && haus_cobs_encode(nullptr, 3U, out.data(), 32U) == 0U &&
              haus_cobs_decode(key.data(), 3U, nullptr, 32U) == 0U,
          "framing");
    haus_hbus_frame_t f{};
    check(haus_hbus_pack(nullptr, out.data(), 32U) == 0U && haus_hbus_pack(&f, nullptr, 32U) == 0U &&
              !haus_hbus_unpack(nullptr, 3U, &f) && !haus_hbus_unpack(out.data(), 3U, nullptr),
          "frames");
    check(!haus_hbus_derive_session_key(HAUS_DOMAIN_DEV, nullptr, key.data(), key.data(), 1U, 1U, 1U, out.data()),
          "session key");
    haus_hbus_compute_mac(nullptr, HAUS_DOMAIN_DEV, 1U, 1U, key.data(), 3U, out.data());
    haus_cp_sup_init(nullptr, 1U, 1U, 1U);
    haus_cp_sup_on_reboot(nullptr, true, 1U);
    check(!haus_cp_sup_negotiate(nullptr, 1U, 2U, 0U, 0U) && !haus_cp_sup_accept_frame(nullptr, &f, 0U) &&
              !haus_cp_sup_watchdog_tick(nullptr, 0U, 0U) && !haus_cp_sup_allow_ota_op(nullptr, true) &&
              !haus_cp_sup_establish_auth(nullptr, HAUS_DOMAIN_DEV, key.data(), key.data(), key.data(), 1U, 1U, 1U,
                                          2U, 0U, 0U),
          "supervisor");
}

} // namespace

int main() {
    millionA();
    nulls();
    watchdogEscalation();
    for (uint64_t seed = 1; seed <= 40; ++seed) {
        gSeed = seed;
        digestPart(seed);
        framesPart(seed);
        supervisorPart(seed);
    }
    check(gOversizeRefused > 0U && gKeptAcrossHandshake > 0U && gClearedByHeartbeat > 0U && gFaulted > 0U &&
              gSaturated > 0U,
          "both fixes were exercised");
    std::printf("hbus differential passed: %llu operations; C ABI == C++ == C11 (SHA-256, HMAC, HKDF, COBS, CRC, "
                "frames, supervisor); fixes: %llu oversized frames refused, %llu reset counts kept across a "
                "handshake, %llu cleared by a heartbeat, %llu escalations to FAULTED, %llu saturated counts\n",
                static_cast<unsigned long long>(gOps), static_cast<unsigned long long>(gOversizeRefused),
                static_cast<unsigned long long>(gKeptAcrossHandshake),
                static_cast<unsigned long long>(gClearedByHeartbeat), static_cast<unsigned long long>(gFaulted),
                static_cast<unsigned long long>(gSaturated));
    return 0;
}
