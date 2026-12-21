/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Shared HAUS <-> HomeKit (HAP-IP) characteristic/service mapping, permission enforcement,
 * value conversion, and bridged multi-accessory grouping (Phase 78 Wave 2G.1 §5.2).
 * Zero heap allocation, header-only C++23, fits 4 state slots/device on ESP32-WROOM-32.
 */

#pragma once

#include "haus/matter/caps.hpp"
#include "haus/net/hap.h"
#include "haus/runtime/hub.h"

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <optional>
#include <string_view>

namespace haus::hap_map {

inline constexpr std::uint8_t kPermRead = 1U;
inline constexpr std::uint8_t kPermWrite = 2U;
inline constexpr std::uint8_t kPermNotify = 4U;
inline constexpr std::uint8_t kPermHidden = 8U;
inline constexpr std::uint8_t kPermTimed = 16U;
inline constexpr std::uint8_t kPermAuth = 32U;

inline constexpr std::uint8_t kFmtBool = 1U;
inline constexpr std::uint8_t kFmtFloat = 7U;

/* Canonical HAP characteristic short UUIDs. */
inline constexpr std::uint32_t kCharOn = 0x25U;
inline constexpr std::uint32_t kCharActive = 0xB0U;
inline constexpr std::uint32_t kCharBrightness = 0x08U;
inline constexpr std::uint32_t kCharColorTemp = 0xCEU;
inline constexpr std::uint32_t kCharLockCur = 0x1DU;
inline constexpr std::uint32_t kCharLockTarget = 0x1EU;
inline constexpr std::uint32_t kCharCurrentTemp = 0x11U;
inline constexpr std::uint32_t kCharTargetTemp = 0x35U;
inline constexpr std::uint32_t kCharTargetHvacMode = 0x33U;
inline constexpr std::uint32_t kCharCurrentHumidity = 0x10U;
inline constexpr std::uint32_t kCharMotion = 0x22U;
inline constexpr std::uint32_t kCharOccupancy = 0x71U;
inline constexpr std::uint32_t kCharContact = 0x6AU;
inline constexpr std::uint32_t kCharLeak = 0x70U;
inline constexpr std::uint32_t kCharCurPosition = 0x6DU;
inline constexpr std::uint32_t kCharTargetPosition = 0x7CU;
inline constexpr std::uint32_t kCharFanSpeed = 0x29U;

/* Canonical HAP service short UUIDs. */
inline constexpr std::uint32_t kSvcLightbulb = 0x43U;
inline constexpr std::uint32_t kSvcOutlet = 0x47U;
inline constexpr std::uint32_t kSvcSwitch = 0x49U;
inline constexpr std::uint32_t kSvcLock = 0x45U;
inline constexpr std::uint32_t kSvcThermostat = 0x4AU;
inline constexpr std::uint32_t kSvcFan = 0x40U;
inline constexpr std::uint32_t kSvcFanV2 = 0xB7U;
inline constexpr std::uint32_t kSvcWindowCovering = 0x8CU;

inline constexpr std::uint8_t kCatSwitch = 0U;
inline constexpr std::uint8_t kCatLight = 1U;
inline constexpr std::uint8_t kCatOutlet = 2U;
inline constexpr std::uint8_t kCatSensor = 3U;
inline constexpr std::uint8_t kCatLock = 4U;
inline constexpr std::uint8_t kCatThermostat = 5U;
inline constexpr std::uint8_t kCatFan = 6U;
inline constexpr std::uint8_t kCatCover = 7U;

struct Binding {
    std::uint64_t iid = 0U;
    std::uint64_t service_iid = 0U;
    std::uint32_t char_type = 0U;
    std::uint32_t service_type = 0U;
    std::uint8_t format = 0U;
    std::uint8_t perms = 0U;
    std::uint8_t prop_slot = 0U;
    std::uint8_t cap_kind = 0U; // 1=on_off,2=bri,3=ct,4=lock,5=temp,6=hum,7=motion,8=contact,9=cover,10=therm,11=fan
    bool canRead() const { return (perms & kPermRead) != 0U; }
    bool canWrite() const { return (perms & kPermWrite) != 0U && (perms & (kPermTimed | kPermAuth)) == 0U; }
    bool canNotify() const { return (perms & kPermNotify) != 0U; }
};

struct DevBindings {
    std::uint64_t aid = 1U;
    std::uint8_t category = kCatSwitch;
    std::uint8_t count = 0U;
    std::uint32_t cap_mask = 0U;
    Binding items[4]{};
};

constexpr const char *categoryName(std::uint8_t cat) {
    switch (cat) {
    case kCatLight: return "light";
    case kCatOutlet: return "outlet";
    case kCatSensor: return "sensor";
    case kCatLock: return "lock";
    case kCatThermostat: return "thermostat";
    case kCatFan: return "fan";
    case kCatCover: return "cover";
    default: return "switch";
    }
}

/** Parses decimal integer or fixed-point float text ("21.5" -> 2150) into centi-units (no strtod). */
inline std::optional<std::int32_t> parseScaled100(std::string_view s) {
    if (s.empty()) return std::nullopt;
    std::size_t i = 0U;
    bool neg = false;
    if (s[i] == '-') {
        neg = true;
        ++i;
    } else if (s[i] == '+') {
        ++i;
    }
    if (i >= s.size() || s[i] < '0' || s[i] > '9') return std::nullopt;
    std::int64_t whole = 0;
    while (i < s.size() && s[i] >= '0' && s[i] <= '9') {
        whole = whole * 10 + (s[i++] - '0');
        if (whole > 1000000) return std::nullopt;
    }
    std::int64_t frac = 0;
    if (i < s.size() && s[i] == '.') {
        ++i;
        int scale = 10;
        while (i < s.size() && s[i] >= '0' && s[i] <= '9') {
            if (scale > 0) {
                frac += (s[i] - '0') * scale;
                scale /= 10;
            }
            ++i;
        }
    }
    if (i != s.size()) return std::nullopt;
    const std::int64_t res = whole * 100 + frac;
    return static_cast<std::int32_t>(neg ? -res : res);
}

inline std::optional<std::int32_t> hapValueToHaus(const Binding &b, const haus_hap_value_t &v) {
    auto asInt = [&]() -> std::optional<std::int32_t> {
        if (v.kind == HAUS_HAP_VALUE_BOOL) return v.flag ? 1 : 0;
        if (v.kind == HAUS_HAP_VALUE_INT) {
            if (v.integer < INT32_MIN || v.integer > INT32_MAX) return std::nullopt;
            return static_cast<std::int32_t>(v.integer);
        }
        if (v.kind == HAUS_HAP_VALUE_NUMBER && v.text != nullptr) {
            const auto sc = parseScaled100(std::string_view(v.text, v.text_len));
            return sc ? std::optional<std::int32_t>(*sc / 100) : std::nullopt;
        }
        return std::nullopt;
    };
    switch (b.char_type) {
    case kCharOn:
    case kCharActive:
    case kCharMotion:
    case kCharOccupancy:
    case kCharContact:
    case kCharLeak: {
        const auto iv = asInt();
        return iv ? std::optional<std::int32_t>(*iv != 0 ? 1 : 0) : std::nullopt;
    }
    case kCharBrightness: {
        const auto iv = asInt();
        if (!iv) return std::nullopt;
        const int pct = std::clamp<int>(*iv, 0, 100);
        return static_cast<std::int32_t>((pct * 255 + 50) / 100);
    }
    case kCharColorTemp: {
        const auto iv = asInt();
        if (!iv || *iv <= 0) return std::nullopt;
        return static_cast<std::int32_t>(1000000 / *iv);
    }
    case kCharCurrentTemp:
    case kCharTargetTemp:
    case kCharCurrentHumidity: {
        if (v.kind == HAUS_HAP_VALUE_INT) {
            if (v.integer < -1000000 || v.integer > 1000000) return std::nullopt;
            return static_cast<std::int32_t>(v.integer * 100);
        }
        if (v.kind == HAUS_HAP_VALUE_NUMBER && v.text != nullptr)
            return parseScaled100(std::string_view(v.text, v.text_len));
        return std::nullopt;
    }
    case kCharLockCur:
    case kCharLockTarget: {
        const auto iv = asInt();
        return iv ? std::optional<std::int32_t>(*iv == 1 ? 1 : 0) : std::nullopt;
    }
    case kCharCurPosition:
    case kCharTargetPosition:
    case kCharFanSpeed: {
        const auto iv = asInt();
        return iv ? std::optional<std::int32_t>(std::clamp<int>(*iv, 0, 100)) : std::nullopt;
    }
    case kCharTargetHvacMode: return asInt();
    default: return asInt();
    }
}

/** Finds the writable binding matching a Haus command and encodes the validated HAP value. */
inline const Binding *encodeCommandForHap(const DevBindings &db, std::uint16_t cmdId, std::int32_t arg, bool toggleOn,
                                          haus_hap_value_t &outVal, char *numBuf = nullptr, std::size_t numCap = 0U) {
    outVal = haus_hap_value_t{};
    auto findByType = [&](std::uint32_t ct) -> const Binding * {
        const std::uint8_t lim = db.count <= 4U ? db.count : 4U;
        for (std::uint8_t i = 0U; i < lim; ++i)
            if (db.items[i].char_type == ct && db.items[i].canWrite()) return &db.items[i];
        return nullptr;
    };
    if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE) {
        const Binding *b = findByType(kCharOn);
        if (!b) b = findByType(kCharActive);
        if (!b) return nullptr;
        const bool on = cmdId == HAUS_CMD_TOGGLE ? toggleOn : (arg != 0);
        if (b->format == kFmtBool) {
            outVal.kind = HAUS_HAP_VALUE_BOOL;
            outVal.flag = on;
        } else {
            outVal.kind = HAUS_HAP_VALUE_INT;
            outVal.integer = on ? 1 : 0;
        }
        return b;
    }
    if (cmdId == HAUS_CMD_SET_LEVEL) {
        const Binding *b = findByType(kCharBrightness);
        if (!b) return nullptr;
        outVal.kind = HAUS_HAP_VALUE_INT;
        outVal.integer = (std::clamp<int>(arg, 0, 255) * 100 + 127) / 255;
        return b;
    }
    if (cmdId == HAUS_CMD_SET_COLOR_TEMP) {
        const Binding *b = findByType(kCharColorTemp);
        if (!b || arg < 1500 || arg > 9000) return nullptr;
        outVal.kind = HAUS_HAP_VALUE_INT;
        outVal.integer = std::clamp<int>(1000000 / arg, 50, 500);
        return b;
    }
    if (cmdId == HAUS_CMD_SET_LOCK) {
        const Binding *b = findByType(kCharLockTarget);
        if (!b) return nullptr;
        outVal.kind = HAUS_HAP_VALUE_INT;
        outVal.integer = arg != 0 ? 1 : 0;
        return b;
    }
    if (cmdId == HAUS_CMD_SET_COVER_POS) {
        const Binding *b = findByType(kCharTargetPosition);
        if (!b || arg < 0) return nullptr;
        outVal.kind = HAUS_HAP_VALUE_INT;
        outVal.integer = std::clamp<int>(arg, 0, 100);
        return b;
    }
    if (cmdId == HAUS_CMD_SET_FAN_SPEED) {
        const Binding *b = findByType(kCharFanSpeed);
        if (!b) return nullptr;
        outVal.kind = HAUS_HAP_VALUE_INT;
        outVal.integer = std::clamp<int>(arg, 0, 100);
        return b;
    }
    if (cmdId == HAUS_CMD_SET_THERMOSTAT_MODE) {
        const Binding *b = findByType(kCharTargetHvacMode);
        if (!b) return nullptr;
        outVal.kind = HAUS_HAP_VALUE_INT;
        outVal.integer = std::clamp<int>(arg, 0, 3);
        return b;
    }
    if (cmdId == HAUS_CMD_SET_THERMOSTAT_TEMP) {
        const Binding *b = findByType(kCharTargetTemp);
        if (!b) return nullptr;
        const int clamped = std::clamp<int>(arg, 500, 3800);
        if (numBuf != nullptr && numCap >= 8U) {
            const int n = std::snprintf(numBuf, numCap, "%d.%02d", clamped / 100, (clamped < 0 ? -clamped : clamped) % 100);
            if (n > 0 && static_cast<std::size_t>(n) < numCap) {
                outVal.kind = HAUS_HAP_VALUE_NUMBER;
                outVal.text = numBuf;
                outVal.text_len = static_cast<std::size_t>(n);
                return b;
            }
        }
        outVal.kind = HAUS_HAP_VALUE_INT;
        outVal.integer = clamped / 100;
        return b;
    }
    return nullptr;
}

