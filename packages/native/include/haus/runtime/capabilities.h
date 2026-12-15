/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the device capability descriptor (haus/runtime/capabilities.hpp): what this build of a
 * Nano or Mini is and holds, reported to the Hub as `haus.caps.v1` JSON. The descriptor is chosen
 * at compile time from the ESP-IDF target; the design mask is the upper bound from the canonical
 * registry (packages/core/src/capabilities, generated into haus/caps.h) and is never widened.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/caps.h"
#include "haus/target.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_CAP_RADIO_WIFI_24 (1U << 0)
#define HAUS_CAP_RADIO_WIFI_5 (1U << 1)
#define HAUS_CAP_RADIO_BLE (1U << 2)
#define HAUS_CAP_RADIO_THREAD_RCP (1U << 3)
#define HAUS_CAP_RADIO_ZIGBEE_RCP (1U << 4)
#define HAUS_CAP_EXT_THREAD_BR (1U << 5)
#define HAUS_CAP_PROV_SOFTAP (1U << 6)

#define HAUS_CAP_CTRL_LOCAL_HTTP (1U << 0)
#define HAUS_CAP_CTRL_HAP_IP (1U << 1)
#define HAUS_CAP_CTRL_MATTER_WIFI (1U << 2)
#define HAUS_CAP_CTRL_MQTT (1U << 3)
#define HAUS_CAP_CTRL_KITSUNE_SANDBOX (1U << 4)
#define HAUS_CAP_CTRL_KITSUNE_DRIVER_V1 (1U << 5)
#define HAUS_CAP_CTRL_MATTER_ONNET (1U << 6)

/* Hardware profiles. HAUS_TARGET_PROFILE is the one this build is for; every unit must agree. */
#define HAUS_PROFILE_NANO_WROOM 1
#define HAUS_PROFILE_NANO_S3 2
#define HAUS_PROFILE_MINI_P4_C6 3
#define HAUS_PROFILE_MINI_P4_C5 4

#if defined(CONFIG_IDF_TARGET_ESP32P4) && defined(CONFIG_ESP_HOSTED_CP_TARGET_ESP32C5)
#define HAUS_TARGET_PROFILE HAUS_PROFILE_MINI_P4_C5
#elif defined(CONFIG_IDF_TARGET_ESP32P4)
#define HAUS_TARGET_PROFILE HAUS_PROFILE_MINI_P4_C6
#elif defined(CONFIG_IDF_TARGET_ESP32S3)
#define HAUS_TARGET_PROFILE HAUS_PROFILE_NANO_S3
#else
#define HAUS_TARGET_PROFILE HAUS_PROFILE_NANO_WROOM
#endif

/* Output buffer that holds the JSON of every descriptor haus_target_capabilities returns. */
#define HAUS_CAPS_JSON_MAX 320U

typedef struct {
    const char *product; /* "nano" | "mini" */
    const char *chip;    /* "esp32" | "esp32s3" | "esp32p4" */
    uint16_t flash_mib;
    uint16_t psram_mib;
    uint16_t max_rules;   /* rule-engine capacity of this build (HAUS_MAX_RULES) */
    uint16_t max_devices; /* state-cache endpoints of this build (HAUS_STATE_MAX_ENDPOINTS) */
    uint32_t radio_flags;
    uint32_t controller_flags;
    bool nvs_encrypted;
    bool ab_ota;
    /* HAUS_CAP_MASK_BYTES bytes, static. Runtime state is reported separately. */
    const uint8_t *design_mask;
} haus_capabilities_t;

/** The descriptor of this build. */
haus_capabilities_t haus_target_capabilities(bool nvs_encrypted);

/**
 * Writes the descriptor as NUL-terminated `haus.caps.v1` JSON and returns its length. Returns -1
 * when an argument is missing, product or chip is absent or needs escaping, or the document does
 * not fit; then the whole buffer is cleared, so no truncated document is ever left behind.
 */
int haus_capabilities_format_json(const haus_capabilities_t *c, char *out, size_t out_cap);

#ifdef __cplusplus
}
#endif
