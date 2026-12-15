/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "sha256.h"

// Fixed-block commissioning & session scratch pool (zero malloc/free fragmentation).
#define HAUS_COMM_POOL_SLOTS 4U
#define HAUS_COMM_BLOCK_BYTES 512U

typedef struct {
    uint8_t blocks[HAUS_COMM_POOL_SLOTS][HAUS_COMM_BLOCK_BYTES];
    uint8_t in_use[HAUS_COMM_POOL_SLOTS];
    uint32_t peak_used;
    uint32_t alloc_failures;
} haus_comm_pool_t;

static inline void haus_comm_pool_init(haus_comm_pool_t *pool) {
    if (!pool) return;
    memset(pool, 0, sizeof(*pool));
}

static inline uint8_t *haus_comm_pool_acquire(haus_comm_pool_t *pool, size_t min_bytes) {
    if (!pool || min_bytes == 0U || min_bytes > HAUS_COMM_BLOCK_BYTES) {
        if (pool) pool->alloc_failures++;
        return NULL;
    }
    uint32_t used = 0;
    size_t free_idx = HAUS_COMM_POOL_SLOTS;
    for (size_t i = 0; i < HAUS_COMM_POOL_SLOTS; ++i) {
        if (pool->in_use[i]) used++;
        else if (free_idx == HAUS_COMM_POOL_SLOTS) free_idx = i;
    }
    if (free_idx == HAUS_COMM_POOL_SLOTS) {
        pool->alloc_failures++;
        return NULL;
    }
    pool->in_use[free_idx] = 1U;
    if (used + 1U > pool->peak_used) pool->peak_used = used + 1U;
    return pool->blocks[free_idx];
}

static inline bool haus_comm_pool_release(haus_comm_pool_t *pool, uint8_t *ptr) {
    if (!pool || !ptr) return false;
    for (size_t i = 0; i < HAUS_COMM_POOL_SLOTS; ++i) {
        if (pool->blocks[i] == ptr && pool->in_use[i]) {
            haus_zeroize(pool->blocks[i], HAUS_COMM_BLOCK_BYTES);
            pool->in_use[i] = 0U;
            return true;
        }
    }
    return false;
}

static inline void haus_comm_pool_release_all(haus_comm_pool_t *pool) {
    if (!pool) return;
    for (size_t i = 0; i < HAUS_COMM_POOL_SLOTS; ++i) {
        if (pool->in_use[i]) {
            haus_zeroize(pool->blocks[i], HAUS_COMM_BLOCK_BYTES);
            pool->in_use[i] = 0U;
        }
    }
}

// Lifetime-based memory reuse & lazy commissioning/BLE resource manager.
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

static inline void haus_lifetime_init(haus_lifetime_mgr_t *m, bool ble_release_permitted,
                                      uint32_t max_commissioning_ms) {
    if (!m) return;
    memset(m, 0, sizeof(*m));
    m->phase = HAUS_LIFE_STEADY;
    m->ble_release_permitted = ble_release_permitted;
    m->max_commissioning_ms = max_commissioning_ms ? max_commissioning_ms : 180000U;
}

static inline bool haus_lifetime_begin_commissioning(haus_lifetime_mgr_t *m, bool needs_ble,
                                                     uint64_t now_mono_ms) {
    if (!m || m->phase == HAUS_LIFE_COMMISSIONING) return false;
    m->phase = HAUS_LIFE_COMMISSIONING;
    if (needs_ble) m->ble_active = true;
    m->commissioning_cycles++;
    m->phase_entered_mono_ms = now_mono_ms;
    return true;
}

// Returns true when BLE controller memory can be released back to internal heap after commissioning.
static inline bool haus_lifetime_end_commissioning(haus_lifetime_mgr_t *m, haus_comm_pool_t *pool,
                                                   bool ble_still_required_by_devices) {
    if (!m) return false;
    haus_comm_pool_release_all(pool);
    m->phase = HAUS_LIFE_STEADY;
    if (m->ble_active && m->ble_release_permitted && !ble_still_required_by_devices) {
        m->ble_active = false;
        m->ble_releases++;
        return true;
    }
    return false;
}