inline bool classifyChar(const haus_hap_characteristic_t &c, Binding &out, std::uint32_t &capBit, std::uint8_t &cat) {
    if ((c.perms & kPermHidden) != 0U || c.type == 0U) return false;
    out = Binding{};
    out.iid = c.iid;
    out.service_iid = c.service_iid;
    out.char_type = c.type;
    out.service_type = c.service;
    out.format = c.format;
    out.perms = c.perms;
    capBit = 0U;
    switch (c.type) {
    case kCharOn:
    case kCharActive:
        out.cap_kind = 1U;
        out.prop_slot = HAUS_PROP_ON_OFF;
        capBit = matter::kCapOnOff;
        cat = c.service == kSvcLightbulb ? kCatLight : (c.service == kSvcOutlet ? kCatOutlet : kCatSwitch);
        return true;
    case kCharBrightness:
        out.cap_kind = 2U;
        out.prop_slot = HAUS_PROP_LEVEL;
        capBit = matter::kCapLevel;
        cat = kCatLight;
        return true;
    case kCharColorTemp:
        out.cap_kind = 3U;
        out.prop_slot = HAUS_PROP_COLOR_K;
        capBit = matter::kCapColorTemp;
        cat = kCatLight;
        return true;
    case kCharLockCur:
    case kCharLockTarget:
        out.cap_kind = 4U;
        out.prop_slot = c.type == kCharLockTarget ? 0xFFU : 0U;
        capBit = matter::kCapLock;
        cat = kCatLock;
        return true;
    case kCharCurrentTemp:
        out.cap_kind = 5U;
        out.prop_slot = 0U;
        capBit = matter::kCapTemp;
        cat = c.service == kSvcThermostat ? kCatThermostat : kCatSensor;
        return true;
    case kCharTargetTemp:
        out.cap_kind = 10U;
        out.prop_slot = 1U;
        capBit = matter::kCapThermostat;
        cat = kCatThermostat;
        return true;
    case kCharTargetHvacMode:
        out.cap_kind = 10U;
        out.prop_slot = 2U;
        capBit = matter::kCapThermostat;
        cat = kCatThermostat;
        return true;
    case kCharCurrentHumidity:
        out.cap_kind = 6U;
        out.prop_slot = c.service == kSvcThermostat ? 3U : 1U;
        capBit = matter::kCapHumidity;
        cat = kCatSensor;
        return true;
    case kCharMotion:
    case kCharOccupancy:
        out.cap_kind = 7U;
        out.prop_slot = 0U;
        capBit = matter::kCapOccupancy;
        cat = kCatSensor;
        return true;
    case kCharContact:
    case kCharLeak:
        out.cap_kind = 8U;
        out.prop_slot = 0U;
        capBit = matter::kCapContact;
        cat = kCatSensor;
        return true;
    case kCharCurPosition:
    case kCharTargetPosition:
        out.cap_kind = 9U;
        out.prop_slot = c.type == kCharTargetPosition ? 0xFFU : 0U;
        capBit = matter::kCapCover;
        cat = kCatCover;
        return true;
    case kCharFanSpeed:
        out.cap_kind = 11U;
        out.prop_slot = 1U;
        capBit = matter::kCapFan;
        cat = kCatFan;
        return true;
    default: return false;
    }
}

