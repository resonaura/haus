/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Retired C11 local protocols (formerly firmware/nano/components/protocols.h), kept unchanged as
 * the differential oracle for haus/protocols.hpp. Built with tests/reference/rename.h (ref_*).
 */

#include "haus/protocols.h"

#include <stdio.h>
#include <string.h>

// Bounded local device registry supporting IPv4 + IPv6 (link-local with scope_id, ULA,
// and authorized external Thread Border Router OMR prefixes), HAP TLV8 validation,
// WLED/Shelly builders, and evidence-based Matter Controller admission.

void haus_local_registry_init(haus_local_registry_t *reg) {
    if (!reg) return;
    memset(reg, 0, sizeof(*reg));
}

uint32_t haus_proto_required_cap(haus_local_proto_t proto) {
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

bool haus_local_registry_upsert(haus_local_registry_t *reg,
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
bool haus_tlv8_validate(const uint8_t *buf, size_t len) {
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

bool haus_tlv8_find(const uint8_t *buf, size_t len, uint8_t tag,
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

haus_matter_admission_t haus_matter_controller_evaluate(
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

bool haus_matter_controller_admit(uint32_t flash_mib, uint32_t psram_mib,
                                                uint32_t free_internal_kib) {
    uint32_t slot_kib = flash_mib >= 16U ? 4096U : (flash_mib >= 8U ? 3072U : 1536U);
    haus_matter_admission_t a =
        haus_matter_controller_evaluate(flash_mib, psram_mib, free_internal_kib, slot_kib, false, true);
    return a.mode != HAUS_MATTER_MODE_UNAVAILABLE;
}
