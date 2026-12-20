/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "nvs.h"
#include "esp_random.h"
#include "haus/runtime/hub.h"

static __attribute__((noinline)) bool load_or_create_storage_key(uint8_t out_key[HAUS_TRUST_KEY_BYTES],
                                                               bool nvs_encrypted,
                                                               haus_trust_domain_t domain) {
    /* Production profiles must never silently persist the master storage key in plaintext NVS. */
    if (domain == HAUS_DOMAIN_PROD && !nvs_encrypted) {
        printf("haus security FATAL: PROD profile requires CONFIG_NVS_ENCRYPTION + nvs_keys\n");
        return false;
    }
    if (!nvs_encrypted) {
        printf("haus security WARN: DEV profile using unencrypted NVS key store (not for PROD)\n");
    }
    nvs_handle_t h = 0;
    if (nvs_open("haus_sec", NVS_READWRITE, &h) != ESP_OK) return false;
    size_t len = HAUS_TRUST_KEY_BYTES;
    const esp_err_t err = nvs_get_blob(h, "store_key", out_key, &len);
    bool ok = err == ESP_OK && len == HAUS_TRUST_KEY_BYTES;
    if (err == ESP_ERR_NVS_NOT_FOUND) {
        esp_fill_random(out_key, HAUS_TRUST_KEY_BYTES);
        ok = nvs_set_blob(h, "store_key", out_key, HAUS_TRUST_KEY_BYTES) == ESP_OK && nvs_commit(h) == ESP_OK;
    }
    nvs_close(h);
    if (!ok) haus_zeroize(out_key, HAUS_TRUST_KEY_BYTES);
    return ok;
}
