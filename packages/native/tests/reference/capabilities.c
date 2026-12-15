/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Retired C11 capability descriptor: the differential oracle for haus/runtime/capabilities.hpp. */

#include "haus/runtime/capabilities.h"

#include <stdio.h>

// Dynamic capability descriptor compiled from the active target profile (never client-hardcoded).
haus_capabilities_t haus_target_capabilities(bool nvs_encrypted) {
    haus_capabilities_t c;
    c.nvs_encrypted = nvs_encrypted;
    c.ab_ota = true;
#if defined(CONFIG_IDF_TARGET_ESP32P4)
    c.product = "mini";
    c.chip = "esp32p4";
    c.flash_mib = 32U;
    c.psram_mib = 32U;
    c.max_rules = 192U;
    c.max_devices = 64U;
#if defined(CONFIG_ESP_HOSTED_CP_TARGET_ESP32C5)
    c.radio_flags = HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_RADIO_WIFI_5 | HAUS_CAP_RADIO_BLE |
                    HAUS_CAP_EXT_THREAD_BR | HAUS_CAP_PROV_SOFTAP;
    static const uint8_t haus_caps_design_mini_p4_c5[HAUS_CAP_MASK_BYTES] = HAUS_CAP_DESIGN_MINI_P4_C5;
    c.design_mask = haus_caps_design_mini_p4_c5;
#else
    c.radio_flags = HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_RADIO_BLE | HAUS_CAP_EXT_THREAD_BR |
                    HAUS_CAP_PROV_SOFTAP;
    static const uint8_t haus_caps_design_mini_p4_c6[HAUS_CAP_MASK_BYTES] = HAUS_CAP_DESIGN_MINI_P4_C6;
    c.design_mask = haus_caps_design_mini_p4_c6;
#endif
    c.controller_flags = HAUS_CAP_CTRL_LOCAL_HTTP | HAUS_CAP_CTRL_HAP_IP |
                         HAUS_CAP_CTRL_MATTER_WIFI | HAUS_CAP_CTRL_MATTER_ONNET |
                         HAUS_CAP_CTRL_MQTT | HAUS_CAP_CTRL_KITSUNE_SANDBOX |
                         HAUS_CAP_CTRL_KITSUNE_DRIVER_V1;
#elif defined(CONFIG_IDF_TARGET_ESP32S3)
    // Haus Nano S3 (Phase 76 §25): NO Bluetooth Classic or BLE; SoftAP/LAN provisioning + on-network Matter.
    c.product = "nano";
    c.chip = "esp32s3";
    c.flash_mib = 16U;
    c.psram_mib = 8U;
    c.max_rules = 192U;
    c.max_devices = 64U;
    c.radio_flags = HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_EXT_THREAD_BR | HAUS_CAP_PROV_SOFTAP;
    c.controller_flags = HAUS_CAP_CTRL_LOCAL_HTTP | HAUS_CAP_CTRL_HAP_IP |
                         HAUS_CAP_CTRL_MATTER_WIFI | HAUS_CAP_CTRL_MATTER_ONNET |
                         HAUS_CAP_CTRL_MQTT | HAUS_CAP_CTRL_KITSUNE_DRIVER_V1;
    static const uint8_t haus_caps_design_nano_s3[HAUS_CAP_MASK_BYTES] = HAUS_CAP_DESIGN_NANO_S3;
    c.design_mask = haus_caps_design_nano_s3;
#else
    // Haus Nano WROOM-32 (Phase 76 §25): 4 MiB flash, 0 PSRAM, NO Bluetooth, SoftAP/LAN provisioning,
    // variable-complexity arena (up to 96 simple rules), local IP/HAP/MQTT/driver.v1 + on-network Matter client.
    c.product = "nano";
    c.chip = "esp32";
    c.flash_mib = 4U;
    c.psram_mib = 0U;
    c.max_rules = 96U;
    c.max_devices = 24U;
    c.radio_flags = HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_EXT_THREAD_BR | HAUS_CAP_PROV_SOFTAP;
    c.controller_flags = HAUS_CAP_CTRL_LOCAL_HTTP | HAUS_CAP_CTRL_HAP_IP | HAUS_CAP_CTRL_MQTT |
                         HAUS_CAP_CTRL_KITSUNE_DRIVER_V1 | HAUS_CAP_CTRL_MATTER_ONNET;
    static const uint8_t haus_caps_design_nano_wroom[HAUS_CAP_MASK_BYTES] = HAUS_CAP_DESIGN_NANO_WROOM;
    c.design_mask = haus_caps_design_nano_wroom;
#endif
    return c;
}

int haus_capabilities_format_json(const haus_capabilities_t *c, char *out,
                                                size_t out_cap) {
    if (!c || !out || out_cap == 0U || !c->design_mask) return -1;
    bool has_ble = (c->radio_flags & HAUS_CAP_RADIO_BLE) != 0U;
    char design[HAUS_CAP_MASK_BYTES * 2U + 1U];
    static const char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < HAUS_CAP_MASK_BYTES; ++i) {
        design[i * 2U] = digits[c->design_mask[i] >> 4];
        design[i * 2U + 1U] = digits[c->design_mask[i] & 0x0FU];
    }
    design[HAUS_CAP_MASK_BYTES * 2U] = '\0';
    int n = snprintf(
        out, out_cap,
        "{\"schema\":\"haus.caps.v1\",\"product\":\"%s\",\"chip\":\"%s\",\"flashMiB\":%u,"
        "\"psramMiB\":%u,\"maxRules\":%u,\"maxDevices\":%u,\"radios\":%lu,\"controllers\":%lu,"
        "\"ble\":%s,\"abOta\":%s,\"nvsEnc\":%s,\"capSchema\":%u,\"design\":\"%s\"}",
        c->product, c->chip, (unsigned)c->flash_mib, (unsigned)c->psram_mib, (unsigned)c->max_rules,
        (unsigned)c->max_devices, (unsigned long)c->radio_flags, (unsigned long)c->controller_flags,
        has_ble ? "true" : "false", c->ab_ota ? "true" : "false", c->nvs_encrypted ? "true" : "false",
        (unsigned)HAUS_CAP_SCHEMA_VERSION, design);
    if (n < 0 || (size_t)n >= out_cap) return -1;
    return n;
}
