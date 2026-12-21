/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Matter cluster/device-type capability mapping and IPv4/IPv6 literal parsing for Native Core.
 * Zero heap allocation, header-only C++23, compact for ESP32-WROOM-32 (4 state slots/endpoint).
 */

#pragma once

#include "haus/policy.h"

#include <cstdint>
#include <cstring>
#include <string_view>

namespace haus::matter {

/* Capability bitmask persisted in HAUS_REC_DEVICE (bytes 116..119) for Matter endpoints. */
inline constexpr std::uint32_t kCapOnOff = 1U << 0;
inline constexpr std::uint32_t kCapLevel = 1U << 1;
inline constexpr std::uint32_t kCapColorTemp = 1U << 2;
inline constexpr std::uint32_t kCapColorHsv = 1U << 3;
inline constexpr std::uint32_t kCapPowerW = 1U << 4;
inline constexpr std::uint32_t kCapTemp = 1U << 5;
inline constexpr std::uint32_t kCapHumidity = 1U << 6;
inline constexpr std::uint32_t kCapOccupancy = 1U << 7;
inline constexpr std::uint32_t kCapContact = 1U << 8;
inline constexpr std::uint32_t kCapCover = 1U << 9;
inline constexpr std::uint32_t kCapThermostat = 1U << 10;
inline constexpr std::uint32_t kCapFan = 1U << 11;
inline constexpr std::uint32_t kCapIlluminance = 1U << 12;
inline constexpr std::uint32_t kCapLock = 1U << 13;

/* Standard Matter cluster IDs supported by the Nano controller. */
inline constexpr std::uint32_t kClusterDescriptor = 0x001DU;
inline constexpr std::uint32_t kClusterOnOff = 0x0006U;
inline constexpr std::uint32_t kClusterLevelControl = 0x0008U;
inline constexpr std::uint32_t kClusterBooleanState = 0x0045U;
inline constexpr std::uint32_t kClusterElectricalPower = 0x0090U;
inline constexpr std::uint32_t kClusterWindowCovering = 0x0102U;
inline constexpr std::uint32_t kClusterThermostat = 0x0201U;
inline constexpr std::uint32_t kClusterFanControl = 0x0202U;
inline constexpr std::uint32_t kClusterColorControl = 0x0300U;
inline constexpr std::uint32_t kClusterIlluminance = 0x0400U;
inline constexpr std::uint32_t kClusterTemperature = 0x0402U;
inline constexpr std::uint32_t kClusterHumidity = 0x0405U;
inline constexpr std::uint32_t kClusterOccupancy = 0x0406U;

/* Standard Matter device type IDs. */
inline constexpr std::uint32_t kDtOnOffLight = 0x0100U;
inline constexpr std::uint32_t kDtDimmableLight = 0x0101U;
inline constexpr std::uint32_t kDtColorTempLight = 0x010CU;
inline constexpr std::uint32_t kDtExtendedColorLight = 0x010DU;
inline constexpr std::uint32_t kDtOnOffPlug = 0x010AU;
inline constexpr std::uint32_t kDtDimmablePlug = 0x010BU;
inline constexpr std::uint32_t kDtOnOffLightSwitch = 0x0103U;
inline constexpr std::uint32_t kDtDimmerSwitch = 0x0104U;
inline constexpr std::uint32_t kDtColorDimmerSwitch = 0x0105U;
inline constexpr std::uint32_t kDtContactSensor = 0x0015U;
inline constexpr std::uint32_t kDtTempSensor = 0x0302U;
inline constexpr std::uint32_t kDtHumiditySensor = 0x0307U;
inline constexpr std::uint32_t kDtOccupancySensor = 0x0107U;
inline constexpr std::uint32_t kDtLightSensor = 0x0106U;
inline constexpr std::uint32_t kDtThermostat = 0x0301U;
inline constexpr std::uint32_t kDtFan = 0x002BU;
inline constexpr std::uint32_t kDtWindowCovering = 0x0202U;

constexpr std::uint32_t capMaskForCluster(std::uint32_t clusterId, std::uint32_t deviceType = 0U) {
    switch (clusterId) {
    case kClusterOnOff: return kCapOnOff;
    case kClusterLevelControl: return kCapLevel;
    case kClusterColorControl:
        if (deviceType == kDtColorTempLight) return kCapColorTemp;
        if (deviceType == kDtExtendedColorLight) return kCapColorTemp | kCapColorHsv;
        return kCapColorTemp | kCapColorHsv;
    case kClusterElectricalPower: return kCapPowerW;
    case kClusterTemperature: return kCapTemp;
    case kClusterHumidity: return kCapHumidity;
    case kClusterOccupancy: return kCapOccupancy;
    case kClusterBooleanState: return kCapContact;
    case kClusterWindowCovering: return kCapCover;
    case kClusterThermostat: return kCapThermostat;
    case kClusterFanControl: return kCapFan;
    case kClusterIlluminance: return kCapIlluminance;
    default: return 0U;
    }
}

constexpr const char *categoryFor(std::uint32_t deviceType, std::uint32_t capMask) {
    switch (deviceType) {
    case kDtOnOffLight:
    case kDtDimmableLight:
    case kDtColorTempLight:
    case kDtExtendedColorLight: return "light";
    case kDtOnOffPlug:
    case kDtDimmablePlug: return "outlet";
    case kDtThermostat: return "thermostat";
    case kDtFan: return "fan";
    case kDtWindowCovering: return "cover";
    case kDtContactSensor:
    case kDtTempSensor:
    case kDtHumiditySensor:
    case kDtOccupancySensor:
    case kDtLightSensor: return "sensor";
    default: break;
    }
    if ((capMask & kCapThermostat) != 0U) return "thermostat";
    if ((capMask & kCapFan) != 0U) return "fan";
    if ((capMask & kCapCover) != 0U) return "cover";
    if ((capMask & (kCapColorTemp | kCapColorHsv | kCapLevel)) != 0U) return "light";
    if ((capMask & (kCapTemp | kCapHumidity | kCapOccupancy | kCapContact | kCapIlluminance)) != 0U &&
        (capMask & kCapOnOff) == 0U)
        return "sensor";
    if ((capMask & kCapPowerW) != 0U) return "outlet";
    return "switch";
}

constexpr bool isSensorOnly(std::uint32_t capMask) {
    const std::uint32_t actuators = kCapOnOff | kCapLevel | kCapColorTemp | kCapColorHsv | kCapCover | kCapThermostat | kCapFan;
    return (capMask & actuators) == 0U &&
           (capMask & (kCapTemp | kCapHumidity | kCapOccupancy | kCapContact | kCapIlluminance | kCapPowerW)) != 0U;
}

/** Deterministic 4-slot property mapping compatible with HAUS_PROP_ON_OFF/LEVEL/POWER_W/COLOR_K. */
constexpr std::uint8_t propSlotForCap(std::uint32_t capMask, std::uint32_t singleCap) {
    if ((capMask & (kCapOnOff | kCapLevel | kCapColorTemp | kCapColorHsv | kCapLock)) != 0U) {
        if (singleCap == kCapOnOff || singleCap == kCapLock) return 0U;
        if (singleCap == kCapLevel) return 1U;
        if (singleCap == kCapColorHsv) return 2U;
        if (singleCap == kCapPowerW) return (capMask & kCapColorHsv) != 0U ? 3U : 2U;
        if (singleCap == kCapColorTemp) return 3U;
    }
    if ((capMask & kCapThermostat) != 0U) {
        if (singleCap == kCapTemp) return 0U;       // local temp (centi-C)
        if (singleCap == kCapThermostat) return 1U; // target setpoint (centi-C)
        if (singleCap == kCapHumidity) return 3U;   // optional humidity (centi-%)
        return 2U;                                  // system mode
    }
    if ((capMask & kCapCover) != 0U) return singleCap == kCapCover ? 0U : 1U;
    if ((capMask & kCapFan) != 0U) return singleCap == kCapFan ? 1U : 0U;
    // Sensor endpoints: pack up to 4 present sensor capabilities in fixed deterministic order.
    std::uint8_t slot = 0U;
    constexpr std::uint32_t kOrder[6] = {kCapTemp, kCapHumidity, kCapOccupancy, kCapContact, kCapIlluminance, kCapPowerW};
    for (const std::uint32_t c : kOrder) {
        if (c == singleCap) return slot < 4U ? slot : 3U;
        if ((capMask & c) != 0U && slot < 3U) ++slot;
    }
    return 0U;
}

/** Parses an IPv4 dotted-quad OR IPv6 literal (with optional [brackets] and %scope) into haus_net_addr_t. */
inline bool parseIpLiteral(std::string_view raw, std::uint16_t port, haus_net_addr_t &out) {
    std::memset(&out, 0, sizeof out);
    if (raw.empty() || port == 0U) return false;
    if (raw.front() == '[' && raw.back() == ']' && raw.size() > 2U) raw = raw.substr(1U, raw.size() - 2U);
    if (raw.find(':') == std::string_view::npos) {
        std::uint8_t b[4]{};
        std::size_t idx = 0U, cur = 0U;
        bool hasDigit = false;
        for (const char c : raw) {
            if (c == '.') {
                if (!hasDigit || idx >= 3U || cur > 255U) return false;
                b[idx++] = static_cast<std::uint8_t>(cur);
                cur = 0U;
                hasDigit = false;
            } else if (c >= '0' && c <= '9') {
                cur = cur * 10U + static_cast<std::size_t>(c - '0');
                if (cur > 255U) return false;
                hasDigit = true;
            } else {
                return false;
            }
        }
        if (!hasDigit || idx != 3U) return false;
        b[3] = static_cast<std::uint8_t>(cur);
        out = haus_addr_ipv4(b[0], b[1], b[2], b[3], port);
        return true;
    }
    std::uint32_t scope = 0U;
    const std::size_t pct = raw.find('%');
    if (pct != std::string_view::npos) {
        const std::string_view sc = raw.substr(pct + 1U);
        raw = raw.substr(0U, pct);
        if (raw.empty() || sc.empty()) return false;
        std::uint64_t acc = 0U;
        bool numeric = true;
        for (const char c : sc) {
            if (c < '0' || c > '9') {
                numeric = false;
                break;
            }
            acc = acc * 10ULL + static_cast<std::uint64_t>(c - '0');
            if (acc > UINT32_MAX) return false;
        }
        scope = numeric ? static_cast<std::uint32_t>(acc) : 1U;
    }
    if (raw.empty()) return false;
    std::uint16_t head[8]{}, tail[8]{};
    std::size_t hn = 0U, tn = 0U;
    bool seenDouble = false;
    std::size_t i = 0U;
    if (raw.size() >= 2U && raw[0] == ':' && raw[1] == ':') {
        seenDouble = true;
        i = 2U;
    } else if (raw[0] == ':') {
        return false;
    }
    while (i < raw.size()) {
        std::uint32_t val = 0U;
        std::size_t digits = 0U;
        while (i < raw.size() && raw[i] != ':') {
            const char c = raw[i++];
            const int d = (c >= '0' && c <= '9')   ? (c - '0')
                          : (c >= 'a' && c <= 'f') ? (c - 'a' + 10)
                          : (c >= 'A' && c <= 'F') ? (c - 'A' + 10)
                                                   : -1;
            if (d < 0 || ++digits > 4U) return false;
            val = (val << 4U) | static_cast<std::uint32_t>(d);
        }
        if (digits == 0U) return false;
        if (!seenDouble) {
            if (hn >= 8U) return false;
            head[hn++] = static_cast<std::uint16_t>(val);
        } else {
            if (tn >= 8U) return false;
            tail[tn++] = static_cast<std::uint16_t>(val);
        }
        if (i == raw.size()) break;
        if (raw[i] != ':') return false;
        ++i;
        if (i < raw.size() && raw[i] == ':') {
            if (seenDouble) return false;
            seenDouble = true;
            ++i;
        } else if (i == raw.size()) {
            return false;
        }
    }
    if ((!seenDouble && hn != 8U) || (seenDouble && hn + tn > 7U)) return false;
    std::uint8_t v6[16]{};
    for (std::size_t k = 0U; k < hn; ++k) {
        v6[2U * k] = static_cast<std::uint8_t>(head[k] >> 8U);
        v6[2U * k + 1U] = static_cast<std::uint8_t>(head[k] & 0xFFU);
    }
    const std::size_t tailStart = 8U - tn;
    for (std::size_t k = 0U; k < tn; ++k) {
        v6[2U * (tailStart + k)] = static_cast<std::uint8_t>(tail[k] >> 8U);
        v6[2U * (tailStart + k) + 1U] = static_cast<std::uint8_t>(tail[k] & 0xFFU);
    }
    out = haus_addr_ipv6(v6, scope, port);
    return true;
}

} // namespace haus::matter
