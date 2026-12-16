/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome Native API client (C ABI): plaintext (0x00) and Noise_NNpsk0_25519_ChaChaPoly_SHA256
 * (0x01) framing over TCP port 6053, compact Protobuf varint messages, entity commands
 * (Switch, Light, FoxyIR IR Transmit), and incoming state/IR event polling.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/platform/net.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_ESPHOME_MSG_HELLO_REQ 1U
#define HAUS_ESPHOME_MSG_HELLO_RESP 2U
#define HAUS_ESPHOME_MSG_CONNECT_REQ 3U
#define HAUS_ESPHOME_MSG_CONNECT_RESP 4U
#define HAUS_ESPHOME_MSG_PING_REQ 7U
#define HAUS_ESPHOME_MSG_PING_RESP 8U
#define HAUS_ESPHOME_MSG_DEVICE_INFO_REQ 9U
#define HAUS_ESPHOME_MSG_DEVICE_INFO_RESP 10U
#define HAUS_ESPHOME_MSG_LIST_ENTITIES_REQ 11U
#define HAUS_ESPHOME_MSG_SUBSCRIBE_STATES_REQ 20U
#define HAUS_ESPHOME_MSG_SWITCH_STATE 26U
#define HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE 27U
#define HAUS_ESPHOME_MSG_LIGHT_CMD 32U
#define HAUS_ESPHOME_MSG_SWITCH_CMD 33U
#define HAUS_ESPHOME_MSG_TEXT_CMD 97U

#define HAUS_ESPHOME_MAX_PAYLOAD 512U

typedef struct {
    char name[48];
    char mac[24];
    char project_name[48]; /* "haus.foxyir" identifies FoxyIR IR transceiver nodes */
    char project_version[24];
    bool is_foxyir;
} haus_esphome_info_t;

typedef struct {
    uint32_t msg_type;
    uint32_t entity_key;
    bool state_bool;
    char text[96]; /* e.g. FoxyIR JSON {"seq":12,"code":"nec:0x4:0x8"} */
} haus_esphome_event_t;

typedef struct {
    haus_socket_t fd;
    bool connected;
    bool encrypted;
    uint8_t tx_key[32];
    uint8_t rx_key[32];
    uint64_t tx_nonce;
    uint64_t rx_nonce;
    haus_esphome_info_t info;
} haus_esphome_client_t;

void haus_esphome_init(haus_esphome_client_t *c);

/**
 * Connects over TCP under `policy` (requires HAUS_NET_CAP_HTTP). If `psk32` is non-NULL,
 * performs Noise_NNpsk0_25519_ChaChaPoly_SHA256 handshake (0x01); otherwise plaintext (0x00).
 * Exchanges Hello + Connect + DeviceInfo (populating `c->info` including `is_foxyir`).
 */
bool haus_esphome_connect(haus_esphome_client_t *c, const haus_net_policy_t *policy,
                          const haus_net_addr_t *addr, const char *client_name,
                          const uint8_t psk32[32], uint32_t timeout_ms);

bool haus_esphome_subscribe_states(haus_esphome_client_t *c);
bool haus_esphome_switch_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on);
bool haus_esphome_light_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on,
                            uint8_t brightness);
/** Sends an IR transmit code (e.g. "nec:0x4:0x8") to a FoxyIR ESPHome text entity. */
bool haus_esphome_foxyir_tx(haus_esphome_client_t *c, uint32_t entity_key, const char *ir_code);
/** Polls one incoming message (timeout_ms); true when a state/text event was decoded. */
bool haus_esphome_poll_event(haus_esphome_client_t *c, uint32_t timeout_ms,
                             haus_esphome_event_t *out);
void haus_esphome_close(haus_esphome_client_t *c);

#ifdef __cplusplus
}
#endif
