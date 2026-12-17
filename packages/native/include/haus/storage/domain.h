/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded persistent domain store (C ABI): log-structured, sector-aligned, HMAC-SHA256
 * authenticated and optionally ChaCha20-Poly1305 encrypted KV/record store for Haus Nano and
 * Mini. Persists Hub identity, Wi-Fi config, devices, endpoints, integrations, credentials,
 * rooms, groups, scenes, automations, schedules, users, sessions, Matter/HomeKit metadata,
 * cluster state, sync cursors, preferences, and OTA state without holding a monolithic JSON
 * snapshot in RAM.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/crypto/sha256.h"
#include "haus/crypto/trust.h"
#include "haus/storage/snapshot.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_DOMAIN_MAGIC 0x48524543U      /* "HREC" */
#define HAUS_DOMAIN_COMMIT 0x48454E44U     /* "HEND" */
#define HAUS_DOMAIN_BACKUP_MAGIC 0x4844424BU /* "HDBK" */
#define HAUS_DOMAIN_SCHEMA_VERSION 2U
#define HAUS_DOMAIN_MAX_KEY 48U
#define HAUS_DOMAIN_MAX_VAL 1024U
#define HAUS_DOMAIN_HEADER_BYTES 24U
#define HAUS_DOMAIN_TRAILER_BYTES 36U /* 32B HMAC-SHA256 + 4B commit magic */
#define HAUS_DOMAIN_SALT_BYTES 16U    /* per-record CSPRNG HKDF salt */
#define HAUS_DOMAIN_AEAD_OVERHEAD 32U /* 16B CSPRNG salt + 16B Poly1305 tag */

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
#define HAUS_DOMAIN_INDEX_CAP 128U
#else
#define HAUS_DOMAIN_INDEX_CAP 512U
#endif

typedef enum {
    HAUS_REC_NONE = 0,
    HAUS_REC_HUB_IDENTITY = 1,
    HAUS_REC_WIFI_CONFIG = 2,
    HAUS_REC_DEVICE = 3,
    HAUS_REC_ENDPOINT = 4,
    HAUS_REC_INTEGRATION = 5,
    HAUS_REC_CREDENTIAL = 6,
    HAUS_REC_ROOM = 7,
    HAUS_REC_GROUP = 8,
    HAUS_REC_SCENE = 9,
    HAUS_REC_AUTOMATION = 10,
    HAUS_REC_SCHEDULE = 11,
    HAUS_REC_CLIENT_USER = 12,
    HAUS_REC_SESSION = 13,
    HAUS_REC_HAP_IDENTITY = 14,
    HAUS_REC_HAP_PEER = 15,
    HAUS_REC_MATTER_FABRIC = 16,
    HAUS_REC_CLUSTER_CONFIG = 17,
    HAUS_REC_SYNC_CURSOR = 18,
    HAUS_REC_PREFERENCES = 19,
    HAUS_REC_OTA_STATE = 20,
    HAUS_REC_ACTION = 21,
} haus_record_kind_t;

typedef struct {
    void *ctx;
    uint32_t sector_size;  /* typically 4096 */
    uint32_t sector_count; /* at least 3 (2 active + 1 compaction spare) */
    bool (*read)(void *ctx, uint32_t offset, uint8_t *dst, size_t len);
    bool (*write)(void *ctx, uint32_t offset, const uint8_t *src, size_t len);
    bool (*erase_sector)(void *ctx, uint32_t sector_idx);
} haus_block_flash_ops_t;

typedef struct {
    uint8_t kind;
    uint8_t flags; /* bit0: tombstone, bit1: encrypted, bit2: prod_domain */
    uint16_t val_len;
    uint32_t key_hash;
    uint32_t flash_offset;
    uint64_t seq;
} haus_domain_index_entry_t;

typedef struct {
    uint64_t flash_erases;
    uint64_t flash_writes;
    uint64_t logical_bytes;
    uint64_t raw_bytes;
    uint32_t compactions;
    uint32_t corrupt_skipped;
    uint32_t live_entries;
    uint32_t tombstones;
} haus_domain_stats_t;

typedef struct {
    haus_block_flash_ops_t flash;
    haus_trust_domain_t domain;
    uint8_t auth_key[HAUS_TRUST_KEY_BYTES];
    uint8_t enc_key[HAUS_TRUST_KEY_BYTES];
    uint16_t schema_version;
    bool mounted;
    uint32_t write_sector;
    uint32_t write_offset;
    uint32_t head_sector; /* oldest sector containing active log data */
    uint64_t next_seq;
    uint64_t floor_seq;
    uint32_t index_count;
    haus_domain_index_entry_t index[HAUS_DOMAIN_INDEX_CAP];
    haus_domain_stats_t stats;
} haus_domain_store_t;

typedef bool (*haus_domain_scan_fn)(void *ctx, haus_record_kind_t kind, const char *key,
                                    uint64_t seq, bool tombstone, const uint8_t *val,
                                    size_t val_len);

haus_store_err_t haus_domain_mount(haus_domain_store_t *store, haus_block_flash_ops_t flash,
                                   haus_trust_domain_t domain,
                                   const uint8_t master_key[HAUS_TRUST_KEY_BYTES]);

haus_store_err_t haus_domain_put(haus_domain_store_t *store, haus_record_kind_t kind,
                                 const char *key, const uint8_t *val, size_t val_len,
                                 bool encrypt, uint64_t *out_seq);

haus_store_err_t haus_domain_delete(haus_domain_store_t *store, haus_record_kind_t kind,
                                    const char *key, uint64_t *out_seq);

haus_store_err_t haus_domain_get(const haus_domain_store_t *store, haus_record_kind_t kind,
                                 const char *key, uint8_t *out_val, size_t out_cap,
                                 size_t *out_len, uint64_t *out_seq);

/** Scans live records of `kind` (HAUS_REC_NONE = all kinds); stops early if callback returns false. */
haus_store_err_t haus_domain_scan(const haus_domain_store_t *store, haus_record_kind_t kind,
                                  haus_domain_scan_fn fn, void *ctx);

/** Scans changes with `seq > since_seq` (including tombstones) for `/api/sync/changes`. */
haus_store_err_t haus_domain_changes(const haus_domain_store_t *store, uint64_t since_seq,
                                     haus_domain_scan_fn fn, void *ctx);

/** Forces log compaction to reclaim obsolete records and tombstones without losing live data. */
haus_store_err_t haus_domain_compact(haus_domain_store_t *store);

/** Authenticated export of all live records into `out_buf` (sets `out_total`). */
haus_store_err_t haus_domain_backup(const haus_domain_store_t *store, uint8_t *out_buf,
                                    size_t out_cap, size_t *out_total);

/** Verifies HMAC and restores all records from `backup` atomically into `store`. */
haus_store_err_t haus_domain_restore(haus_domain_store_t *store, const uint8_t *backup,
                                     size_t backup_len);

#ifdef __cplusplus
}
#endif
