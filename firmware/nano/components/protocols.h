/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "net/policy.h"

// Bounded local device registry supporting IPv4 + IPv6 (link-local with scope_id, ULA,
// and authorized external Thread Border Router OMR prefixes), HAP TLV8 validation,
// WLED/Shelly builders, and evidence-based Matter Controller admission.
#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
#define HAUS_LOCAL_MAX_DEVICES 24U
#else
#define HAUS_LOCAL_MAX_DEVICES 64U
#endif

typedef enum {
    HAUS_PROTO_NONE = 0,
    HAUS_PROTO_WLED_HTTP = 1,
    HAUS_PROTO_SHELLY_GEN1 = 2,
    HAUS_PROTO_SHELLY_GEN2 = 3,
    HAUS_PROTO_HAP_IP = 4,
    HAUS_PROTO_MATTER_WIFI = 5,
    HAUS_PROTO_MATTER_EXT_THREAD = 6,
    HAUS_PROTO_MQTT = 7,
    HAUS_PROTO_GOVEE_LAN = 8,
    HAUS_PROTO_TUYA_LAN = 9,
    HAUS_PROTO_TPLINK_KASA = 10,
    HAUS_PROTO_SONOFF_LAN = 11,
    HAUS_PROTO_WIZ_UDP = 12,
    HAUS_PROTO_YEELIGHT = 13,
    HAUS_PROTO_LIFX = 14,
    HAUS_PROTO_BROADLINK = 15,
    HAUS_PROTO_HOMEWIZARD = 16,
    HAUS_PROTO_BLEBOX = 17,
    HAUS_PROTO_ECHONET = 18,
    HAUS_PROTO_XIAOMI_MIOT = 19,
} haus_local_proto_t;

typedef struct {
    uint8_t in_use;
    uint8_t proto;
    uint8_t online;
    uint8_t last_on_off;
    uint32_t device_id;
    haus_net_addr_t addr;
    char stable_id[24]; // MAC / HAP pairing ID / Matter node ID
} haus_local_device_t;

typedef struct {
    haus_local_device_t slots[HAUS_LOCAL_MAX_DEVICES];
    uint32_t count;
} haus_local_registry_t;

static inline void haus_local_registry_init(haus_local_registry_t *reg) {
    if (!reg) return;
    memset(reg, 0, sizeof(*reg));
}

static inline uint32_t haus_proto_required_cap(haus_local_proto_t proto) {
    switch (proto) {
        case HAUS_PROTO_WLED_HTTP:
        case HAUS_PROTO_SHELLY_GEN1:
        case HAUS_PROTO_SHELLY_GEN2:
        case HAUS_PROTO_GOVEE_LAN:
        case HAUS_PROTO_TUYA_LAN:
        case HAUS_PROTO_TPLINK_KASA:
        case HAUS_PROTO_SONOFF_LAN:
        case HAUS_PROTO_WIZ_UDP:
        case HAUS_PROTO_YEELIGHT:
        case HAUS_PROTO_LIFX:
        case HAUS_PROTO_BROADLINK:
        case HAUS_PROTO_HOMEWIZARD:
        case HAUS_PROTO_BLEBOX:
        case HAUS_PROTO_ECHONET:
        case HAUS_PROTO_XIAOMI_MIOT:
            return HAUS_NET_CAP_HTTP;
        case HAUS_PROTO_HAP_IP:
            return HAUS_NET_CAP_HAP;
        case HAUS_PROTO_MATTER_WIFI:
            return HAUS_NET_CAP_MATTER;
        case HAUS_PROTO_MATTER_EXT_THREAD:
            return HAUS_NET_CAP_MATTER | HAUS_NET_CAP_THREAD_EXT_BR;
        case HAUS_PROTO_MQTT:
            return HAUS_NET_CAP_MQTT;
        default:
            return 0U;
    }
}