// Shared bounded connection & crypto-context pool with LRU eviction of idle non-critical slots.
#define HAUS_CONN_POOL_CAP 6U

typedef struct {
    uint8_t in_use;
    uint8_t critical_automation;
    uint8_t proto_tag; // 1=HTTP, 2=HTTPS, 3=MQTT, 4=HAP, 5=MATTER
    uint32_t device_id;
    int fd;
    uint64_t last_used_mono_ms;
} haus_conn_slot_t;

typedef struct {
    haus_conn_slot_t slots[HAUS_CONN_POOL_CAP];
    uint32_t evictions;
    uint32_t rejected;
} haus_conn_pool_t;

static inline void haus_conn_pool_init(haus_conn_pool_t *cp) {
    if (!cp) return;
    memset(cp, 0, sizeof(*cp));
    for (size_t i = 0; i < HAUS_CONN_POOL_CAP; ++i) cp->slots[i].fd = -1;
}

static inline haus_conn_slot_t *haus_conn_pool_acquire(haus_conn_pool_t *cp, uint32_t device_id,
                                                       uint8_t proto_tag, bool critical,
                                                       uint64_t now_mono_ms, int *evicted_fd) {
    if (evicted_fd) *evicted_fd = -1;
    if (!cp || device_id == 0U) return NULL;
    size_t free_idx = HAUS_CONN_POOL_CAP;
    size_t lru_idx = HAUS_CONN_POOL_CAP;
    uint64_t oldest = UINT64_MAX;
    for (size_t i = 0; i < HAUS_CONN_POOL_CAP; ++i) {
        if (cp->slots[i].in_use && cp->slots[i].device_id == device_id &&
            cp->slots[i].proto_tag == proto_tag) {
            cp->slots[i].last_used_mono_ms = now_mono_ms;
            if (critical) cp->slots[i].critical_automation = 1U;
            return &cp->slots[i];
        }
        if (!cp->slots[i].in_use && free_idx == HAUS_CONN_POOL_CAP) free_idx = i;
        if (cp->slots[i].in_use && !cp->slots[i].critical_automation &&
            cp->slots[i].last_used_mono_ms < oldest) {
            oldest = cp->slots[i].last_used_mono_ms;
            lru_idx = i;
        }
    }
    size_t pick = free_idx;
    if (pick == HAUS_CONN_POOL_CAP) {
        if (lru_idx == HAUS_CONN_POOL_CAP) {
            cp->rejected++;
            return NULL;
        }
        pick = lru_idx;
        if (evicted_fd) *evicted_fd = cp->slots[pick].fd;
        cp->evictions++;
    }
    memset(&cp->slots[pick], 0, sizeof(cp->slots[pick]));
    cp->slots[pick].in_use = 1U;
    cp->slots[pick].critical_automation = critical ? 1U : 0U;
    cp->slots[pick].proto_tag = proto_tag;
    cp->slots[pick].device_id = device_id;
    cp->slots[pick].fd = -1;
    cp->slots[pick].last_used_mono_ms = now_mono_ms;
    return &cp->slots[pick];
}

// Capped exponential reconnect backoff (1s -> 2s -> 4s ... capped at max_ms).
typedef struct {
    uint32_t base_ms;
    uint32_t max_ms;
    uint8_t failures;
    uint64_t next_retry_mono_ms;
} haus_backoff_t;

static inline void haus_backoff_init(haus_backoff_t *b, uint32_t base_ms, uint32_t max_ms) {
    if (!b) return;
    b->base_ms = base_ms ? base_ms : 1000U;
    b->max_ms = max_ms >= b->base_ms ? max_ms : b->base_ms;
    b->failures = 0U;
    b->next_retry_mono_ms = 0ULL;
}

