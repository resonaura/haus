/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The retired C11 HAP controller's interface, kept for its differential test. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/crypto/pairing.h"
#include "haus/policy.h"

// Full HomeKit Accessory Protocol (HAP) IP Controller:
// TLV8 (fragmented), Pair Setup (3072-bit SRP-6a + Ed25519), Pair Verify (X25519 + Ed25519),
// ChaCha20-Poly1305 encrypted HTTP sessions, characteristic read/write, event subscriptions,
// pairing credential persistence, and automatic session recovery.
#define HAUS_HAP_TLV_METHOD 0x00U
#define HAUS_HAP_TLV_IDENTIFIER 0x01U
#define HAUS_HAP_TLV_SALT 0x02U
#define HAUS_HAP_TLV_PUBLIC_KEY 0x03U
#define HAUS_HAP_TLV_PROOF 0x04U
#define HAUS_HAP_TLV_ENCRYPTED_DATA 0x05U
#define HAUS_HAP_TLV_STATE 0x06U
#define HAUS_HAP_TLV_ERROR 0x07U
#define HAUS_HAP_TLV_SIGNATURE 0x0aU

#define HAUS_HAP_MAX_ID 48U
#define HAUS_HAP_FRAME_MAX 1024U
#define HAUS_HAP_HTTP_MAX 4096U

typedef struct {
    char controller_id[HAUS_HAP_MAX_ID];
    uint8_t controller_ltsk[32];
    uint8_t controller_ltpk[32];
    char accessory_id[HAUS_HAP_MAX_ID];
    uint8_t accessory_ltpk[32];
    bool paired;
} haus_hap_pairing_t;

typedef struct {
    int fd;
    bool verified;
    uint8_t c2a_key[32];
    uint8_t a2c_key[32];
    uint64_t tx_counter;
    uint64_t rx_counter;
} haus_hap_session_t;

// TLV8 encoder (auto-fragments >255 bytes) and reassembling decoder.
size_t haus_hap_tlv_append(uint8_t *buf, size_t cap, size_t pos, uint8_t type, const uint8_t *val,
                           size_t len);
bool haus_hap_tlv_read(const uint8_t *buf, size_t len, uint8_t type, uint8_t *out, size_t out_cap,
                       size_t *out_len);

// Encrypted HAP IP frame transport (2B LE AAD length + ChaCha20-Poly1305 + 16B tag).
bool haus_hap_session_send(haus_hap_session_t *s, const uint8_t *plain, size_t len);
int haus_hap_session_recv(haus_hap_session_t *s, uint8_t *out, size_t out_cap);
void haus_hap_session_close(haus_hap_session_t *s);

// Full Pair Setup (M1..M6) storing persistent pairing credentials.
bool haus_hap_pair_setup(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                         const char *controller_id, const char *pin, haus_hap_pairing_t *out_pair);

// Full Pair Verify (M1..M4) establishing encrypted HAP IP session using stored pairing credentials.
bool haus_hap_pair_verify(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const haus_hap_pairing_t *pair, haus_hap_session_t *out_sess);

// Authenticated HAP IP operations over an active encrypted session.
bool haus_hap_read_characteristic(haus_hap_session_t *s, uint32_t aid, uint32_t iid,
                                  char *out_body, size_t body_cap);
bool haus_hap_write_characteristic(haus_hap_session_t *s, uint32_t aid, uint32_t iid,
                                   const char *json_value);
bool haus_hap_subscribe_events(haus_hap_session_t *s, uint32_t aid, uint32_t iid, bool enable);
bool haus_hap_recv_event(haus_hap_session_t *s, char *out_body, size_t body_cap);

// Serialize/deserialize pairing credentials for authenticated flash `storage.h` persistence.
size_t haus_hap_pairing_serialize(const haus_hap_pairing_t *p, uint8_t *out, size_t cap);
bool haus_hap_pairing_deserialize(const uint8_t *in, size_t len, haus_hap_pairing_t *out);
