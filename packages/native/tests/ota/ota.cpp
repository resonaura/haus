/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Native Signed OTA verifier test (ASan+UBSan):
 * Verifies Ed25519 signature validation, DEV vs PROD trust-domain isolation, hardware target
 * mismatch refusal, anti-rollback protection, expiry check, and streaming SHA-256 verification.
 */

#include "haus/crypto/pairing.h"
#include "haus/crypto/sha256.h"
#include "haus/ota/ota.h"
#include "haus/runtime/capabilities.h"

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>

int main() {
    uint8_t devSeed[32]{}, devPub[32]{}, prodSeed[32]{}, prodPub[32]{};
    assert(haus_hap_ed25519_keygen(devSeed, devPub));
    assert(haus_hap_ed25519_keygen(prodSeed, prodPub));

    const uint8_t firmware[] = "HAUS-NANO-FIRMWARE-IMAGE-V2-PAYLOAD-BYTES-1234567890";
    const uint32_t fwLen = static_cast<uint32_t>(sizeof(firmware) - 1U);

    haus_ota_manifest_t m{};
    m.magic = HAUS_OTA_MAGIC;
    m.format_version = HAUS_OTA_MANIFEST_VERSION;
    m.trust_domain = HAUS_DOMAIN_PROD;
    m.target_profile = HAUS_PROFILE_NANO_S3;
    m.security_version = 5U;
    m.artifact_size = fwLen;
    m.expires_utc_s = 1900000000ULL;
    haus_sha256(firmware, fwLen, m.artifact_sha256);

    uint8_t prefix[56]{};
    assert(haus_ota_canonical_prefix(&m, prefix) == 56U);
    assert(haus_hap_ed25519_sign(prodSeed, prefix, sizeof prefix, m.signature));

    // Reject DEV domain key, wrong domain, wrong hardware profile, rollback, and expired manifest!
    assert(haus_ota_verify_manifest(&m, devPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_S3, 4U, 1800000000ULL) ==
           HAUS_OTA_ERR_BAD_SIG);
    assert(haus_ota_verify_manifest(&m, prodPub, HAUS_DOMAIN_DEV, HAUS_PROFILE_NANO_S3, 4U, 1800000000ULL) ==
           HAUS_OTA_ERR_DOMAIN_MISMATCH);
    assert(haus_ota_verify_manifest(&m, prodPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_WROOM, 4U, 1800000000ULL) ==
           HAUS_OTA_ERR_TARGET_MISMATCH);
    assert(haus_ota_verify_manifest(&m, prodPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_S3, 6U, 1800000000ULL) ==
           HAUS_OTA_ERR_ROLLBACK);
    assert(haus_ota_verify_manifest(&m, prodPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_S3, 4U, 1950000000ULL) ==
           HAUS_OTA_ERR_EXPIRED);

    // Streaming chunk verification succeeds on intact firmware.
    haus_ota_stream_t st{};
    assert(haus_ota_stream_begin(&st, &m, prodPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_S3, 4U, 1800000000ULL) ==
           HAUS_OTA_OK);
    assert(haus_ota_stream_feed(&st, 0U, firmware, 20U) == HAUS_OTA_OK);
    assert(haus_ota_stream_feed(&st, 99U, firmware, 5U) == HAUS_OTA_ERR_INVALID); // out-of-order rejected
    assert(haus_ota_stream_feed(&st, 20U, firmware + 20U, fwLen - 20U) == HAUS_OTA_OK);
    assert(haus_ota_stream_finish(&st) == HAUS_OTA_OK);

    // Corrupted byte in artifact is caught before activation!
    uint8_t badFw[sizeof(firmware)]{};
    std::memcpy(badFw, firmware, fwLen);
    badFw[10] ^= 0x01U;
    assert(haus_ota_stream_begin(&st, &m, prodPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_S3, 4U, 1800000000ULL) ==
           HAUS_OTA_OK);
    assert(haus_ota_stream_feed(&st, 0U, badFw, fwLen) == HAUS_OTA_OK);
    assert(haus_ota_stream_finish(&st) == HAUS_OTA_ERR_HASH_MISMATCH);

    // Storage schema compatibility gate coordinated with OTA verification (§4):
    assert(haus_ota_check_storage_compat(2U, 2U, 2U) == HAUS_OTA_OK);
    assert(haus_ota_check_storage_compat(2U, 1U, 3U) == HAUS_OTA_OK);
    assert(haus_ota_check_storage_compat(2U, 3U, 4U) == HAUS_OTA_ERR_STORAGE_INCOMPAT); // unmigratable forward jump
    assert(haus_ota_check_storage_compat(2U, 1U, 1U) == HAUS_OTA_ERR_STORAGE_INCOMPAT); // unsafe downgrade
    assert(haus_ota_check_storage_compat(0U, 1U, 2U) == HAUS_OTA_ERR_INVALID);
    assert(haus_ota_verify_with_storage(&m, prodPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_S3, 4U, 1800000000ULL,
                                        2U, 2U, 2U) == HAUS_OTA_OK);
    assert(haus_ota_verify_with_storage(&m, prodPub, HAUS_DOMAIN_PROD, HAUS_PROFILE_NANO_S3, 4U, 1800000000ULL,
                                        2U, 1U, 1U) == HAUS_OTA_ERR_STORAGE_INCOMPAT);

    std::printf("native signed OTA verifier: PASS (Ed25519, DEV/PROD, anti-rollback, storage compat, streaming SHA-256)\n");
    return 0;
}
