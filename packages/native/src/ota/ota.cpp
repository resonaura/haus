/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Native Signed OTA verifier implementation (haus/ota/ota.h).
 */

#include "haus/ota/ota.h"

#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/wire/le.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <span>

extern "C" {

size_t haus_ota_canonical_prefix(const haus_ota_manifest_t *m, uint8_t out[56]) {
    if (m == nullptr || out == nullptr) return 0U;
    std::span<std::uint8_t> s(out, 56U);
    haus::wire::put32(s, 0U, m->magic);
    haus::wire::put16(s, 4U, m->format_version);
    out[6] = m->trust_domain;
    out[7] = m->target_profile;
    haus::wire::put32(s, 8U, m->security_version);
    haus::wire::put32(s, 12U, m->artifact_size);
    haus::wire::put64(s, 16U, m->expires_utc_s);
    std::memcpy(out + 24U, m->artifact_sha256, HAUS_SHA256_BYTES);
    return 56U;
}

haus_ota_err_t haus_ota_verify_manifest(const haus_ota_manifest_t *m, const uint8_t trusted_pub[32],
                                        haus_trust_domain_t expected_domain, uint8_t expected_profile,
                                        uint32_t current_security_version, uint64_t now_utc_s) {
    if (m == nullptr || trusted_pub == nullptr) return HAUS_OTA_ERR_INVALID;
    if (m->magic != HAUS_OTA_MAGIC || m->format_version != HAUS_OTA_MANIFEST_VERSION || m->artifact_size == 0U)
        return HAUS_OTA_ERR_INVALID;
    if (m->trust_domain != static_cast<std::uint8_t>(expected_domain)) return HAUS_OTA_ERR_DOMAIN_MISMATCH;
    if (m->target_profile != expected_profile) return HAUS_OTA_ERR_TARGET_MISMATCH;
    if (m->security_version < current_security_version) return HAUS_OTA_ERR_ROLLBACK;
    if (now_utc_s > 0U && m->expires_utc_s > 0U && now_utc_s > m->expires_utc_s) return HAUS_OTA_ERR_EXPIRED;

    std::array<std::uint8_t, 56> prefix{};
    (void)haus_ota_canonical_prefix(m, prefix.data());
    if (!haus_hap_ed25519_verify(trusted_pub, prefix.data(), prefix.size(), m->signature)) return HAUS_OTA_ERR_BAD_SIG;
    return HAUS_OTA_OK;
}

haus_ota_err_t haus_ota_stream_begin(haus_ota_stream_t *s, const haus_ota_manifest_t *m,
                                     const uint8_t trusted_pub[32], haus_trust_domain_t expected_domain,
                                     uint8_t expected_profile, uint32_t current_security_version, uint64_t now_utc_s) {
    if (s == nullptr) return HAUS_OTA_ERR_INVALID;
    std::memset(s, 0, sizeof *s);
    const haus_ota_err_t v =
        haus_ota_verify_manifest(m, trusted_pub, expected_domain, expected_profile, current_security_version, now_utc_s);
    if (v != HAUS_OTA_OK) return v;
    s->manifest = *m;
    haus::crypto::init(s->sha);
    s->received_bytes = 0U;
    s->active = true;
    return HAUS_OTA_OK;
}

haus_ota_err_t haus_ota_stream_feed(haus_ota_stream_t *s, uint32_t offset, const uint8_t *chunk, size_t len) {
    if (s == nullptr || !s->active || (chunk == nullptr && len > 0U)) return HAUS_OTA_ERR_INVALID;
    // Allow idempotent resume at exact received_bytes boundary; reject out-of-order gaps or overflow.
    if (offset != s->received_bytes) return HAUS_OTA_ERR_INVALID;
    if (len > s->manifest.artifact_size - s->received_bytes) return HAUS_OTA_ERR_SIZE_MISMATCH;
    if (len > 0U) {
        haus::crypto::update(s->sha, std::span<const std::uint8_t>(chunk, len));
        s->received_bytes += static_cast<std::uint32_t>(len);
    }
    return HAUS_OTA_OK;
}

haus_ota_err_t haus_ota_stream_finish(haus_ota_stream_t *s) {
    if (s == nullptr || !s->active) return HAUS_OTA_ERR_INVALID;
    s->active = false;
    if (s->received_bytes != s->manifest.artifact_size) return HAUS_OTA_ERR_SIZE_MISMATCH;
    std::array<std::uint8_t, HAUS_SHA256_BYTES> digest{};
    haus::crypto::finish(s->sha, digest);
    const bool match =
        haus::crypto::equal(digest, std::span<const std::uint8_t>(s->manifest.artifact_sha256, HAUS_SHA256_BYTES));
    return match ? HAUS_OTA_OK : HAUS_OTA_ERR_HASH_MISMATCH;
}

haus_ota_err_t haus_ota_check_storage_compat(uint16_t current_schema, uint16_t target_min_schema,
                                             uint16_t target_max_schema) {
    if (current_schema == 0U || target_min_schema == 0U || target_min_schema > target_max_schema)
        return HAUS_OTA_ERR_INVALID;
    if (current_schema < target_min_schema || current_schema > target_max_schema)
        return HAUS_OTA_ERR_STORAGE_INCOMPAT;
    return HAUS_OTA_OK;
}

haus_ota_err_t haus_ota_verify_with_storage(const haus_ota_manifest_t *m, const uint8_t trusted_pub[32],
                                            haus_trust_domain_t expected_domain, uint8_t expected_profile,
                                            uint32_t current_security_version, uint64_t now_utc_s,
                                            uint16_t current_storage_schema, uint16_t target_min_schema,
                                            uint16_t target_max_schema) {
    const haus_ota_err_t verified =
        haus_ota_verify_manifest(m, trusted_pub, expected_domain, expected_profile, current_security_version,
                                 now_utc_s);
    if (verified != HAUS_OTA_OK) return verified;
    return haus_ota_check_storage_compat(current_storage_schema, target_min_schema, target_max_schema);
}

} // extern "C"
