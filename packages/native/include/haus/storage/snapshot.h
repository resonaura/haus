/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the authenticated snapshot store (haus/storage/snapshot.hpp): two flash slots written
 * alternately, each a header with an HMAC-SHA256 bound to the trust domain, the metadata and the
 * payload, then the payload, then a commit trailer. Commits are rate-limited against flash wear.
 * Backups are an authenticated envelope that can be imported into a store with the same key.
 *
 * On flash, integers are little-endian and the header occupies 56 bytes, the in-memory layout
 * of haus_snapshot_header_t on every Haus target, with its 4 padding bytes written as zero.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/crypto/sha256.h"
#include "haus/crypto/trust.h"
#include "haus/target.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_SNAPSHOT_MAGIC 0x48534E50U  /* "HSNP" */
#define HAUS_SNAPSHOT_COMMIT 0x434F4D54U /* "COMT" */
#define HAUS_BACKUP_MAGIC 0x48424B50U    /* "HBKP" */
#define HAUS_SNAPSHOT_MAX_PAYLOAD 4096U
#define HAUS_SNAPSHOT_SLOT_SIZE 4608U
#define HAUS_SNAPSHOT_CHUNK_BYTES 128U
#define HAUS_WEAR_WINDOW_MS (3600ULL * 1000ULL)
#define HAUS_WEAR_RING_MAX 64U
/* Backup envelope: magic(4) schema(2) domain(1) version(1) len(4) hmac(32), then the data. */
#define HAUS_BACKUP_HEADER_BYTES 44U

/* Whether NVS encryption is compiled in (sdkconfig); every unit must agree, layout.ts checks. */
#if defined(CONFIG_NVS_ENCRYPTION) && CONFIG_NVS_ENCRYPTION
#define HAUS_NVS_ENCRYPTION 1
#else
#define HAUS_NVS_ENCRYPTION 0
#endif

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

typedef struct {
    void *ctx;
    bool (*read)(void *ctx, uint8_t slot, uint32_t offset, uint8_t *dst, size_t len);
    bool (*write)(void *ctx, uint8_t slot, uint32_t offset, const uint8_t *src, size_t len);
    bool (*erase)(void *ctx, uint8_t slot);
} haus_flash_ops_t;

typedef struct {
    uint32_t magic;
    uint16_t schema_version;
    uint16_t flags; /* bit0: nvs_enc, bit1: prod_domain, bit2: hmac_authenticated */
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
    /* Flash wear and write amplification telemetry. */
    uint64_t flash_erases;
    uint64_t flash_writes;
    uint64_t logical_bytes_written;
    uint64_t raw_bytes_written;
} haus_snapshot_store_t;

haus_nvs_posture_t haus_nvs_posture(void);
bool haus_key_nonzero(const uint8_t key[HAUS_TRUST_KEY_BYTES]);
/* The public development key: authenticates against corruption, not against an attacker. */
void haus_dev_default_state_key(uint8_t out[HAUS_TRUST_KEY_BYTES]);

void haus_snapshot_mac_meta(haus_hmac_sha256_ctx_t *ctx, haus_trust_domain_t domain,
                            const haus_snapshot_header_t *hdr);
void haus_snapshot_compute_mac(const haus_snapshot_store_t *store, const haus_snapshot_header_t *hdr,
                               const uint8_t *payload, uint8_t out[HAUS_SHA256_BYTES]);
/* Reads and authenticates one slot; copies the payload when payload_buf is given. On failure the
 * buffer holds no payload bytes: whatever was copied is zeroized. */
bool haus_snapshot_verify_slot(const haus_snapshot_store_t *store, uint8_t slot,
                               haus_snapshot_header_t *hdr, uint8_t *payload_buf, size_t payload_cap);

haus_store_err_t haus_snapshot_init_keyed(haus_snapshot_store_t *store, haus_flash_ops_t flash,
                                          uint16_t min_schema, uint16_t max_schema,
                                          uint64_t min_commit_interval_ms,
                                          uint32_t max_commits_per_hour, haus_trust_domain_t domain,
                                          const uint8_t mac_key[HAUS_TRUST_KEY_BYTES]);
/* Development store keyed with haus_dev_default_state_key. */
haus_store_err_t haus_snapshot_init(haus_snapshot_store_t *store, haus_flash_ops_t flash,
                                    uint16_t min_schema, uint16_t max_schema,
                                    uint64_t min_commit_interval_ms, uint32_t max_commits_per_hour);
bool haus_snapshot_wear_allows(const haus_snapshot_store_t *store, uint64_t mono_ms);
/* HAUS_STORE_ERR_CORRUPT after the write means the outcome is unknown: the new slot may still
 * mount after a reboot. */
haus_store_err_t haus_snapshot_commit(haus_snapshot_store_t *store, uint64_t mono_ms,
                                      uint16_t schema_version, const uint8_t *payload,
                                      uint32_t payload_len);
haus_store_err_t haus_snapshot_load(const haus_snapshot_store_t *store, uint16_t *out_schema,
                                    uint8_t *out_buf, size_t out_cap, uint32_t *out_len);
haus_store_err_t haus_snapshot_export(const haus_snapshot_store_t *store, uint8_t *out_buf,
                                      size_t out_cap, size_t *out_total);
haus_store_err_t haus_snapshot_import(haus_snapshot_store_t *store, uint64_t mono_ms,
                                      const uint8_t *backup, size_t backup_len);

#ifdef __cplusplus
}
#endif
