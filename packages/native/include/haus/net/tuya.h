/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Tuya LAN protocol 3.3 and 3.4 over TCP: 0x55AA frames whose payload is AES-128-ECB with the
 * device's local key, checked by CRC-32 (3.3) or HMAC-SHA256 (3.4). AES comes from the platform
 * (haus/platform/crypto.h), so hosts link libcrypto. Calls check the network policy for
 * HAUS_NET_CAP_HTTP. Version 3.4 is framed with the local key; devices that require the 3.4
 * session key negotiation are not served yet. Frames are in haus/net/tuya.hpp.
 */

#ifndef HAUS_NET_TUYA_H
#define HAUS_NET_TUYA_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    HAUS_TUYA_V33 = 33,
    HAUS_TUYA_V34 = 34,
} haus_tuya_ver_t;

#define HAUS_TUYA_CMD_CONTROL 0x07U
#define HAUS_TUYA_CMD_DP_QUERY 0x0aU
#define HAUS_TUYA_CMD_CONTROL_NEW 0x0dU
#define HAUS_TUYA_CMD_DP_QUERY_NEW 0x10U

/** CRC-32 (IEEE 802.3, reflected) as the 3.3 frames carry it. */
uint32_t haus_tuya_crc32(const uint8_t *data, size_t len);

/**
 * Frames `payload` (at most 768 bytes, not overlapping `out`) for `ver` into `out`; returns the
 * frame's length, or 0 when an argument is missing, the version is unknown, the frame does not
 * fit or AES fails.
 */
size_t haus_tuya_lan_encode_frame(haus_tuya_ver_t ver, uint32_t seqno, uint32_t cmd, const uint8_t *payload,
                                  size_t payload_len, const uint8_t key16[16], uint8_t *out, size_t out_cap);

/**
 * Checks and opens a device frame of at most 1,024 bytes: its return code, and its payload
 * NUL-terminated in `out_plain`. A frame without ciphertext succeeds with length 0 and leaves
 * `out_plain` alone. On failure no output is written.
 */
bool haus_tuya_lan_decode_frame(haus_tuya_ver_t ver, const uint8_t *frame, size_t frame_len, const uint8_t key16[16],
                                uint32_t *out_retcode, uint8_t *out_plain, size_t plain_cap, size_t *out_plain_len);

/**
 * Sends a control command with the data points `dps_json` (a JSON object, inserted as it is)
 * and waits for the device's answer frame; true when it opens with return code 0. For 3.3 the
 * device id goes into the body, so an id that would change it is refused.
 */
bool haus_tuya_lan_send_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *dev_id,
                            const uint8_t key16[16], haus_tuya_ver_t ver, const char *dps_json, uint32_t timeout_ms);

/**
 * Queries the data points; on success `out_json` holds the device's answer. An answer that does
 * not fit `out_cap` (with its NUL) fails instead of being cut, and so does an id that would
 * change the request body.
 */
bool haus_tuya_lan_query_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *dev_id,
                             const uint8_t key16[16], haus_tuya_ver_t ver, uint32_t timeout_ms, char *out_json,
                             size_t out_cap);

#ifdef __cplusplus
}
#endif

#endif
