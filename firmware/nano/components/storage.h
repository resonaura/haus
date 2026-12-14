/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "sha256.h"

#define HAUS_SNAPSHOT_MAGIC 0x48534E50U  // "HSNP"
#define HAUS_SNAPSHOT_COMMIT 0x434F4D54U // "COMT"
#define HAUS_BACKUP_MAGIC 0x48424B50U    // "HBKP"
#define HAUS_SNAPSHOT_MAX_PAYLOAD 4096U
#define HAUS_SNAPSHOT_SLOT_SIZE 4608U
#define HAUS_SNAPSHOT_CHUNK_BYTES 128U
#define HAUS_DIAG_RING_CAP 64U
#define HAUS_WEAR_WINDOW_MS (3600ULL * 1000ULL)
#define HAUS_WEAR_RING_MAX 64U
#define HAUS_TRUST_KEY_BYTES 32U

typedef enum {
    HAUS_DOMAIN_DEV = 1,
    HAUS_DOMAIN_PROD = 2,
} haus_trust_domain_t;

typedef enum {
    HAUS_STORE_OK = 0,
    HAUS_STORE_ERR_ARG = -1,
    HAUS_STORE_ERR_IO = -2,
    HAUS_STORE_ERR_CORRUPT = -3,
    HAUS_STORE_ERR_SCHEMA = -4,
    HAUS_STORE_ERR_WEAR_LIMIT = -5,
    HAUS_STORE_ERR_NOT_FOUND = -6,
    HAUS_STORE_ERR_SPACE = -7,
    HAUS_STORE_ERR_AUTH = -8,
} haus_store_err_t;

typedef struct {
    bool nvs_encryption_compiled;
    bool dev_only_plaintext;
} haus_nvs_posture_t;

static inline haus_nvs_posture_t haus_nvs_posture(void) {
    haus_nvs_posture_t p;
#if defined(CONFIG_NVS_ENCRYPTION) && CONFIG_NVS_ENCRYPTION
    p.nvs_encryption_compiled = true;
    p.dev_only_plaintext = false;
#else
    p.nvs_encryption_compiled = false;
    p.dev_only_plaintext = true;
#endif
    return p;
}

typedef struct {
    uint64_t mono_ms;
    uint16_t code;
    uint16_t subsystem;
    int32_t detail;
} haus_diag_entry_t;

typedef struct {
    haus_diag_entry_t entries[HAUS_DIAG_RING_CAP];
    uint32_t head;
    uint32_t count;
    uint64_t total_logged;
    uint64_t dropped_overwritten;
} haus_diag_ring_t;

static inline void haus_diag_init(haus_diag_ring_t *ring) {
    if (!ring) return;
    memset(ring, 0, sizeof(*ring));
}

static inline void haus_diag_record(haus_diag_ring_t *ring, uint64_t mono_ms, uint16_t subsystem,
                                    uint16_t code, int32_t detail) {
    if (!ring) return;
    ring->entries[ring->head].mono_ms = mono_ms;
    ring->entries[ring->head].subsystem = subsystem;
    ring->entries[ring->head].code = code;
    ring->entries[ring->head].detail = detail;
    ring->head = (ring->head + 1U) % HAUS_DIAG_RING_CAP;
    if (ring->count < HAUS_DIAG_RING_CAP) ring->count++;
    else ring->dropped_overwritten++;
    ring->total_logged++;
}

static inline bool haus_diag_get_oldest(const haus_diag_ring_t *ring, uint32_t index,
                                        haus_diag_entry_t *out) {
    if (!ring || !out || index >= ring->count) return false;
    uint32_t start = (ring->head + HAUS_DIAG_RING_CAP - ring->count) % HAUS_DIAG_RING_CAP;
    *out = ring->entries[(start + index) % HAUS_DIAG_RING_CAP];
    return true;
}

typedef struct {
    void *ctx;
    bool (*read)(void *ctx, uint8_t slot, uint32_t offset, uint8_t *dst, size_t len);
    bool (*write)(void *ctx, uint8_t slot, uint32_t offset, const uint8_t *src, size_t len);
    bool (*erase)(void *ctx, uint8_t slot);
} haus_flash_ops_t;

