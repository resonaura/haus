/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Bounded local device registry (IPv4 and IPv6 under haus/policy.h), HAP TLV8 validation and
 * lookup, and the evidence-based Matter controller admission model (C ABI).
 */

#pragma once

#include "haus/target.h"

#include "haus/policy.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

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
    HAUS_PROTO_ESPHOME = 20,
} haus_local_proto_t;

#define HAUS_STABLE_ID_BYTES 24U

typedef struct {
    uint8_t in_use;
    uint8_t proto;
    uint8_t online;
    uint8_t last_on_off;
    uint32_t device_id;
    haus_net_addr_t addr;
    char stable_id[HAUS_STABLE_ID_BYTES]; // MAC / HAP pairing id / Matter node id
} haus_local_device_t;

typedef struct {
    haus_local_device_t slots[HAUS_LOCAL_MAX_DEVICES];
    uint32_t count;
} haus_local_registry_t;

void haus_local_registry_init(haus_local_registry_t *reg);
/** The policy capability a protocol needs (0 for unknown protocols, which must stay in 0..31). */
uint32_t haus_proto_required_cap(haus_local_proto_t proto);
/**
 * Adds the device, or updates its protocol, address and stable id (truncated to 23 bytes).
 * False for invalid input, an address the policy denies, or a full registry.
 */
bool haus_local_registry_upsert(haus_local_registry_t *reg, const haus_net_policy_t *policy, uint32_t device_id,
                                haus_local_proto_t proto, const haus_net_addr_t *addr, const char *stable_id);

/** Every TLV8 item fits the buffer (HAP Pair-Setup / Pair-Verify). */
bool haus_tlv8_validate(const uint8_t *buf, size_t len);
/** The first item with `tag` in a valid buffer. */
bool haus_tlv8_find(const uint8_t *buf, size_t len, uint8_t tag, const uint8_t **out_val, size_t *out_len);

typedef enum {
    HAUS_MATTER_MODE_UNAVAILABLE = 0,
    HAUS_MATTER_MODE_ON_NETWORK_CLIENT = 1, // client-only on-network commissioning (no BLE stack)
    HAUS_MATTER_MODE_FULL_BLE = 2,          // full BLE + on-network ESP-Matter / CHIP controller
} haus_matter_mode_t;

typedef enum {
    HAUS_MATTER_LIMIT_NONE = 0,
    HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA = 1, // dual A/B OTA slot too small for full CHIP/ESP-Matter
    HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK = 2,  // insufficient internal + PSRAM for the CASE/PASE peak
    HAUS_MATTER_LIMIT_SDK_OVERHEAD = 3,       // upstream ESP-Matter server/cluster footprint
    HAUS_MATTER_LIMIT_PRODUCT_CONFIG = 4,     // explicitly disabled by user/product configuration
} haus_matter_limit_t;

typedef struct {
    haus_matter_mode_t mode;
    haus_matter_limit_t limit_kind;
    bool supports_ble_commissioning;
    bool supports_on_network_commissioning;
    uint32_t estimated_peak_ram_kib;
} haus_matter_admission_t;

haus_matter_admission_t haus_matter_controller_evaluate(uint32_t flash_mib, uint32_t psram_mib,
                                                        uint32_t free_internal_kib, uint32_t ota_slot_kib,
                                                        bool ble_commissioning_requested,
                                                        bool client_only_minimal_stack);
/** A client-only controller fits, with the OTA slot the flash size implies. */
bool haus_matter_controller_admit(uint32_t flash_mib, uint32_t psram_mib, uint32_t free_internal_kib);

#ifdef __cplusplus
}
#endif
