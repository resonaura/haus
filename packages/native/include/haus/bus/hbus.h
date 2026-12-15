/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of Haus Mini HBus v2 (haus/bus/hbus.hpp): COBS framing with CRC-16/CCITT-FALSE, 128-bit
 * HMAC-SHA256 session authentication bound to the trust domain and both boot epochs, and the
 * coprocessor supervisor (ABI negotiation, replay defense, stuck-coprocessor watchdog, signed
 * OTA guard).
 *
 * Null pointers are tolerated: null data with a length is empty data, and calls without a
 * frame, supervisor or output do nothing and answer false or 0. A decoded frame never carries
 * more than HAUS_HBUS_MAX_PAYLOAD payload bytes.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/crypto/trust.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_HBUS_ABI_MIN 1U
#define HAUS_HBUS_ABI_MAX 2U
#define HAUS_HBUS_MAX_PAYLOAD 256U
#define HAUS_HBUS_HEADER_BYTES 12U
#define HAUS_HBUS_MAC_BYTES 16U
#define HAUS_HBUS_CRC_BYTES 2U
#define HAUS_HBUS_MAX_RAW                                                                          \
    (HAUS_HBUS_HEADER_BYTES + HAUS_HBUS_MAX_PAYLOAD + HAUS_HBUS_MAC_BYTES + HAUS_HBUS_CRC_BYTES)
#define HAUS_HBUS_MAX_ENCODED (HAUS_HBUS_MAX_RAW + 6U)
#define HAUS_HBUS_FLAG_AUTH 0x0001U

typedef enum {
    HAUS_HBUS_MSG_HELLO = 1,
    HAUS_HBUS_MSG_HELLO_ACK = 2,
    HAUS_HBUS_MSG_HEARTBEAT = 3,
    HAUS_HBUS_MSG_HEALTH = 4,
    HAUS_HBUS_MSG_SIGNED_OTA_REQ = 5,
    HAUS_HBUS_MSG_RESET_NOTICE = 6,
} haus_hbus_msg_t;

typedef enum {
    HAUS_CP_STATE_DISCONNECTED = 0,
    HAUS_CP_STATE_NEGOTIATING = 1,
    HAUS_CP_STATE_ONLINE = 2,
    HAUS_CP_STATE_STUCK_RESETTING = 3,
    HAUS_CP_STATE_FAULTED = 4,
} haus_cp_state_t;

typedef struct {
    uint8_t abi_version;
    uint8_t msg_type;
    uint16_t flags;
    uint32_t session_id;
    uint32_t seq;
    uint16_t payload_len;
    uint8_t payload[HAUS_HBUS_MAX_PAYLOAD];
    uint8_t mac[HAUS_HBUS_MAC_BYTES];
    bool authenticated;
} haus_hbus_frame_t;

/* consecutive_resets counts watchdog resets since the coprocessor last delivered an accepted
 * heartbeat or health frame; past max_resets the supervisor gives up (FAULTED). */
typedef struct {
    haus_cp_state_t state;
    haus_trust_domain_t domain;
    uint32_t session_id;
    uint32_t host_boot_epoch;
    uint32_t cp_boot_epoch;
    uint32_t last_rx_seq;
    uint8_t negotiated_abi;
    uint32_t peer_caps;
    uint8_t session_key[32];
    bool session_authenticated;
    uint64_t last_heartbeat_mono_ms;
    uint32_t heartbeat_timeout_ms;
    uint8_t consecutive_resets;
    uint8_t max_resets;
    bool signed_ota_armed;
    uint32_t blocked_ota_attempts;
} haus_cp_supervisor_t;

uint16_t haus_crc16_ccitt(const uint8_t *data, size_t len);
size_t haus_cobs_encode(const uint8_t *in, size_t len, uint8_t *out, size_t out_cap);
size_t haus_cobs_decode(const uint8_t *in, size_t len, uint8_t *out, size_t out_cap);

/* Per-session HKDF-SHA256 key bound to the trust domain, both boot epochs, both nonces and the
 * session id. Refuses an unknown domain or an all-zero root key. */
bool haus_hbus_derive_session_key(haus_trust_domain_t domain, const uint8_t bus_root_key[32],
                                  const uint8_t host_nonce[16], const uint8_t cp_nonce[16],
                                  uint32_t host_boot_epoch, uint32_t cp_boot_epoch,
                                  uint32_t session_id, uint8_t out_session_key[32]);
void haus_hbus_compute_mac(const uint8_t session_key[32], haus_trust_domain_t domain,
                           uint32_t host_boot_epoch, uint32_t cp_boot_epoch, const uint8_t *body,
                           size_t body_len, uint8_t out_mac[HAUS_HBUS_MAC_BYTES]);

/* Encoded length, or 0 when the frame does not fit. A null session key packs without a MAC. */
size_t haus_hbus_pack_auth(const haus_hbus_frame_t *f, const uint8_t session_key[32],
                           haus_trust_domain_t domain, uint32_t host_boot_epoch,
                           uint32_t cp_boot_epoch, uint8_t *out, size_t out_cap);
size_t haus_hbus_pack(const haus_hbus_frame_t *f, uint8_t *out, size_t out_cap);
/* With a session key only frames carrying a valid MAC are accepted; without one, a MAC is
 * returned unverified (authenticated stays false). */
bool haus_hbus_unpack_auth(const uint8_t *encoded, size_t len, const uint8_t session_key[32],
                           haus_trust_domain_t domain, uint32_t host_boot_epoch,
                           uint32_t cp_boot_epoch, haus_hbus_frame_t *out);
bool haus_hbus_unpack(const uint8_t *encoded, size_t len, haus_hbus_frame_t *out);

void haus_cp_sup_init(haus_cp_supervisor_t *sup, uint32_t session_id,
                      uint32_t heartbeat_timeout_ms, uint8_t max_resets);
bool haus_cp_sup_establish_auth(haus_cp_supervisor_t *sup, haus_trust_domain_t domain,
                                const uint8_t bus_root_key[32], const uint8_t host_nonce[16],
                                const uint8_t cp_nonce[16], uint32_t host_boot_epoch,
                                uint32_t cp_boot_epoch, uint8_t peer_abi_min,
                                uint8_t peer_abi_max, uint32_t peer_caps, uint64_t now_mono_ms);
bool haus_cp_sup_negotiate(haus_cp_supervisor_t *sup, uint8_t peer_abi_min, uint8_t peer_abi_max,
                           uint32_t peer_caps, uint64_t now_mono_ms);
bool haus_cp_sup_accept_frame(haus_cp_supervisor_t *sup, const haus_hbus_frame_t *f,
                              uint64_t now_mono_ms);
/* Invalidates the session key at once so frames from before the reboot cannot replay. */
void haus_cp_sup_on_reboot(haus_cp_supervisor_t *sup, bool host_rebooted, uint32_t next_session_id);
bool haus_cp_sup_watchdog_tick(haus_cp_supervisor_t *sup, uint64_t now_mono_ms,
                               uint32_t next_session_id);
bool haus_cp_sup_allow_ota_op(haus_cp_supervisor_t *sup, bool manifest_verified);

#ifdef __cplusplus
}
#endif