// Authenticated snapshot header: HMAC-SHA256 bound to trust domain + metadata + payload.
typedef struct {
    uint32_t magic;
    uint16_t schema_version;
    uint16_t flags; // bit0: nvs_enc, bit1: prod_domain, bit2: hmac_authenticated
    uint64_t generation;
    uint32_t payload_len;
    uint8_t mac[HAUS_SHA256_BYTES];
} haus_snapshot_header_t;

typedef struct {
    uint32_t commit_magic;
    uint32_t generation_lo;
} haus_snapshot_trailer_t;

typedef struct {
    haus_flash_ops_t flash;
    haus_trust_domain_t domain;
    uint8_t mac_key[HAUS_TRUST_KEY_BYTES];
    uint16_t min_schema;
    uint16_t max_schema;
    uint64_t min_commit_interval_ms;
    uint32_t max_commits_per_hour;
    bool mounted;
    uint8_t active_slot;
    uint16_t active_schema;
    uint64_t active_generation;
    uint32_t active_len;
    uint8_t active_mac[HAUS_SHA256_BYTES];
    uint64_t last_commit_mono_ms;
    bool has_committed_since_boot;
    uint64_t commit_times_ms[HAUS_WEAR_RING_MAX];
    uint32_t commit_ring_head;
    uint32_t commit_ring_count;
    // Flash wear and write amplification telemetry.
    uint64_t flash_erases;
    uint64_t flash_writes;
    uint64_t logical_bytes_written;
    uint64_t raw_bytes_written;
} haus_snapshot_store_t;

static inline bool haus_key_nonzero(const uint8_t key[HAUS_TRUST_KEY_BYTES]) {
    uint8_t acc = 0U;
    for (size_t i = 0; i < HAUS_TRUST_KEY_BYTES; ++i) acc |= key[i];
    return acc != 0U;
}

static inline void haus_dev_default_state_key(uint8_t out[HAUS_TRUST_KEY_BYTES]) {
    static const uint8_t dev_label[] = "haus.dev.state.mac.key.v1.not-for-prod";
    haus_sha256(dev_label, sizeof(dev_label) - 1U, out);
}

static inline void haus_snapshot_mac_meta(haus_hmac_sha256_ctx_t *ctx, haus_trust_domain_t domain,
                                          const haus_snapshot_header_t *hdr) {
    static const uint8_t tag[14] = "haus.state.v2";
    uint8_t dom = (uint8_t)domain;
    uint8_t meta[20];
    meta[0] = (uint8_t)(hdr->magic & 0xffU);
    meta[1] = (uint8_t)((hdr->magic >> 8) & 0xffU);
    meta[2] = (uint8_t)((hdr->magic >> 16) & 0xffU);
    meta[3] = (uint8_t)((hdr->magic >> 24) & 0xffU);
    meta[4] = (uint8_t)(hdr->schema_version & 0xffU);
    meta[5] = (uint8_t)((hdr->schema_version >> 8) & 0xffU);
    meta[6] = (uint8_t)(hdr->flags & 0xffU);
    meta[7] = (uint8_t)((hdr->flags >> 8) & 0xffU);
    for (unsigned i = 0; i < 8U; ++i) {
        meta[8U + i] = (uint8_t)((hdr->generation >> (i * 8U)) & 0xffU);
    }
    meta[16] = (uint8_t)(hdr->payload_len & 0xffU);
    meta[17] = (uint8_t)((hdr->payload_len >> 8) & 0xffU);
    meta[18] = (uint8_t)((hdr->payload_len >> 16) & 0xffU);
    meta[19] = (uint8_t)((hdr->payload_len >> 24) & 0xffU);
    haus_hmac_sha256_update(ctx, tag, sizeof(tag));
    haus_hmac_sha256_update(ctx, &dom, 1U);
    haus_hmac_sha256_update(ctx, meta, sizeof(meta));
}

