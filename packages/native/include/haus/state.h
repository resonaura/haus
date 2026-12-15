/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Endpoint state cache and binary delta frames (C ABI). */

#pragma once

#include "haus/target.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifndef HAUS_STATE_MAX_ENDPOINTS
#if defined(CONFIG_IDF_TARGET_ESP32)
#define HAUS_STATE_MAX_ENDPOINTS 24U
#else
#define HAUS_STATE_MAX_ENDPOINTS 64U
#endif
#endif
#if defined(CONFIG_IDF_TARGET_ESP32)
#define HAUS_STATE_FIELDS_PER_EP 4U
#else
#define HAUS_STATE_FIELDS_PER_EP 8U
#endif

#define HAUS_DELTA_MAGIC 0x48U
#define HAUS_DELTA_VERSION 1U

typedef struct {
    uint8_t in_use;
    uint8_t dirty_mask;
    uint8_t available;
    uint8_t edge_mask; // bitmask of field indices that are edge-triggered events
    uint32_t endpoint_id;
    uint32_t rev;
    uint64_t source_ts_ms;
    int32_t reported[HAUS_STATE_FIELDS_PER_EP];
    int32_t desired[HAUS_STATE_FIELDS_PER_EP];
} haus_ep_state_slot_t;

typedef struct {
    haus_ep_state_slot_t slots[HAUS_STATE_MAX_ENDPOINTS];
    uint32_t home_revision;
    uint32_t delta_packets_emitted;
    uint32_t skipped_unchanged;
    uint32_t rejected_stale;
    uint32_t edge_events_preserved;
} haus_state_cache_t;

typedef struct {
    uint32_t endpoint_id;
    uint32_t ep_rev;
    uint8_t changed_mask;
    int32_t values[HAUS_STATE_FIELDS_PER_EP];
} haus_decoded_delta_ep_t;

void haus_state_cache_init(haus_state_cache_t *c);
haus_ep_state_slot_t *haus_state_find_or_alloc(haus_state_cache_t *c, uint32_t endpoint_id);
// Updates one numeric/boolean field; marks it dirty only on a real change or an edge event.
bool haus_state_apply_field(haus_state_cache_t *c, uint32_t endpoint_id, uint8_t field_idx,
                            int32_t value, bool is_edge_event, uint64_t source_ts_ms);
// Encodes dirty endpoints into one frame and clears their dirty bits; 0 when nothing is dirty or
// the frame does not fit (the cache is then left unchanged).
size_t haus_delta_encode(haus_state_cache_t *c, uint8_t *buf, size_t cap);
// Bounds-checked decoder for untrusted frames; outputs are written only on success.
bool haus_delta_decode(const uint8_t *buf, size_t len, uint32_t *out_home_rev,
                       haus_decoded_delta_ep_t *out_eps, size_t max_eps, size_t *out_ep_count);

#ifdef __cplusplus
}
#endif
