/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HomeKit X-HM:// setup URI (Base36 45-bit payload + 4-char setupId) and setup PIN normalization
 * with banned weak-PIN rejection and BLE-only detection for non-BLE Nano Hubs.
 */

#pragma once

#include "haus/camera.hpp"
#include "haus/crypto/secure.hpp"

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string_view>

namespace haus::hap {

inline constexpr std::uint8_t kSetupFlagNfc = 0x01U;
inline constexpr std::uint8_t kSetupFlagIp = 0x02U;
inline constexpr std::uint8_t kSetupFlagBle = 0x04U;
inline constexpr std::uint8_t kSetupFlagWac = 0x08U;

struct SetupUri {
    char pin[11]{}; // "XXX-XX-XXX\0"
    char setup_id[5]{};
    std::uint16_t category = 0U;
    std::uint8_t flags = 0U;
    std::uint8_t version = 0U;
    bool ip_supported = false;
    bool ble_only = false;

    bool isCamera() const {
        for (const std::uint32_t c : camera::kCategories)
            if (category == c) return true;
        return false;
    }
    void scrub() {
        crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(pin), sizeof pin));
        crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(setup_id), sizeof setup_id));
    }
};

constexpr bool isBannedHapPinDigits(std::uint32_t d8) {
    if (d8 > 99999999U) return true;
    switch (d8) {
    case 0U:
    case 11111111U:
    case 22222222U:
    case 33333333U:
    case 44444444U:
    case 55555555U:
    case 66666666U:
    case 77777777U:
    case 88888888U:
    case 99999999U:
    case 12345678U:
    case 87654321U: return true;
    default: return false;
    }
}

/** Normalizes "XXX-XX-XXX", "XXXXXXXX", or "XXX XX XXX" into canonical "XXX-XX-XXX", rejecting banned PINs. */
inline bool normalizeSetupPin(std::string_view raw, char outPin[11]) {
    char digits[8]{};
    struct WipeDigits {
        char *p;
        ~WipeDigits() { crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(p), 8U)); }
    } wipeDigits{digits};
    std::size_t n = 0U;
    for (const char c : raw) {
        if (c == '-' || c == ' ') continue;
        if (c < '0' || c > '9' || n >= 8U) return false;
        digits[n++] = c;
    }
    if (n != 8U) return false;
    std::uint32_t val = 0U;
    for (std::size_t i = 0U; i < 8U; ++i) val = val * 10U + static_cast<std::uint32_t>(digits[i] - '0');
    if (isBannedHapPinDigits(val)) return false;
    outPin[0] = digits[0];
    outPin[1] = digits[1];
    outPin[2] = digits[2];
    outPin[3] = '-';
    outPin[4] = digits[3];
    outPin[5] = digits[4];
    outPin[6] = '-';
    outPin[7] = digits[5];
    outPin[8] = digits[6];
    outPin[9] = digits[7];
    outPin[10] = '\0';
    return true;
}

/** Decodes an "X-HM://<9-char-base36><4-char-setupId>" HomeKit setup URI. */
inline bool parseSetupUri(std::string_view raw, SetupUri &out) {
    out = SetupUri{};
    while (!raw.empty() && (raw.front() == ' ' || raw.front() == '\t')) raw.remove_prefix(1U);
    while (!raw.empty() && (raw.back() == ' ' || raw.back() == '\t' || raw.back() == '\r' || raw.back() == '\n'))
        raw.remove_suffix(1U);
    if (raw.size() < 20U || raw.size() > 32U) return false;
    auto eqIc = [](char a, char b) {
        if (a >= 'a' && a <= 'z') a = static_cast<char>(a - 'a' + 'A');
        return a == b;
    };
    if (!eqIc(raw[0], 'X') || raw[1] != '-' || !eqIc(raw[2], 'H') || !eqIc(raw[3], 'M') || raw[4] != ':' ||
        raw[5] != '/' || raw[6] != '/')
        return false;
    const std::string_view body = raw.substr(7U);
    if (body.size() != 13U) return false;
    std::uint64_t acc = 0U;
    for (std::size_t i = 0U; i < 9U; ++i) {
        char c = body[i];
        int d = -1;
        if (c >= '0' && c <= '9') d = c - '0';
        else if (c >= 'A' && c <= 'Z') d = 10 + (c - 'A');
        else if (c >= 'a' && c <= 'z') d = 10 + (c - 'a');
        else return false;
        acc = acc * 36ULL + static_cast<std::uint64_t>(d);
    }
    const std::uint32_t pinNum = static_cast<std::uint32_t>(acc & 0x7FFFFFFULL);
    if (isBannedHapPinDigits(pinNum)) return false;
    out.flags = static_cast<std::uint8_t>((acc >> 27U) & 0x0FU);
    out.category = static_cast<std::uint16_t>((acc >> 31U) & 0xFFU);
    out.version = static_cast<std::uint8_t>((acc >> 43U) & 0x07U);
    if (out.version != 0U || (acc >> 46U) != 0U) return false;
    out.ip_supported = (out.flags & kSetupFlagIp) != 0U || (out.flags & kSetupFlagWac) != 0U;
    out.ble_only = (out.flags & kSetupFlagBle) != 0U && !out.ip_supported;

    char d8[16]{};
    struct WipeD8 {
        char *p;
        ~WipeD8() { crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(p), 16U)); }
    } wipeD8{d8};
    std::snprintf(d8, sizeof d8, "%08u", static_cast<unsigned>(pinNum % 100000000U));
    out.pin[0] = d8[0];
    out.pin[1] = d8[1];
    out.pin[2] = d8[2];
    out.pin[3] = '-';
    out.pin[4] = d8[3];
    out.pin[5] = d8[4];
    out.pin[6] = '-';
    out.pin[7] = d8[5];
    out.pin[8] = d8[6];
    out.pin[9] = d8[7];
    out.pin[10] = '\0';
    for (std::size_t i = 0U; i < 4U; ++i) {
        char c = body[9U + i];
        if (!((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'))) return false;
        out.setup_id[i] = (c >= 'a' && c <= 'z') ? static_cast<char>(c - 'a' + 'A') : c;
    }
    out.setup_id[4] = '\0';
    return true;
}

} // namespace haus::hap