static inline void haus_snapshot_compute_mac(const haus_snapshot_store_t *store,
                                             const haus_snapshot_header_t *hdr,
                                             const uint8_t *payload,
                                             uint8_t out[HAUS_SHA256_BYTES]) {
    haus_hmac_sha256_ctx_t ctx;
    haus_hmac_sha256_init(&ctx, store->mac_key, sizeof(store->mac_key));
    haus_snapshot_mac_meta(&ctx, store->domain, hdr);
    if (payload && hdr->payload_len > 0U) haus_hmac_sha256_update(&ctx, payload, hdr->payload_len);
    haus_hmac_sha256_final(&ctx, out);
}

// Streaming HMAC-SHA256 slot verification (128 B stack chunk; constant-time MAC check).
static inline bool haus_snapshot_verify_slot(const haus_snapshot_store_t *store, uint8_t slot,
                                             haus_snapshot_header_t *hdr, uint8_t *payload_buf,
                                             size_t payload_cap) {
    if (!store || slot > 1U || !hdr) return false;
    if (!store->flash.read(store->flash.ctx, slot, 0, (uint8_t *)hdr, sizeof(*hdr))) return false;
    if (hdr->magic != HAUS_SNAPSHOT_MAGIC) return false;
    if ((hdr->flags & 4U) == 0U) return false; // Reject unauthenticated legacy/bare-SHA snapshots.
    bool expect_prod = (store->domain == HAUS_DOMAIN_PROD);
    if (((hdr->flags & 2U) != 0U) != expect_prod) return false;
    if (hdr->schema_version < store->min_schema || hdr->schema_version > store->max_schema)
        return false;
    if (hdr->generation == 0 || hdr->payload_len > HAUS_SNAPSHOT_MAX_PAYLOAD) return false;
    if (payload_buf && hdr->payload_len > payload_cap) return false;

    uint32_t payload_off = (uint32_t)sizeof(*hdr);
    uint32_t trailer_off = payload_off + hdr->payload_len;
    if (trailer_off + (uint32_t)sizeof(haus_snapshot_trailer_t) > HAUS_SNAPSHOT_SLOT_SIZE)
        return false;

    haus_snapshot_trailer_t trailer;
    if (!store->flash.read(store->flash.ctx, slot, trailer_off, (uint8_t *)&trailer,
                           sizeof(trailer)))
        return false;
    if (trailer.commit_magic != HAUS_SNAPSHOT_COMMIT ||
        trailer.generation_lo != (uint32_t)(hdr->generation & 0xffffffffULL))
        return false;

    haus_hmac_sha256_ctx_t ctx;
    haus_hmac_sha256_init(&ctx, store->mac_key, sizeof(store->mac_key));
    haus_snapshot_mac_meta(&ctx, store->domain, hdr);
    uint8_t chunk[HAUS_SNAPSHOT_CHUNK_BYTES];
    uint32_t pos = 0;
    while (pos < hdr->payload_len) {
        size_t take = hdr->payload_len - pos;
        if (take > sizeof(chunk)) take = sizeof(chunk);
        if (!store->flash.read(store->flash.ctx, slot, payload_off + pos, chunk, take)) {
            haus_zeroize(&ctx, sizeof(ctx));
            return false;
        }
        haus_hmac_sha256_update(&ctx, chunk, take);
        if (payload_buf) memcpy(payload_buf + pos, chunk, take);
        pos += (uint32_t)take;
    }
    uint8_t expected[HAUS_SHA256_BYTES];
    haus_hmac_sha256_final(&ctx, expected);
    bool ok = haus_ct_eq(expected, hdr->mac, HAUS_SHA256_BYTES) != 0;
    haus_zeroize(expected, sizeof(expected));
    if (!ok && payload_buf && hdr->payload_len > 0U) haus_zeroize(payload_buf, hdr->payload_len);
    return ok;
}

