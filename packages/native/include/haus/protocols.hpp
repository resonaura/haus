/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Local protocols of the shared native core (Phase 78 §5.2): the device registry, HAP TLV8
 * validation and lookup, and the Matter controller admission model. The registry is generic over
 * its storage: the fixed C struct on Nano/Mini, a table sized at runtime on hosts
 * (haus/host/protocols.hpp). No heap, exceptions or RTTI in this header.
 */

#pragma once

#include "haus/policy.hpp"
#include "haus/protocols.h"

#include <algorithm>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>

namespace haus::protocols {

/** Device slots and the number ever added. */
template <typename R>
concept Registry = requires(R &r) {
    std::span<haus_local_device_t>(r.slots);
    { r.count } -> std::convertible_to<std::uint32_t>;
};

constexpr std::uint32_t requiredCap(haus_local_proto_t proto) {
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
    case HAUS_PROTO_ESPHOME:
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

template <Registry R> constexpr void reset(R &r) {
    for (haus_local_device_t &d : r.slots) d = haus_local_device_t{};
    r.count = 0U;
}

namespace detail {

/** Copies at most 23 bytes and a terminator (bytes after it keep their value, as with snprintf). */
constexpr void copyId(char (&dst)[HAUS_STABLE_ID_BYTES], std::string_view id) {
    const std::size_t kept = std::min<std::size_t>(id.size(), HAUS_STABLE_ID_BYTES - 1U);
    std::copy_n(id.begin(), kept, dst);
    dst[kept] = '\0';
}

} // namespace detail

/**
 * Adds the device, or updates its protocol, address and stable id. False for invalid input,
 * an address the policy denies for the protocol, or a full registry.
 */
template <Registry R>
constexpr bool upsert(R &r, const haus_net_policy_t &policy, std::uint32_t device, haus_local_proto_t proto,
                      const haus_net_addr_t &addr, std::string_view stableId) {
    if (device == 0U || proto == HAUS_PROTO_NONE || addr.port == 0U || stableId.empty()) return false;
    if (!net::allowed(policy, addr, requiredCap(proto))) return false;
    const std::size_t slots = std::size(r.slots);
    std::size_t free = slots;
    for (std::size_t i = 0; i < slots; ++i) {
        haus_local_device_t &d = r.slots[i];
        if (d.in_use != 0U && d.device_id == device) {
            d.proto = static_cast<std::uint8_t>(proto);
            d.addr = addr;
            detail::copyId(d.stable_id, stableId);
            return true;
        }
        if (d.in_use == 0U && free == slots) free = i;
    }
    if (free == slots) return false;
    haus_local_device_t &d = r.slots[free];
    d = haus_local_device_t{};
    d.in_use = 1U;
    d.proto = static_cast<std::uint8_t>(proto);
    d.online = 1U;
    d.device_id = device;
    d.addr = addr;
    detail::copyId(d.stable_id, stableId);
    ++r.count;
    return true;
}

// HAP TLV8: items of tag, length (0..255) and value.

constexpr bool tlv8Valid(std::span<const std::uint8_t> buf) {
    std::size_t pos = 0U;
    while (pos < buf.size()) {
        if (buf.size() - pos < 2U) return false;
        const std::size_t length = buf[pos + 1U];
        pos += 2U;
        if (buf.size() - pos < length) return false;
        pos += length;
    }
    return true;
}

/** The value of the first item with `tag` in a valid buffer. */
constexpr std::optional<std::span<const std::uint8_t>> tlv8Find(std::span<const std::uint8_t> buf, std::uint8_t tag) {
    if (!tlv8Valid(buf)) return std::nullopt;
    for (std::size_t pos = 0U; pos < buf.size();) {
        const std::uint8_t t = buf[pos];
        const std::size_t length = buf[pos + 1U];
        pos += 2U;
        if (t == tag) return buf.subspan(pos, length);
        pos += length;
    }
    return std::nullopt;
}

// Matter controller admission. Budgets come from measured ESP-Matter builds: a full controller
// with BLE needs a ~1.65-2.1 MiB OTA slot and a ~240 KiB heap peak with NimBLE active; a minimal
// client-only controller (no BLE RAM, no server data model, commissioning arena released after
// CASE) fits a ~1.25-1.45 MiB slot with 128 KiB internal heap or PSRAM.

namespace detail {

constexpr haus_matter_admission_t unavailable(std::uint32_t peak, haus_matter_limit_t limit) {
    haus_matter_admission_t out{};
    out.mode = HAUS_MATTER_MODE_UNAVAILABLE;
    out.limit_kind = limit;
    out.estimated_peak_ram_kib = peak;
    return out;
}

constexpr haus_matter_admission_t available(std::uint32_t peak, haus_matter_mode_t mode) {
    haus_matter_admission_t out{};
    out.mode = mode;
    out.limit_kind = HAUS_MATTER_LIMIT_NONE;
    out.supports_ble_commissioning = mode == HAUS_MATTER_MODE_FULL_BLE;
    out.supports_on_network_commissioning = true;
    out.estimated_peak_ram_kib = peak;
    return out;
}

} // namespace detail

constexpr haus_matter_admission_t evaluate(std::uint32_t flashMib, std::uint32_t psramMib, std::uint32_t freeKib,
                                           std::uint32_t slotKib, bool ble, bool clientOnly) {
    if (ble) {
        if (slotKib < 1900U || flashMib < 8U) return detail::unavailable(260U, HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA);
        if (psramMib < 2U && freeKib < 260U) return detail::unavailable(260U, HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK);
        return detail::available(260U, HAUS_MATTER_MODE_FULL_BLE);
    }
    if (clientOnly) {
        if (slotKib < 1280U) return detail::unavailable(128U, HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA);
        if (psramMib == 0U && freeKib < 128U) return detail::unavailable(128U, HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK);
        return detail::available(128U, HAUS_MATTER_MODE_ON_NETWORK_CLIENT);
    }
    // The upstream controller keeps its server footprint even without BLE.
    if (slotKib < 1600U || (psramMib < 2U && freeKib < 210U))
        return detail::unavailable(210U, HAUS_MATTER_LIMIT_SDK_OVERHEAD);
    return detail::available(210U, HAUS_MATTER_MODE_ON_NETWORK_CLIENT);
}

/** A client-only controller fits, with the OTA slot the flash size implies. */
constexpr bool admit(std::uint32_t flashMib, std::uint32_t psramMib, std::uint32_t freeKib) {
    const std::uint32_t slotKib = flashMib >= 16U ? 4096U : flashMib >= 8U ? 3072U : 1536U;
    return evaluate(flashMib, psramMib, freeKib, slotKib, false, true).mode != HAUS_MATTER_MODE_UNAVAILABLE;
}

} // namespace haus::protocols
