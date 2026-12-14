/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "policy.h"

/* Compact Tuya LAN v3.3 / v3.4 binary protocol client (AES-128-ECB + CRC32/HMAC-SHA256). */
typedef enum {
    HAUS_TUYA_V33 = 33,
    HAUS_TUYA_V34 = 34,
} haus_tuya_ver_t;

#define HAUS_TUYA_CMD_CONTROL 0x07U
#define HAUS_TUYA_CMD_DP_QUERY 0x0aU
#define HAUS_TUYA_CMD_CONTROL_NEW 0x0dU
#define HAUS_TUYA_CMD_DP_QUERY_NEW 0x10U

uint32_t haus_tuya_crc32(const uint8_t *data, size_t len);

size_t haus_tuya_lan_encode_frame(haus_tuya_ver_t ver, uint32_t seqno, uint32_t cmd,
                                  const uint8_t *payload, size_t payload_len,
                                  const uint8_t key16[16], uint8_t *out, size_t out_cap);

bool haus_tuya_lan_decode_frame(haus_tuya_ver_t ver, const uint8_t *frame, size_t frame_len,
                                const uint8_t key16[16], uint32_t *out_retcode, uint8_t *out_plain,
                                size_t plain_cap, size_t *out_plain_len);

bool haus_tuya_lan_send_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const char *dev_id, const uint8_t key16[16], haus_tuya_ver_t ver,
                            const char *dps_json, uint32_t timeout_ms);

bool haus_tuya_lan_query_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                             const char *dev_id, const uint8_t key16[16], haus_tuya_ver_t ver,
                             uint32_t timeout_ms, char *out_json, size_t out_cap);
