/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI types for ESPHome persistent peer sessions, per-entity device bindings,
 * and FoxyIR learned remote-control buttons (Wave 2G.2 §7, §7.1).
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/net/esphome.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
#define HAUS_HUB_MAX_ESPHOME_PEERS 4U
#define HAUS_HUB_MAX_IR_BUTTONS 16U
#else
#define HAUS_HUB_MAX_ESPHOME_PEERS 16U
#define HAUS_HUB_MAX_IR_BUTTONS 32U
#endif

#define HAUS_ESPHOME_IR_CODE_MAX 68U
#define HAUS_ESPHOME_IR_TX_RING 4U

typedef struct {
    uint32_t entity_key;
    uint32_t cap_mask;
    uint8_t entity_kind; /* haus_esphome_entity_kind_t */
    uint8_t peer_idx;
    bool is_foxyir;
    char object_id[32];
    char peer_mac[24];
} haus_esphome_dev_binding_t;

typedef struct {
    bool in_use;
    bool io_busy;
    bool close_after_io;
    bool subscribed;
    bool has_psk;
    bool has_password;
    bool is_foxyir;
    bool has_pending_addr;
    haus_net_addr_t addr;
    haus_net_addr_t pending_addr;
    char name[48];
    char mac[24];
    uint8_t psk[32];
    char password[32];
    uint32_t last_ir_seq;
    char last_ir_code[HAUS_ESPHOME_IR_CODE_MAX];
    uint64_t next_retry_ms;
    uint64_t next_ping_ms;
    uint32_t backoff_ms;
    haus_esphome_client_t *session;
} haus_hub_esphome_slot_t;

typedef struct {
    bool in_use;
    uint32_t button_id;
    uint32_t device_id;
    char name[32];
    char code[HAUS_ESPHOME_IR_CODE_MAX];
} haus_ir_button_t;

typedef struct {
    uint8_t next_slot;
    char codes[HAUS_ESPHOME_IR_TX_RING][HAUS_ESPHOME_IR_CODE_MAX];
} haus_ir_tx_ring_t;

#ifdef __cplusplus
}
#endif