static inline void haus_backoff_reset(haus_backoff_t *b) {
    if (!b) return;
    b->failures = 0U;
    b->next_retry_mono_ms = 0ULL;
}

static inline uint32_t haus_backoff_record_failure(haus_backoff_t *b, uint64_t now_mono_ms) {
    if (!b) return 0U;
    uint32_t shift = b->failures < 16U ? b->failures : 16U;
    uint64_t wait = (uint64_t)b->base_ms << shift;
    if (wait > (uint64_t)b->max_ms) wait = b->max_ms;
    if (b->failures < 255U) b->failures++;
    b->next_retry_mono_ms = now_mono_ms + wait;
    return (uint32_t)wait;
}

static inline bool haus_backoff_ready(const haus_backoff_t *b, uint64_t now_mono_ms) {
    return b && now_mono_ms >= b->next_retry_mono_ms;
}

// Streaming bounded JSON primitive extractor (zero full-body buffering).
typedef struct {
    const char *key;
    size_t key_len;
    uint8_t state;
    size_t matched;
    bool in_quotes;
    bool escaped;
    char value[64];
    size_t value_len;
    size_t total_seen;
    size_t max_stream_bytes;
} haus_json_stream_t;

static inline void haus_json_stream_init(haus_json_stream_t *s, const char *key,
                                         size_t max_stream_bytes) {
    memset(s, 0, sizeof(*s));
    s->key = key;
    s->key_len = key ? strlen(key) : 0U;
    s->max_stream_bytes = max_stream_bytes ? max_stream_bytes : 32768U;
}

static inline void haus_json_stream_feed(haus_json_stream_t *s, const uint8_t *chunk, size_t len) {
    if (!s || !chunk || !s->key || s->key_len == 0U || s->state >= 4U) return;
    for (size_t i = 0; i < len && s->state < 4U; ++i) {
        if (++s->total_seen > s->max_stream_bytes) {
            s->state = 5U;
            return;
        }
        char ch = (char)chunk[i];
        switch (s->state) {
            case 0:
                if (ch == '"') {
                    s->state = 1U;
                    s->matched = 0U;
                }
                break;
            case 1:
                if (ch == '"') s->state = (s->matched == s->key_len) ? 2U : 0U;
                else if (s->matched < s->key_len && ch == s->key[s->matched]) s->matched++;
                else s->matched = s->key_len + 1U;
                break;
            case 2:
                if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') break;
                if (ch == ':') {
                    s->state = 3U;
                    s->value_len = 0U;
                    s->in_quotes = false;
                    s->escaped = false;
                } else s->state = 0U;
                break;
            case 3:
                if (s->value_len == 0U && !s->in_quotes &&
                    (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'))
                    break;
                if (s->value_len == 0U && !s->in_quotes && ch == '"') {
                    s->in_quotes = true;
                    break;
                }
                if (s->in_quotes) {
                    if (s->escaped) s->escaped = false;
                    else if (ch == '\\') {
                        s->escaped = true;
                        break;
                    } else if (ch == '"') {
                        s->value[s->value_len] = '\0';
                        s->state = 4U;
                        break;
                    }
                    if (s->value_len + 1U >= sizeof(s->value)) {
                        s->state = 5U;
                        break;
                    }
                    s->value[s->value_len++] = ch;
                } else {
                    if (ch == ',' || ch == '}' || ch == ']' || ch == ' ' || ch == '\r' ||
                        ch == '\n') {
                        s->value[s->value_len] = '\0';
                        s->state = s->value_len > 0U ? 4U : 5U;
                        break;
                    }
                    if (s->value_len + 1U >= sizeof(s->value)) {
                        s->state = 5U;
                        break;
                    }
                    s->value[s->value_len++] = ch;
                }
                break;
            default:
                break;
        }
    }
}

static inline bool haus_json_stream_found(const haus_json_stream_t *s) {
    return s && s->state == 4U;
}
