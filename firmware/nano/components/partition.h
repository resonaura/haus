/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <assert.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_partition.h"
#include "nvs_flash.h"
#include "storage.h"

// Flash-sector-aligned A/B slot stride (8 KiB per slot = two 4 KiB SPI flash erase sectors).
#define HAUS_STATE_SLOT_STRIDE 8192U
static_assert(HAUS_STATE_SLOT_STRIDE >= HAUS_SNAPSHOT_SLOT_SIZE, "a snapshot slot fits its stride");

typedef struct {
    const esp_partition_t *part;
} haus_esp_state_ctx_t;

static inline bool haus_esp_state_read(void *ctx, uint8_t slot, uint32_t offset, uint8_t *dst,
                                       size_t len) {
    const haus_esp_state_ctx_t *c = (const haus_esp_state_ctx_t *)ctx;
    if (!c || !c->part || slot > 1U || offset + len > HAUS_STATE_SLOT_STRIDE) return false;
    uint32_t base = (uint32_t)slot * HAUS_STATE_SLOT_STRIDE;
    if (base + HAUS_STATE_SLOT_STRIDE > c->part->size) return false;
    return esp_partition_read(c->part, base + offset, dst, len) == ESP_OK;
}

static inline bool haus_esp_state_write(void *ctx, uint8_t slot, uint32_t offset,
                                        const uint8_t *src, size_t len) {
    const haus_esp_state_ctx_t *c = (const haus_esp_state_ctx_t *)ctx;
    if (!c || !c->part || slot > 1U || offset + len > HAUS_STATE_SLOT_STRIDE) return false;
    uint32_t base = (uint32_t)slot * HAUS_STATE_SLOT_STRIDE;
    if (base + HAUS_STATE_SLOT_STRIDE > c->part->size) return false;
    return esp_partition_write(c->part, base + offset, src, len) == ESP_OK;
}

static inline bool haus_esp_state_erase(void *ctx, uint8_t slot) {
    const haus_esp_state_ctx_t *c = (const haus_esp_state_ctx_t *)ctx;
    if (!c || !c->part || slot > 1U) return false;
    uint32_t base = (uint32_t)slot * HAUS_STATE_SLOT_STRIDE;
    if (base + HAUS_STATE_SLOT_STRIDE > c->part->size) return false;
    return esp_partition_erase_range(c->part, base, HAUS_STATE_SLOT_STRIDE) == ESP_OK;
}

static inline bool haus_esp_state_bind(haus_esp_state_ctx_t *ctx, haus_flash_ops_t *ops) {
    if (!ctx || !ops) return false;
    ctx->part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, (esp_partition_subtype_t)0x41,
                                         "state");
    if (!ctx->part || ctx->part->size < 2U * HAUS_STATE_SLOT_STRIDE) return false;
    ops->ctx = ctx;
    ops->read = haus_esp_state_read;
    ops->write = haus_esp_state_write;
    ops->erase = haus_esp_state_erase;
    return true;
}

// Initializes NVS with strict encryption enforcement when CONFIG_NVS_ENCRYPTION is compiled.
// In Dev builds (CONFIG_NVS_ENCRYPTION=n), never burns eFuses or fakes encryption.
static inline esp_err_t haus_nvs_init_safe(haus_nvs_posture_t *out_posture) {
    haus_nvs_posture_t p = haus_nvs_posture();
    if (out_posture) *out_posture = p;
#if defined(CONFIG_NVS_ENCRYPTION) && CONFIG_NVS_ENCRYPTION
    const esp_partition_t *keys_part =
        esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_NVS_KEYS,
                                 NULL);
    if (!keys_part) return ESP_ERR_NVS_KEYS_NOT_INITIALIZED;
    nvs_sec_cfg_t sec_cfg;
    esp_err_t err = nvs_flash_read_security_cfg(keys_part, &sec_cfg);
    if (err != ESP_OK) return err;
    err = nvs_flash_secure_init(&sec_cfg);
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        err = nvs_flash_erase();
        if (err == ESP_OK) err = nvs_flash_secure_init(&sec_cfg);
    }
    return err;
#else
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        err = nvs_flash_erase();
        if (err == ESP_OK) err = nvs_flash_init();
    }
    return err;
#endif
}