static inline bool haus_local_registry_upsert(haus_local_registry_t *reg,
                                              const haus_net_policy_t *policy, uint32_t device_id,
                                              haus_local_proto_t proto, const haus_net_addr_t *addr,
                                              const char *stable_id) {
    if (!reg || !policy || !addr || device_id == 0U || proto == HAUS_PROTO_NONE ||
        addr->port == 0U || !stable_id || stable_id[0] == '\0')
        return false;
    if (!haus_net_policy_check(policy, addr, haus_proto_required_cap(proto))) return false;

    size_t free_idx = HAUS_LOCAL_MAX_DEVICES;
    for (size_t i = 0; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
        if (reg->slots[i].in_use && reg->slots[i].device_id == device_id) {
            reg->slots[i].proto = (uint8_t)proto;
            reg->slots[i].addr = *addr;
            snprintf(reg->slots[i].stable_id, sizeof(reg->slots[i].stable_id), "%s", stable_id);
            return true;
        }
        if (!reg->slots[i].in_use && free_idx == HAUS_LOCAL_MAX_DEVICES) free_idx = i;
    }
    if (free_idx == HAUS_LOCAL_MAX_DEVICES) return false;
    haus_local_device_t *d = &reg->slots[free_idx];
    memset(d, 0, sizeof(*d));
    d->in_use = 1U;
    d->proto = (uint8_t)proto;
    d->online = 1U;
    d->device_id = device_id;
    d->addr = *addr;
    snprintf(d->stable_id, sizeof(d->stable_id), "%s", stable_id);
    reg->count++;
    return true;
}

// Strict TLV8 validation & lookup (HAP Pair-Setup / Pair-Verify).
static inline bool haus_tlv8_validate(const uint8_t *buf, size_t len) {
    if (!buf && len > 0U) return false;
    size_t pos = 0U;
    while (pos < len) {
        if (pos + 2U > len) return false;
        uint8_t vlen = buf[pos + 1U];
        pos += 2U;
        if (pos + vlen > len) return false;
        pos += vlen;
    }
    return true;
}

static inline bool haus_tlv8_find(const uint8_t *buf, size_t len, uint8_t tag,
                                  const uint8_t **out_val, size_t *out_len) {
    if (!haus_tlv8_validate(buf, len) || !out_val || !out_len) return false;
    size_t pos = 0U;
    while (pos < len) {
        uint8_t t = buf[pos];
        uint8_t vlen = buf[pos + 1U];
        pos += 2U;
        if (t == tag) {
            *out_val = buf + pos;
            *out_len = vlen;
            return true;
        }
        pos += vlen;
    }
    return false;
}

// Nuanced, evidence-based Matter Controller admission model (P75).
// Distinguishes physical flash/RAM limits, current SDK static footprint, and on-network vs BLE modes.
typedef enum {
    HAUS_MATTER_MODE_UNAVAILABLE = 0,
    HAUS_MATTER_MODE_ON_NETWORK_CLIENT = 1, // Client-only on-network commissioning (no BLE stack)
    HAUS_MATTER_MODE_FULL_BLE = 2,          // Full BLE + on-network ESP-Matter / CHIP controller
} haus_matter_mode_t;

typedef enum {
    HAUS_MATTER_LIMIT_NONE = 0,
    HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA = 1, // Dual A/B OTA slot too small for full CHIP/ESP-Matter
    HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK = 2,  // Insufficient internal + PSRAM for CASE/PASE peak
    HAUS_MATTER_LIMIT_SDK_OVERHEAD = 3,       // Upstream ESP-Matter server/cluster footprint
    HAUS_MATTER_LIMIT_PRODUCT_CONFIG = 4,     // Explicitly disabled by user/product configuration
} haus_matter_limit_t;

typedef struct {
    haus_matter_mode_t mode;
    haus_matter_limit_t limit_kind;
    bool supports_ble_commissioning;
    bool supports_on_network_commissioning;
    uint32_t estimated_peak_ram_kib;
} haus_matter_admission_t;

