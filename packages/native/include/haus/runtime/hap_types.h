/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HomeKit (HAP-IP) controller runtime binding, shared persistent session pool, and discovery
 * cache types for haus_hub_t (Phase 78 Wave 2G.1 §5).
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "haus/net/hap.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_HAP_MAX_BINDINGS 4U
#define HAUS_HAP_DISC_CACHE_CAP 8U
#define HAUS_HAP_STAGED_EV_MAX 8U

typedef struct {
    uint64_t iid;
    uint64_t service_iid;
    uint32_t char_type;
    uint32_t service_type;
    uint8_t format;
    uint8_t perms;
    uint8_t prop_slot;
    uint8_t cap_kind;
} haus_hap_binding_t;

/** Lazily heap-allocated per HAP logical device (0 B for non-HAP devices). */
typedef struct {
    uint8_t count;
    uint8_t category;
    uint8_t peer_idx;
    uint8_t flags;
    uint32_t cap_mask;
    haus_hap_binding_t items[HAUS_HAP_MAX_BINDINGS];
} haus_hap_dev_bindings_t;

typedef struct {
    uint64_t aid;
    uint64_t iid;
    int32_t value;
    uint8_t prop_slot;
    bool valid;
    bool is_raw;
    uint8_t raw_kind;
    bool raw_flag;
    int64_t raw_int;
    char raw_text[24];
} haus_hap_staged_ev_t;

typedef struct {
    bool in_use;
    bool io_busy;
    bool subscribed;
    bool needs_db_refresh;
    bool close_after_io;
    bool has_pending_addr;
    uint32_t device_id; /* primary/legacy device_id for 1:1 compatibility */
    uint32_t config_number;
    uint32_t state_number;
    uint32_t backoff_ms;
    uint64_t next_retry_ms;
    haus_net_addr_t addr;
    haus_net_addr_t pending_addr;
    haus_hap_peer_t peer;
    haus_hap_session_t *session; /* 1 shared persistent encrypted TCP session per accessory/bridge */
} haus_hub_hap_slot_t;

typedef struct {
    bool in_use;
    uint64_t seen_ms;
    haus_net_addr_t addr;
    haus_hap_advert_t advert;
    char name[32];
} haus_hap_disc_entry_t;

typedef struct {
    haus_hap_disc_entry_t entries[HAUS_HAP_DISC_CACHE_CAP];
} haus_hap_disc_cache_t;

#ifdef __cplusplus
}
#endif
