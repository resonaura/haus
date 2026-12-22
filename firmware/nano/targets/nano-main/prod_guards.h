/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include <stdbool.h>
#include <stdlib.h>
#include "sdkconfig.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"

/*
 * Compile-time production security invariants (Phase 78 A15).
 * Ensures HAUS_PROD_BUILD images cannot silently compile with development trust,
 * plaintext NVS, disabled Secure Boot / Release Flash Encryption, or test Matter trust stores.
 */
#if defined(HAUS_PROD_BUILD) && HAUS_PROD_BUILD

#if !defined(CONFIG_NVS_ENCRYPTION) || !CONFIG_NVS_ENCRYPTION || \
    !defined(CONFIG_NVS_SEC_KEY_PROTECT_USING_FLASH_ENC) || !CONFIG_NVS_SEC_KEY_PROTECT_USING_FLASH_ENC
#error "HAUS_PROD_BUILD requires CONFIG_NVS_ENCRYPTION=y protected by flash encryption"
#endif

#if !defined(CONFIG_SECURE_BOOT) || !CONFIG_SECURE_BOOT || \
    !defined(CONFIG_SECURE_BOOT_V2_ENABLED) || !CONFIG_SECURE_BOOT_V2_ENABLED
#error "HAUS_PROD_BUILD requires Secure Boot V2"
#endif

#if !defined(CONFIG_SECURE_DISABLE_ROM_DL_MODE) || !CONFIG_SECURE_DISABLE_ROM_DL_MODE || \
    (defined(CONFIG_SECURE_INSECURE_ALLOW_DL_MODE) && CONFIG_SECURE_INSECURE_ALLOW_DL_MODE)
#error "HAUS_PROD_BUILD requires ROM download mode disabled"
#endif

#if (defined(CONFIG_SECURE_BOOT_INSECURE) && CONFIG_SECURE_BOOT_INSECURE) || \
    (defined(CONFIG_SECURE_BOOT_V2_ALLOW_EFUSE_RD_DIS) && CONFIG_SECURE_BOOT_V2_ALLOW_EFUSE_RD_DIS)
#error "HAUS_PROD_BUILD prohibits insecure Secure Boot overrides"
#endif

#if !defined(CONFIG_SECURE_FLASH_ENC_ENABLED) || !CONFIG_SECURE_FLASH_ENC_ENABLED || \
    !defined(CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE) || !CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE
#error "HAUS_PROD_BUILD requires Release Flash Encryption"
#endif

#if !defined(CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE) || !CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE || \
    !defined(CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK) || !CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK
#error "HAUS_PROD_BUILD requires OTA rollback and anti-rollback"
#endif

#if defined(CONFIG_SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT) && CONFIG_SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT
#error "HAUS_PROD_BUILD prohibits development flash encryption mode"
#endif

#if defined(CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES) && CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES
#error "HAUS_PROD_BUILD prohibits on-disk signing keys in the build workspace"
#endif

#if defined(CONFIG_EFUSE_VIRTUAL) && CONFIG_EFUSE_VIRTUAL
#error "HAUS_PROD_BUILD prohibits virtual eFuses"
#endif

#if defined(CONFIG_BOOTLOADER_EFUSE_SECURE_VERSION_EMULATE) && CONFIG_BOOTLOADER_EFUSE_SECURE_VERSION_EMULATE
#error "HAUS_PROD_BUILD prohibits emulated anti-rollback eFuses"
#endif

#if defined(CONFIG_BT_ENABLED) && CONFIG_BT_ENABLED
#error "HAUS_PROD_BUILD prohibits Bluetooth on Nano"
#endif

#if defined(HAUS_ENABLE_MATTER) && HAUS_ENABLE_MATTER
#if !defined(CONFIG_CUSTOM_ATTESTATION_TRUST_STORE) || !CONFIG_CUSTOM_ATTESTATION_TRUST_STORE
#error "HAUS_PROD_BUILD requires CONFIG_CUSTOM_ATTESTATION_TRUST_STORE=y"
#endif
#if (defined(CONFIG_SPIFFS_ATTESTATION_TRUST_STORE) && CONFIG_SPIFFS_ATTESTATION_TRUST_STORE) || \
    (defined(CONFIG_DCL_ATTESTATION_TRUST_STORE) && CONFIG_DCL_ATTESTATION_TRUST_STORE)
#error "HAUS_PROD_BUILD prohibits SPIFFS/DCL Matter trust store overrides"
#endif
#if !defined(CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER) || !CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER
#error "HAUS_PROD_BUILD requires CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER=y"
#endif
#if defined(CONFIG_TEST_ATTESTATION_TRUST_STORE) && CONFIG_TEST_ATTESTATION_TRUST_STORE
#error "HAUS_PROD_BUILD prohibits CONFIG_TEST_ATTESTATION_TRUST_STORE"
#endif
#if defined(CONFIG_TEST_OPERATIONAL_CREDS_ISSUER) && CONFIG_TEST_OPERATIONAL_CREDS_ISSUER
#error "HAUS_PROD_BUILD prohibits CONFIG_TEST_OPERATIONAL_CREDS_ISSUER"
#endif
#if defined(CONFIG_ESP_MATTER_COMMISSIONER_SUPPORT_TEST_CD) && CONFIG_ESP_MATTER_COMMISSIONER_SUPPORT_TEST_CD
#error "HAUS_PROD_BUILD prohibits test Matter Certification Declaration keys"
#endif
#if defined(CONFIG_ESP_MATTER_ENABLE_DATA_MODEL) && CONFIG_ESP_MATTER_ENABLE_DATA_MODEL && \
    defined(CONFIG_SUPPORT_UNIT_TESTING_CLUSTER) && CONFIG_SUPPORT_UNIT_TESTING_CLUSTER
#error "HAUS_PROD_BUILD prohibits Matter unit testing cluster"
#endif
#if (defined(CONFIG_ENABLE_TEST_SETUP_PARAMS) && CONFIG_ENABLE_TEST_SETUP_PARAMS) || \
    (defined(CONFIG_TEST_EVENT_TRIGGER_ENABLED) && CONFIG_TEST_EVENT_TRIGGER_ENABLED)
#error "HAUS_PROD_BUILD prohibits Matter test setup params and event triggers"
#endif
#endif /* HAUS_ENABLE_MATTER */

#endif /* HAUS_PROD_BUILD */

static inline void haus_ota_boot_confirm(bool healthy) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state = ESP_OTA_IMG_VALID;
    const bool pending = running && esp_ota_get_state_partition(running, &state) == ESP_OK &&
                         state == ESP_OTA_IMG_PENDING_VERIFY;
    if (!healthy) {
        if (pending) (void)esp_ota_mark_app_invalid_rollback_and_reboot();
#if defined(HAUS_PROD_BUILD) && HAUS_PROD_BUILD
        abort();
#endif
    } else if (pending) {
        (void)esp_ota_mark_app_valid_cancel_rollback();
    }
}