/** Groups a /accessories characteristic table into per-aid logical devices (bridged-accessory aware). */
inline std::size_t groupAccessories(const haus_hap_characteristic_t *chars, std::size_t count, DevBindings *outDevs,
                                    std::size_t maxDevs) {
    std::size_t devCount = 0U;
    for (std::size_t i = 0U; i < count; ++i) {
        Binding b{};
        std::uint32_t capBit = 0U;
        std::uint8_t cat = kCatSwitch;
        if (!classifyChar(chars[i], b, capBit, cat)) continue;
        DevBindings *slot = nullptr;
        for (std::size_t d = 0U; d < devCount; ++d) {
            if (outDevs[d].aid == chars[i].aid) {
                slot = &outDevs[d];
                break;
            }
        }
        if (slot == nullptr) {
            if (devCount >= maxDevs) continue;
            slot = &outDevs[devCount++];
            *slot = DevBindings{};
            slot->aid = chars[i].aid;
            slot->category = cat;
        }
        if (cat == kCatLight || cat == kCatThermostat || cat == kCatLock || cat == kCatCover || cat == kCatFan)
            slot->category = cat;
        bool dup = false;
        for (std::uint8_t k = 0U; k < slot->count; ++k) {
            if (slot->items[k].char_type == b.char_type) {
                dup = true;
                break;
            }
        }
        if (!dup && slot->count < 4U) {
            if (b.char_type == kCharCurrentHumidity && (slot->cap_mask & matter::kCapThermostat) != 0U)
                b.prop_slot = 3U;
            slot->items[slot->count++] = b;
            slot->cap_mask |= capBit;
        }
    }
    return devCount;
}

} // namespace haus::hap_map