static inline haus_store_err_t haus_snapshot_init_keyed(
    haus_snapshot_store_t *store, haus_flash_ops_t flash, uint16_t min_schema, uint16_t max_schema,
    uint64_t min_commit_interval_ms, uint32_t max_commits_per_hour, haus_trust_domain_t domain,
    const uint8_t mac_key[HAUS_TRUST_KEY_BYTES]) {
    if (!store || !flash.read || !flash.write || !flash.erase || min_schema == 0 ||
        max_schema < min_schema || !mac_key)
        return HAUS_STORE_ERR_ARG;
    if (domain != HAUS_DOMAIN_DEV && domain != HAUS_DOMAIN_PROD) return HAUS_STORE_ERR_ARG;
    if (!haus_key_nonzero(mac_key)) return HAUS_STORE_ERR_AUTH;
    if (max_commits_per_hour == 0 || max_commits_per_hour > HAUS_WEAR_RING_MAX)
        return HAUS_STORE_ERR_ARG;
    memset(store, 0, sizeof(*store));
    store->flash = flash;
    store->domain = domain;
    memcpy(store->mac_key, mac_key, HAUS_TRUST_KEY_BYTES);
    store->min_schema = min_schema;
    store->max_schema = max_schema;
    store->min_commit_interval_ms = min_commit_interval_ms;
    store->max_commits_per_hour = max_commits_per_hour;

    haus_snapshot_header_t h0, h1;
    bool ok0 = haus_snapshot_verify_slot(store, 0, &h0, NULL, 0);
    bool ok1 = haus_snapshot_verify_slot(store, 1, &h1, NULL, 0);
    if (ok0 && (!ok1 || h0.generation >= h1.generation)) {
        store->mounted = true;
        store->active_slot = 0;
        store->active_schema = h0.schema_version;
        store->active_generation = h0.generation;
        store->active_len = h0.payload_len;
        memcpy(store->active_mac, h0.mac, HAUS_SHA256_BYTES);
    } else if (ok1) {
        store->mounted = true;
        store->active_slot = 1;
        store->active_schema = h1.schema_version;
        store->active_generation = h1.generation;
        store->active_len = h1.payload_len;
        memcpy(store->active_mac, h1.mac, HAUS_SHA256_BYTES);
    }
    return HAUS_STORE_OK;
}

static inline haus_store_err_t haus_snapshot_init(haus_snapshot_store_t *store,
                                                  haus_flash_ops_t flash, uint16_t min_schema,
                                                  uint16_t max_schema,
                                                  uint64_t min_commit_interval_ms,
                                                  uint32_t max_commits_per_hour) {
    uint8_t dev_key[HAUS_TRUST_KEY_BYTES];
    haus_dev_default_state_key(dev_key);
    haus_store_err_t err =
        haus_snapshot_init_keyed(store, flash, min_schema, max_schema, min_commit_interval_ms,
                                 max_commits_per_hour, HAUS_DOMAIN_DEV, dev_key);
    haus_zeroize(dev_key, sizeof(dev_key));
    return err;
}

static inline bool haus_snapshot_wear_allows(const haus_snapshot_store_t *store, uint64_t mono_ms) {
    if (store->has_committed_since_boot) {
        if (mono_ms < store->last_commit_mono_ms) return false;
        if ((mono_ms - store->last_commit_mono_ms) < store->min_commit_interval_ms) return false;
    }
    uint32_t recent = 0;
    for (uint32_t i = 0; i < store->commit_ring_count; ++i) {
        uint64_t t = store->commit_times_ms[i];
        if (mono_ms >= t && (mono_ms - t) < HAUS_WEAR_WINDOW_MS) recent++;
    }
    return recent < store->max_commits_per_hour;
}