static inline haus_matter_admission_t haus_matter_controller_evaluate(
    uint32_t flash_mib, uint32_t psram_mib, uint32_t free_internal_kib, uint32_t ota_slot_kib,
    bool ble_commissioning_requested, bool client_only_minimal_stack) {
    haus_matter_admission_t res;
    memset(&res, 0, sizeof(res));

    // Full ESP-Matter controller with BLE commissioning + dual OTA (measured ESP-Matter controller
    // binary ~1.65-2.1 MiB + ~240 KiB BSS/heap peak with BLE NimBLE active).
    if (ble_commissioning_requested) {
        res.estimated_peak_ram_kib = 260U;
        if (ota_slot_kib < 1900U || flash_mib < 8U) {
            res.mode = HAUS_MATTER_MODE_UNAVAILABLE;
            res.limit_kind = HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA;
            return res;
        }
        if (psram_mib < 2U && free_internal_kib < 260U) {
            res.mode = HAUS_MATTER_MODE_UNAVAILABLE;
            res.limit_kind = HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK;
            return res;
        }
        res.mode = HAUS_MATTER_MODE_FULL_BLE;
        res.limit_kind = HAUS_MATTER_LIMIT_NONE;
        res.supports_ble_commissioning = true;
        res.supports_on_network_commissioning = true;
        return res;
    }

    // Minimal client-only on-network Matter controller (no BLE controller RAM, no server data
    // model/clusters, ephemeral commissioning arena released after CASE): fits in ~1.25-1.45 MiB
    // OTA slot (or custom lightweight CHIP client) with >= 140 KiB free internal heap OR >= 2 MiB PSRAM.
    res.estimated_peak_ram_kib = client_only_minimal_stack ? 128U : 210U;
    if (client_only_minimal_stack) {
        if (ota_slot_kib < 1280U) {
            res.mode = HAUS_MATTER_MODE_UNAVAILABLE;
            res.limit_kind = HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA;
            return res;
        }
        if (psram_mib == 0U && free_internal_kib < 128U) {
            res.mode = HAUS_MATTER_MODE_UNAVAILABLE;
            res.limit_kind = HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK;
            return res;
        }
        res.mode = HAUS_MATTER_MODE_ON_NETWORK_CLIENT;
        res.limit_kind = HAUS_MATTER_LIMIT_NONE;
        res.supports_ble_commissioning = false;
        res.supports_on_network_commissioning = true;
        return res;
    }

    // Upstream full ESP-Matter controller even without BLE still carries ~1.55+ MiB flash and high
    // static BSS -> SDK overhead on 4 MiB / 0-PSRAM WROOM-32 unless stripped/client-only!
    if (ota_slot_kib < 1600U) {
        res.mode = HAUS_MATTER_MODE_UNAVAILABLE;
        res.limit_kind = HAUS_MATTER_LIMIT_SDK_OVERHEAD;
        return res;
    }
    if (psram_mib < 2U && free_internal_kib < 210U) {
        res.mode = HAUS_MATTER_MODE_UNAVAILABLE;
        res.limit_kind = HAUS_MATTER_LIMIT_SDK_OVERHEAD;
        return res;
    }
    res.mode = HAUS_MATTER_MODE_ON_NETWORK_CLIENT;
    res.limit_kind = HAUS_MATTER_LIMIT_NONE;
    res.supports_ble_commissioning = false;
    res.supports_on_network_commissioning = true;
    return res;
}

static inline bool haus_matter_controller_admit(uint32_t flash_mib, uint32_t psram_mib,
                                                uint32_t free_internal_kib) {
    uint32_t slot_kib = flash_mib >= 16U ? 4096U : (flash_mib >= 8U ? 3072U : 1536U);
    haus_matter_admission_t a =
        haus_matter_controller_evaluate(flash_mib, psram_mib, free_internal_kib, slot_kib, false, true);
    return a.mode != HAUS_MATTER_MODE_UNAVAILABLE;
}
