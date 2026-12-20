/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Native Signed OTA manifest verifier and streaming artifact hash verifier (C ABI).
 * Every receiving Nano/Mini/Hub MUST independently verify Ed25519 signature, trust domain
 * (DEV vs PROD), hardware compatibility, anti-rollback security_version, expiry, and
 * streaming SHA-256 digest before activating any firmware update (§21 / §56).
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/crypto/sha256.h"
#include "haus/crypto/trust.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_OTA_MAGIC 0x484F5441U /* "HOTA" */
#define HAUS_OTA_MANIFEST_VERSION 1U

typedef enum {
    HAUS_OTA_OK = 0,
    HAUS_OTA_ERR_INVALID = 1,
    HAUS_OTA_ERR_DOMAIN_MISMATCH = 2,
    HAUS_OTA_ERR_TARGET_MISMATCH = 3,
    HAUS_OTA_ERR_ROLLBACK = 4,
    HAUS_OTA_ERR_EXPIRED = 5,
    HAUS_OTA_ERR_BAD_SIG = 6,
    HAUS_OTA_ERR_HASH_MISMATCH = 7,
    HAUS_OTA_ERR_SIZE_MISMATCH = 8,
    HAUS_OTA_ERR_STORAGE_INCOMPAT = 9,
} haus_ota_err_t;

typedef struct {
    uint32_t magic;
    uint16_t format_version;
    uint8_t trust_domain; /* HAUS_DOMAIN_DEV or HAUS_DOMAIN_PROD */
    uint8_t target_profile; /* HAUS_PROFILE_* */
    uint32_t security_version;
    uint32_t artifact_size;
    uint64_t expires_utc_s;
    uint8_t artifact_sha256[HAUS_SHA256_BYTES];
    uint8_t signature[64]; /* Ed25519 over canonical 56-byte unsigned prefix */
} haus_ota_manifest_t;

typedef struct {
    haus_ota_manifest_t manifest;
    haus_sha256_ctx_t sha;
    uint32_t received_bytes;
    bool active;
} haus_ota_stream_t;

/** Encodes the 56-byte canonical signed prefix of `m` into `out` (returns 56). */
size_t haus_ota_canonical_prefix(const haus_ota_manifest_t *m, uint8_t out[56]);

/** Independently verifies Ed25519 signature, trust domain, target profile, anti-rollback & expiry. */
haus_ota_err_t haus_ota_verify_manifest(const haus_ota_manifest_t *m,
                                        const uint8_t trusted_pub[32],
                                        haus_trust_domain_t expected_domain,
                                        uint8_t expected_profile,
                                        uint32_t current_security_version,
                                        uint64_t now_utc_s);

/** Starts streaming SHA-256 verification after manifest verification succeeds. */
haus_ota_err_t haus_ota_stream_begin(haus_ota_stream_t *s, const haus_ota_manifest_t *m,
                                     const uint8_t trusted_pub[32],
                                     haus_trust_domain_t expected_domain,
                                     uint8_t expected_profile,
                                     uint32_t current_security_version, uint64_t now_utc_s);

/** Feeds one downloaded firmware chunk (supports interrupted download resume from offset). */
haus_ota_err_t haus_ota_stream_feed(haus_ota_stream_t *s, uint32_t offset, const uint8_t *chunk,
                                    size_t len);

/** Finalizes SHA-256 and verifies exact artifact size & digest in constant time before activation. */
haus_ota_err_t haus_ota_stream_finish(haus_ota_stream_t *s);

/** Verifies that target firmware storage schema range [target_min_schema, target_max_schema]
 *  can safely read or migrate the device's persisted `current_schema` without data loss. */
haus_ota_err_t haus_ota_check_storage_compat(uint16_t current_schema, uint16_t target_min_schema,
                                             uint16_t target_max_schema);

/** Combined signed OTA manifest + storage compatibility gate before accepting an update. */
haus_ota_err_t haus_ota_verify_with_storage(const haus_ota_manifest_t *m, const uint8_t trusted_pub[32],
                                            haus_trust_domain_t expected_domain, uint8_t expected_profile,
                                            uint32_t current_security_version, uint64_t now_utc_s,
                                            uint16_t current_storage_schema, uint16_t target_min_schema,
                                            uint16_t target_max_schema);

#ifdef __cplusplus
}
#endif