static inline haus_store_err_t haus_snapshot_commit(haus_snapshot_store_t *store, uint64_t mono_ms,
                                                    uint16_t schema_version, const uint8_t *payload,
                                                    uint32_t payload_len) {
    if (!store || (!payload && payload_len > 0U) || payload_len > HAUS_SNAPSHOT_MAX_PAYLOAD)
        return HAUS_STORE_ERR_ARG;
    if (schema_version < store->min_schema || schema_version > store->max_schema)
        return HAUS_STORE_ERR_SCHEMA;
    if (!haus_snapshot_wear_allows(store, mono_ms)) return HAUS_STORE_ERR_WEAR_LIMIT;

    uint8_t next_slot = store->mounted ? (uint8_t)(1U - store->active_slot) : 0U;
    uint64_t next_gen = store->active_generation + 1ULL;

    haus_snapshot_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic = HAUS_SNAPSHOT_MAGIC;
    hdr.schema_version = schema_version;
    hdr.flags = (uint16_t)((haus_nvs_posture().nvs_encryption_compiled ? 1U : 0U) |
                           (store->domain == HAUS_DOMAIN_PROD ? 2U : 0U) | 4U);
    hdr.generation = next_gen;
    hdr.payload_len = payload_len;
    haus_snapshot_compute_mac(store, &hdr, payload, hdr.mac);

    if (!store->flash.erase(store->flash.ctx, next_slot)) return HAUS_STORE_ERR_IO;
    store->flash_erases++;
    if (!store->flash.write(store->flash.ctx, next_slot, 0, (const uint8_t *)&hdr, sizeof(hdr)))
        return HAUS_STORE_ERR_IO;
    store->flash_writes++;
    uint32_t payload_off = (uint32_t)sizeof(hdr);
    if (payload_len > 0U) {
        if (!store->flash.write(store->flash.ctx, next_slot, payload_off, payload, payload_len))
            return HAUS_STORE_ERR_IO;
        store->flash_writes++;
    }
    haus_snapshot_trailer_t trailer;
    trailer.commit_magic = HAUS_SNAPSHOT_COMMIT;
    trailer.generation_lo = (uint32_t)(next_gen & 0xffffffffULL);
    if (!store->flash.write(store->flash.ctx, next_slot, payload_off + payload_len,
                            (const uint8_t *)&trailer, sizeof(trailer)))
        return HAUS_STORE_ERR_IO;
    store->flash_writes++;
    store->logical_bytes_written += payload_len;
    store->raw_bytes_written += (uint64_t)sizeof(hdr) + payload_len + (uint64_t)sizeof(trailer);

    haus_snapshot_header_t verify_hdr;
    if (!haus_snapshot_verify_slot(store, next_slot, &verify_hdr, NULL, 0) ||
        verify_hdr.generation != next_gen)
        return HAUS_STORE_ERR_CORRUPT;

    store->mounted = true;
    store->active_slot = next_slot;
    store->active_schema = schema_version;
    store->active_generation = next_gen;
    store->active_len = payload_len;
    memcpy(store->active_mac, hdr.mac, HAUS_SHA256_BYTES);
    store->last_commit_mono_ms = mono_ms;
    store->has_committed_since_boot = true;
    store->commit_times_ms[store->commit_ring_head] = mono_ms;
    store->commit_ring_head = (store->commit_ring_head + 1U) % HAUS_WEAR_RING_MAX;
    if (store->commit_ring_count < HAUS_WEAR_RING_MAX) store->commit_ring_count++;
    return HAUS_STORE_OK;
}

static inline haus_store_err_t haus_snapshot_load(const haus_snapshot_store_t *store,
                                                  uint16_t *out_schema, uint8_t *out_buf,
                                                  size_t out_cap, uint32_t *out_len) {
    if (!store || !out_buf || !out_len) return HAUS_STORE_ERR_ARG;
    if (!store->mounted) return HAUS_STORE_ERR_NOT_FOUND;
    haus_snapshot_header_t hdr;
    if (!haus_snapshot_verify_slot(store, store->active_slot, &hdr, out_buf, out_cap))
        return HAUS_STORE_ERR_CORRUPT;
    if (out_schema) *out_schema = hdr.schema_version;
    *out_len = hdr.payload_len;
    return HAUS_STORE_OK;
}

// Authenticated backup envelope: magic(4) + schema(2) + domain(2) + len(4) + hmac_sha256(32) + data.
#define HAUS_BACKUP_HEADER_BYTES 44U

