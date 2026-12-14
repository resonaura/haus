/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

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

static inline void haus_state_cache_init(haus_state_cache_t *c) {
    if (c) memset(c, 0, sizeof(*c));
}

static inline haus_ep_state_slot_t *haus_state_find_or_alloc(haus_state_cache_t *c,
                                                             uint32_t endpoint_id) {
    if (!c || endpoint_id == 0U) return NULL;
    size_t free_idx = HAUS_STATE_MAX_ENDPOINTS;
    for (size_t i = 0U; i < HAUS_STATE_MAX_ENDPOINTS; ++i) {
        if (c->slots[i].in_use && c->slots[i].endpoint_id == endpoint_id) return &c->slots[i];
        if (!c->slots[i].in_use && free_idx == HAUS_STATE_MAX_ENDPOINTS) free_idx = i;
    }
    if (free_idx == HAUS_STATE_MAX_ENDPOINTS) return NULL;
    memset(&c->slots[free_idx], 0, sizeof(c->slots[free_idx]));
    c->slots[free_idx].in_use = 1U;
    c->slots[free_idx].endpoint_id = endpoint_id;
    c->slots[free_idx].available = 1U;
    return &c->slots[free_idx];
}

// Updates a single numeric/boolean property in cache; sets dirty bit only on real change or edge event.
static inline bool haus_state_apply_field(haus_state_cache_t *c, uint32_t endpoint_id,
                                          uint8_t field_idx, int32_t value, bool is_edge_event,
                                          uint64_t source_ts_ms) {
    if (!c || field_idx >= HAUS_STATE_FIELDS_PER_EP) return false;
    haus_ep_state_slot_t *s = haus_state_find_or_alloc(c, endpoint_id);
    if (!s) return false;
    if (source_ts_ms > 0ULL && s->source_ts_ms > source_ts_ms) {
        c->rejected_stale++;
        return false;
    }
    if (!is_edge_event && s->rev > 0U && s->reported[field_idx] == value) {
        if (source_ts_ms > s->source_ts_ms) s->source_ts_ms = source_ts_ms;
        c->skipped_unchanged++;
        return false;
    }
    s->reported[field_idx] = value;
    s->dirty_mask |= (uint8_t)(1U << field_idx);
    if (is_edge_event) {
        s->edge_mask |= (uint8_t)(1U << field_idx);
        c->edge_events_preserved++;
    }
    s->source_ts_ms = source_ts_ms;
    s->rev++;
    c->home_revision++;
    return true;
}

static inline size_t encode_uvarint(uint8_t *out, size_t cap, uint32_t val) {
    size_t n = 0U;
    while (true) {
        if (n >= cap) return 0U;
        uint8_t byte = (uint8_t)(val & 0x7fU);
        val >>= 7U;
        if (val != 0U) byte |= 0x80U;
        out[n++] = byte;
        if (val == 0U) break;
    }
    return n;
}

static inline size_t decode_uvarint(const uint8_t *in, size_t len, uint32_t *out_val) {
    uint32_t res = 0U;
    uint8_t shift = 0U;
    for (size_t i = 0U; i < len && i < 5U; ++i) {
        uint8_t b = in[i];
        res |= (uint32_t)(b & 0x7fU) << shift;
        if ((b & 0x80U) == 0U) {
            *out_val = res;
            return i + 1U;
        }
        shift += 7U;
    }
    return 0U;
}

static inline uint32_t zigzag_encode(int32_t v) {
    return ((uint32_t)v << 1U) ^ (uint32_t)(v < 0 ? ~0U : 0U);
}

static inline int32_t zigzag_decode(uint32_t u) {
    return (int32_t)((u >> 1U) ^ (uint32_t)(-(int32_t)(u & 1U)));
}

// Encodes only endpoints with non-zero dirty_mask into a compact binary delta frame, clearing dirty bits.
static inline size_t haus_delta_encode(haus_state_cache_t *c, uint8_t *buf, size_t cap) {
    if (!c || !buf || cap < 6U) return 0U;
    uint32_t dirty_eps = 0U;
    for (size_t i = 0U; i < HAUS_STATE_MAX_ENDPOINTS; ++i) {
        if (c->slots[i].in_use && c->slots[i].dirty_mask != 0U) dirty_eps++;
    }
    if (dirty_eps == 0U) return 0U;

    size_t pos = 0U;
    buf[pos++] = HAUS_DELTA_MAGIC;
    buf[pos++] = HAUS_DELTA_VERSION;
    size_t w = encode_uvarint(buf + pos, cap - pos, c->home_revision);
    if (!w) return 0U;
    pos += w;
    w = encode_uvarint(buf + pos, cap - pos, dirty_eps);
    if (!w) return 0U;
    pos += w;

    for (size_t i = 0U; i < HAUS_STATE_MAX_ENDPOINTS; ++i) {
        haus_ep_state_slot_t *s = &c->slots[i];
        if (!s->in_use || s->dirty_mask == 0U) continue;
        w = encode_uvarint(buf + pos, cap - pos, s->endpoint_id);
        if (!w) return 0U;
        pos += w;
        w = encode_uvarint(buf + pos, cap - pos, s->rev);
        if (!w) return 0U;
        pos += w;
        if (pos >= cap) return 0U;
        buf[pos++] = s->dirty_mask;
        for (uint8_t f = 0U; f < HAUS_STATE_FIELDS_PER_EP; ++f) {
            if ((s->dirty_mask & (1U << f)) == 0U) continue;
            w = encode_uvarint(buf + pos, cap - pos, zigzag_encode(s->reported[f]));
            if (!w) return 0U;
            pos += w;
        }
        s->dirty_mask = 0U;
        s->edge_mask = 0U;
    }
    c->delta_packets_emitted++;
    return pos;
}

// Bounds-checked decoder safe for malformed/truncated/adversarial inputs.
static inline bool haus_delta_decode(const uint8_t *buf, size_t len, uint32_t *out_home_rev,
                                     haus_decoded_delta_ep_t *out_eps, size_t max_eps,
                                     size_t *out_ep_count) {
    if (!buf || len < 4U || !out_home_rev || !out_eps || !out_ep_count) return false;
    if (buf[0] != HAUS_DELTA_MAGIC || buf[1] != HAUS_DELTA_VERSION) return false;
    size_t pos = 2U;
    uint32_t count = 0U;
    size_t r = decode_uvarint(buf + pos, len - pos, out_home_rev);
    if (!r) return false;
    pos += r;
    r = decode_uvarint(buf + pos, len - pos, &count);
    if (!r || count > max_eps) return false;
    pos += r;

    for (size_t i = 0U; i < count; ++i) {
        haus_decoded_delta_ep_t *ep = &out_eps[i];
        memset(ep, 0, sizeof(*ep));
        r = decode_uvarint(buf + pos, len - pos, &ep->endpoint_id);
        if (!r || ep->endpoint_id == 0U) return false;
        pos += r;
        r = decode_uvarint(buf + pos, len - pos, &ep->ep_rev);
        if (!r) return false;
        pos += r;
        if (pos >= len) return false;
        ep->changed_mask = buf[pos++];
        for (uint8_t f = 0U; f < HAUS_STATE_FIELDS_PER_EP; ++f) {
            if ((ep->changed_mask & (1U << f)) == 0U) continue;
            uint32_t zz = 0U;
            r = decode_uvarint(buf + pos, len - pos, &zz);
            if (!r) return false;
            pos += r;
            ep->values[f] = zigzag_decode(zz);
        }
    }
    *out_ep_count = count;
    return pos == len;
}

#ifdef __cplusplus
}
#endif
