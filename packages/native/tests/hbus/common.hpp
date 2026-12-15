/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Shared pieces of the HBus differential test: randomness, failure reporting, the C11 oracle. */

#pragma once

#include "haus/bus/hbus.h"
#include "haus/crypto/sha256.h"

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>

extern "C" {
void ref_sha256_init(haus_sha256_ctx_t *ctx);
void ref_sha256_update(haus_sha256_ctx_t *ctx, const uint8_t *data, size_t len);
void ref_sha256_final(haus_sha256_ctx_t *ctx, uint8_t out[HAUS_SHA256_BYTES]);
void ref_sha256(const uint8_t *data, size_t len, uint8_t out[HAUS_SHA256_BYTES]);
void ref_zeroize(void *ptr, size_t len);
int ref_ct_eq(const uint8_t *a, const uint8_t *b, size_t len);
void ref_hmac_sha256_init(haus_hmac_sha256_ctx_t *ctx, const uint8_t *key, size_t key_len);
void ref_hmac_sha256_update(haus_hmac_sha256_ctx_t *ctx, const uint8_t *data, size_t len);
void ref_hmac_sha256_final(haus_hmac_sha256_ctx_t *ctx, uint8_t out[HAUS_SHA256_BYTES]);
void ref_hmac_sha256(const uint8_t *key, size_t key_len, const uint8_t *msg, size_t msg_len,
                     uint8_t out[HAUS_SHA256_BYTES]);
int ref_hkdf_sha256(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len, const uint8_t *info,
                    size_t info_len, uint8_t *okm, size_t okm_len);
uint16_t ref_crc16_ccitt(const uint8_t *data, size_t len);
size_t ref_cobs_encode(const uint8_t *in, size_t len, uint8_t *out, size_t out_cap);
size_t ref_cobs_decode(const uint8_t *in, size_t len, uint8_t *out, size_t out_cap);
bool ref_hbus_derive_session_key(haus_trust_domain_t domain, const uint8_t bus_root_key[32],
                                 const uint8_t host_nonce[16], const uint8_t cp_nonce[16], uint32_t host_boot_epoch,
                                 uint32_t cp_boot_epoch, uint32_t session_id, uint8_t out_session_key[32]);
void ref_hbus_compute_mac(const uint8_t session_key[32], haus_trust_domain_t domain, uint32_t host_boot_epoch,
                          uint32_t cp_boot_epoch, const uint8_t *body, size_t body_len,
                          uint8_t out_mac[HAUS_HBUS_MAC_BYTES]);
size_t ref_hbus_pack_auth(const haus_hbus_frame_t *f, const uint8_t session_key[32], haus_trust_domain_t domain,
                          uint32_t host_boot_epoch, uint32_t cp_boot_epoch, uint8_t *out, size_t out_cap);
bool ref_hbus_unpack_auth(const uint8_t *encoded, size_t len, const uint8_t session_key[32],
                          haus_trust_domain_t domain, uint32_t host_boot_epoch, uint32_t cp_boot_epoch,
                          haus_hbus_frame_t *out);
void ref_cp_sup_init(haus_cp_supervisor_t *sup, uint32_t session_id, uint32_t heartbeat_timeout_ms,
                     uint8_t max_resets);
bool ref_cp_sup_establish_auth(haus_cp_supervisor_t *sup, haus_trust_domain_t domain, const uint8_t bus_root_key[32],
                               const uint8_t host_nonce[16], const uint8_t cp_nonce[16], uint32_t host_boot_epoch,
                               uint32_t cp_boot_epoch, uint8_t peer_abi_min, uint8_t peer_abi_max,
                               uint32_t peer_caps, uint64_t now_mono_ms);
bool ref_cp_sup_negotiate(haus_cp_supervisor_t *sup, uint8_t peer_abi_min, uint8_t peer_abi_max, uint32_t peer_caps,
                          uint64_t now_mono_ms);
bool ref_cp_sup_accept_frame(haus_cp_supervisor_t *sup, const haus_hbus_frame_t *f, uint64_t now_mono_ms);
void ref_cp_sup_on_reboot(haus_cp_supervisor_t *sup, bool host_rebooted, uint32_t next_session_id);
bool ref_cp_sup_watchdog_tick(haus_cp_supervisor_t *sup, uint64_t now_mono_ms, uint32_t next_session_id);
bool ref_cp_sup_allow_ota_op(haus_cp_supervisor_t *sup, bool manifest_verified);
}

namespace hbustest {

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
    bool chance(uint32_t oneIn) { return below(oneIn) == 0U; }
    uint8_t byte() { return static_cast<uint8_t>(next() >> 56U); }
    void fill(uint8_t *data, size_t len) {
        for (size_t i = 0; i < len; ++i) data[i] = byte();
    }
    /** Bytes with a chosen share of zeros, the input COBS and CRC care about. */
    std::vector<uint8_t> bytes(size_t len) {
        static constexpr uint32_t kZeroOneIn[] = {0U, 2U, 16U, 255U, 1U};
        const uint32_t zeros = kZeroOneIn[below(5)];
        std::vector<uint8_t> out(len);
        for (uint8_t &b : out) {
            b = byte();
            if (zeros == 1U) b = 0U;
            else if (zeros == 0U && b == 0U) b = 1U;
            else if (zeros > 1U) b = chance(zeros) ? uint8_t{0} : static_cast<uint8_t>(b | 1U);
        }
        return out;
    }
    haus_trust_domain_t domain() { return static_cast<haus_trust_domain_t>(below(4)); }
};

inline uint64_t gSeed = 0;
inline const char *gPart = "";
inline int gStep = 0;
inline uint64_t gOps = 0;

[[noreturn]] inline void fail(const char *what) {
    std::fprintf(stderr, "hbus differential FAILED: %s seed=%llu step=%d %s\n", gPart,
                 static_cast<unsigned long long>(gSeed), gStep, what);
    std::exit(1);
}

inline void check(bool ok, const char *what) {
    if (!ok) fail(what);
}

} // namespace hbustest
