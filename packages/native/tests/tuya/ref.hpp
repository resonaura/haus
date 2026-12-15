/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The retired C11 Tuya LAN client (tests/reference/net/tuya.c) and the test's shared state. */

#pragma once

#include "haus/net/tuya.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>

extern "C" {
uint32_t ref_tuya_crc32(const uint8_t *data, size_t len);
size_t ref_tuya_lan_encode_frame(haus_tuya_ver_t ver, uint32_t seqno, uint32_t cmd, const uint8_t *payload,
                                 size_t payload_len, const uint8_t key16[16], uint8_t *out, size_t out_cap);
bool ref_tuya_lan_decode_frame(haus_tuya_ver_t ver, const uint8_t *frame, size_t frame_len, const uint8_t key16[16],
                               uint32_t *out_retcode, uint8_t *out_plain, size_t plain_cap, size_t *out_plain_len);
bool ref_tuya_lan_send_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *dev_id,
                           const uint8_t key16[16], haus_tuya_ver_t ver, const char *dps_json, uint32_t timeout_ms);
bool ref_tuya_lan_query_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *dev_id,
                            const uint8_t key16[16], haus_tuya_ver_t ver, uint32_t timeout_ms, char *out_json,
                            size_t out_cap);
void ref_hmac_sha256(const uint8_t *key, size_t key_len, const uint8_t *msg, size_t msg_len, uint8_t out[32]);
}

namespace tuyatest {

inline uint64_t gSeed = 0;

inline void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "tuya differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

struct Stats {
    unsigned crcs = 0, encodes = 0, framed = 0, decodes = 0, opened = 0, sends = 0, queries = 0, tcp = 0, denied = 0;
    // Corrections.
    unsigned versions = 0, longFrames = 0, cutAnswers = 0, ids = 0;
};

inline Stats gStats;

} // namespace tuyatest