static inline haus_store_err_t haus_snapshot_export(const haus_snapshot_store_t *store,
                                                    uint8_t *out_buf, size_t out_cap,
                                                    size_t *out_total) {
    if (!store || !out_buf || !out_total) return HAUS_STORE_ERR_ARG;
    if (!store->mounted) return HAUS_STORE_ERR_NOT_FOUND;
    if (out_cap < HAUS_BACKUP_HEADER_BYTES + (size_t)store->active_len) return HAUS_STORE_ERR_SPACE;

    uint16_t schema = 0;
    uint32_t len = 0;
    haus_store_err_t err = haus_snapshot_load(store, &schema, out_buf + HAUS_BACKUP_HEADER_BYTES,
                                              out_cap - HAUS_BACKUP_HEADER_BYTES, &len);
    if (err != HAUS_STORE_OK) return err;

    uint32_t magic = HAUS_BACKUP_MAGIC;
    memcpy(out_buf, &magic, 4U);
    out_buf[4] = (uint8_t)(schema & 0xffU);
    out_buf[5] = (uint8_t)((schema >> 8) & 0xffU);
    out_buf[6] = (uint8_t)store->domain;
    out_buf[7] = 1U; // Authenticated MAC envelope version.
    out_buf[8] = (uint8_t)(len & 0xffU);
    out_buf[9] = (uint8_t)((len >> 8) & 0xffU);
    out_buf[10] = (uint8_t)((len >> 16) & 0xffU);
    out_buf[11] = (uint8_t)((len >> 24) & 0xffU);

    uint8_t mac[HAUS_SHA256_BYTES];
    haus_hmac_sha256_ctx_t ctx;
    haus_hmac_sha256_init(&ctx, store->mac_key, sizeof(store->mac_key));
    static const uint8_t tag[15] = "haus.backup.v2";
    haus_hmac_sha256_update(&ctx, tag, sizeof(tag));
    haus_hmac_sha256_update(&ctx, out_buf, 12U);
    haus_hmac_sha256_update(&ctx, out_buf + HAUS_BACKUP_HEADER_BYTES, len);
    haus_hmac_sha256_final(&ctx, mac);
    memcpy(out_buf + 12U, mac, HAUS_SHA256_BYTES);
    haus_zeroize(mac, sizeof(mac));
    *out_total = HAUS_BACKUP_HEADER_BYTES + (size_t)len;
    return HAUS_STORE_OK;
}

static inline haus_store_err_t haus_snapshot_import(haus_snapshot_store_t *store, uint64_t mono_ms,
                                                    const uint8_t *backup, size_t backup_len) {
    if (!store || !backup || backup_len < HAUS_BACKUP_HEADER_BYTES) return HAUS_STORE_ERR_CORRUPT;
    uint32_t magic = 0;
    memcpy(&magic, backup, 4U);
    if (magic != HAUS_BACKUP_MAGIC) return HAUS_STORE_ERR_CORRUPT;
    if (backup[6] != (uint8_t)store->domain || backup[7] != 1U) return HAUS_STORE_ERR_AUTH;
    uint16_t schema = (uint16_t)backup[4] | ((uint16_t)backup[5] << 8);
    if (schema < store->min_schema || schema > store->max_schema) return HAUS_STORE_ERR_SCHEMA;
    uint32_t len = (uint32_t)backup[8] | ((uint32_t)backup[9] << 8) | ((uint32_t)backup[10] << 16) |
                   ((uint32_t)backup[11] << 24);
    if (len > HAUS_SNAPSHOT_MAX_PAYLOAD || backup_len != HAUS_BACKUP_HEADER_BYTES + (size_t)len)
        return HAUS_STORE_ERR_CORRUPT;
    uint8_t expected[HAUS_SHA256_BYTES];
    haus_hmac_sha256_ctx_t ctx;
    haus_hmac_sha256_init(&ctx, store->mac_key, sizeof(store->mac_key));
    static const uint8_t tag[15] = "haus.backup.v2";
    haus_hmac_sha256_update(&ctx, tag, sizeof(tag));
    haus_hmac_sha256_update(&ctx, backup, 12U);
    haus_hmac_sha256_update(&ctx, backup + HAUS_BACKUP_HEADER_BYTES, len);
    haus_hmac_sha256_final(&ctx, expected);
    bool ok = haus_ct_eq(expected, backup + 12U, HAUS_SHA256_BYTES) != 0;
    haus_zeroize(expected, sizeof(expected));
    if (!ok) return HAUS_STORE_ERR_AUTH;
    return haus_snapshot_commit(store, mono_ms, schema, backup + HAUS_BACKUP_HEADER_BYTES, len);
}
