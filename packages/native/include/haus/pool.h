/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Fixed scratch blocks for commissioning, the commissioning/BLE lifetime, the bounded connection
 * pool, capped reconnect backoff and the streaming JSON value extractor (C ABI).
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/platform/net.h"

#ifdef __cplusplus
extern "C" {
#endif

// Fixed-block commissioning and session scratch pool (no heap, no fragmentation).
#define HAUS_COMM_POOL_SLOTS 4U
#define HAUS_COMM_BLOCK_BYTES 512U

typedef struct {
    uint8_t blocks[HAUS_COMM_POOL_SLOTS][HAUS_COMM_BLOCK_BYTES];
    uint8_t in_use[HAUS_COMM_POOL_SLOTS];
    uint32_t peak_used;
    uint32_t alloc_failures;
} haus_comm_pool_t;

void haus_comm_pool_init(haus_comm_pool_t *pool);
/** A free block of at least `min_bytes`, or NULL (counted as a failure). */
uint8_t *haus_comm_pool_acquire(haus_comm_pool_t *pool, size_t min_bytes);
/** Zeroizes and frees the block; false when `ptr` is not an acquired block. */
bool haus_comm_pool_release(haus_comm_pool_t *pool, uint8_t *ptr);
void haus_comm_pool_release_all(haus_comm_pool_t *pool);

// Separates ephemeral commissioning/BLE lifetimes from steady-state hub operation.
typedef enum {
    HAUS_LIFE_STEADY = 0,
    HAUS_LIFE_COMMISSIONING = 1,
} haus_lifetime_phase_t;

typedef struct {
    haus_lifetime_phase_t phase;
    bool ble_active;
    bool ble_release_permitted;
    uint32_t commissioning_cycles;
    uint32_t ble_releases;
    uint64_t phase_entered_mono_ms;
    uint32_t max_commissioning_ms;
} haus_lifetime_mgr_t;

/** `max_commissioning_ms` 0 means 180 s. */
void haus_lifetime_init(haus_lifetime_mgr_t *m, bool ble_release_permitted, uint32_t max_commissioning_ms);
bool haus_lifetime_begin_commissioning(haus_lifetime_mgr_t *m, bool needs_ble, uint64_t now_mono_ms);
/** Frees the scratch pool; true when the BLE controller memory may be released. */
bool haus_lifetime_end_commissioning(haus_lifetime_mgr_t *m, haus_comm_pool_t *pool,
                                     bool ble_still_required_by_devices);

// Bounded connection and crypto-context pool; idle non-critical slots are evicted LRU first.
#define HAUS_CONN_POOL_CAP 6U

typedef struct {
    uint8_t in_use;
    uint8_t critical_automation;
    uint8_t proto_tag; // 1=HTTP, 2=HTTPS, 3=MQTT, 4=HAP, 5=MATTER
    uint32_t device_id;
    haus_socket_t fd;
    uint64_t last_used_mono_ms;
} haus_conn_slot_t;

typedef struct {
    haus_conn_slot_t slots[HAUS_CONN_POOL_CAP];
    uint32_t evictions;
    uint32_t rejected;
} haus_conn_pool_t;

void haus_conn_pool_init(haus_conn_pool_t *cp);
/**
 * The slot for (device, protocol): the existing one, a free one or the least recently used
 * non-critical one (its descriptor is returned in `evicted_fd` for the caller to close).
 * NULL when every slot is critical.
 */
haus_conn_slot_t *haus_conn_pool_acquire(haus_conn_pool_t *cp, uint32_t device_id, uint8_t proto_tag,
                                         bool critical, uint64_t now_mono_ms, haus_socket_t *evicted_fd);

// Capped exponential reconnect backoff (1 s, 2 s, 4 s ... capped at max_ms).
typedef struct {
    uint32_t base_ms;
    uint32_t max_ms;
    uint8_t failures;
    uint64_t next_retry_mono_ms;
} haus_backoff_t;

/** `base_ms` 0 means 1 s; `max_ms` below the base means the base. */
void haus_backoff_init(haus_backoff_t *b, uint32_t base_ms, uint32_t max_ms);
void haus_backoff_reset(haus_backoff_t *b);
/** Records a failure; returns the wait before the next attempt. */
uint32_t haus_backoff_record_failure(haus_backoff_t *b, uint64_t now_mono_ms);
bool haus_backoff_ready(const haus_backoff_t *b, uint64_t now_mono_ms);

// Streaming bounded JSON primitive extractor (the body is never buffered whole).
#define HAUS_JSON_VALUE_BYTES 64U

typedef struct {
    const char *key;
    size_t key_len;
    uint8_t state; // 0 scan, 1 in a key, 2 after the key, 3 in the value, 4 found, 5 failed
    size_t matched;
    bool in_quotes;
    bool escaped;
    char value[HAUS_JSON_VALUE_BYTES];
    size_t value_len;
    size_t total_seen;
    size_t max_stream_bytes;
} haus_json_stream_t;

/** `max_stream_bytes` 0 means 32 KiB. `key` must outlive the stream. */
void haus_json_stream_init(haus_json_stream_t *s, const char *key, size_t max_stream_bytes);
void haus_json_stream_feed(haus_json_stream_t *s, const uint8_t *chunk, size_t len);
bool haus_json_stream_found(const haus_json_stream_t *s);

#ifdef __cplusplus
}
#endif
