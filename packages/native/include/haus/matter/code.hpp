/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Matter setup code parser (Core Specification §5.1.3 QR Base38 "MT:..." & §5.1.4 11/21-digit
 * manual pairing codes with Verhoeff-10 check digit and banned-passcode rejection).
 * Header-only C++23, zero heap allocation, no exceptions.
 */

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <string_view>

namespace haus::matter {

inline constexpr std::uint8_t kDiscSoftAp = 0x01U;
inline constexpr std::uint8_t kDiscBle = 0x02U;
inline constexpr std::uint8_t kDiscOnNetwork = 0x04U;

struct SetupCode {
    std::uint8_t version = 0U;
    std::uint16_t vendor_id = 0U;
    std::uint16_t product_id = 0U;
    std::uint8_t commissioning_flow = 0U;
    std::uint8_t discovery_caps = 0U;
    std::uint16_t discriminator = 0U;
    std::uint32_t passcode = 0U;
    bool is_short_discriminator = false;
    bool is_qr = false;
    bool has_vid_pid = false;

    constexpr bool isBleOnly() const {
        return is_qr && (discovery_caps & kDiscBle) != 0U && (discovery_caps & kDiscOnNetwork) == 0U;
    }
};

constexpr bool isValidPasscode(std::uint32_t pin) {
    if (pin == 0U || pin > 99999998U) return false;
    switch (pin) {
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
    case 87654321U: return false;
    default: return true;
    }
}

namespace detail {

inline constexpr std::uint8_t kVerhoeffD[10][10] = {
    {0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 2, 3, 4, 0, 6, 7, 8, 9, 5}, {2, 3, 4, 0, 1, 7, 8, 9, 5, 6},
    {3, 4, 0, 1, 2, 8, 9, 5, 6, 7}, {4, 0, 1, 2, 3, 9, 5, 6, 7, 8}, {5, 9, 8, 7, 6, 0, 4, 3, 2, 1},
    {6, 5, 9, 8, 7, 1, 0, 4, 3, 2}, {7, 6, 5, 9, 8, 2, 1, 0, 4, 3}, {8, 7, 6, 5, 9, 3, 2, 1, 0, 4},
    {9, 8, 7, 6, 5, 4, 3, 2, 1, 0},
};
inline constexpr std::uint8_t kVerhoeffP[8][10] = {
    {0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 5, 7, 6, 2, 8, 3, 0, 9, 4}, {5, 8, 0, 3, 7, 9, 6, 1, 4, 2},
    {8, 9, 1, 6, 0, 4, 3, 5, 2, 7}, {9, 4, 5, 3, 1, 2, 6, 8, 7, 0}, {4, 2, 8, 6, 5, 7, 3, 9, 0, 1},
    {2, 7, 9, 3, 8, 0, 6, 4, 1, 5}, {7, 0, 4, 6, 9, 1, 3, 2, 5, 8},
};
inline constexpr std::uint8_t kVerhoeffInv[10] = {0, 4, 3, 2, 1, 5, 6, 7, 8, 9};

constexpr bool validateVerhoeff(std::string_view digits) {
    if (digits.size() < 2U) return false;
    std::uint8_t c = 0U;
    for (std::size_t i = 0U; i < digits.size(); ++i) {
        const char ch = digits[digits.size() - 1U - i];
        if (ch < '0' || ch > '9') return false;
        c = kVerhoeffD[c][kVerhoeffP[i % 8U][static_cast<std::size_t>(ch - '0')]];
    }
    return c == 0U;
}

constexpr int base38Value(char ch) {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch >= 'A' && ch <= 'Z') return 10 + (ch - 'A');
    if (ch >= 'a' && ch <= 'z') return 10 + (ch - 'a');
    if (ch == '-') return 36;
    if (ch == '.') return 37;
    return -1;
}

constexpr std::uint32_t parseDigits(std::string_view s) {
    std::uint32_t v = 0U;
    for (const char c : s) v = v * 10U + static_cast<std::uint32_t>(c - '0');
    return v;
}

constexpr std::string_view trimSpaces(std::string_view s) {
    while (!s.empty() && (s.front() == ' ' || s.front() == '\t' || s.front() == '\r' || s.front() == '\n'))
        s.remove_prefix(1U);
    while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\r' || s.back() == '\n'))
        s.remove_suffix(1U);
    return s;
}

} // namespace detail

/** Computes the Verhoeff-10 check digit for a numeric payload string (helper for tests/vectors). */
constexpr char computeVerhoeffCheckDigit(std::string_view digits) {
    std::uint8_t c = 0U;
    for (std::size_t i = 0U; i < digits.size(); ++i) {
        const char ch = digits[digits.size() - 1U - i];
        if (ch < '0' || ch > '9') return '\0';
        c = detail::kVerhoeffD[c][detail::kVerhoeffP[(i + 1U) % 8U][static_cast<std::size_t>(ch - '0')]];
    }
    return static_cast<char>('0' + detail::kVerhoeffInv[c]);
}

/** Parses a Matter QR ("MT:...") payload (Core Spec §5.1.3). */
constexpr bool parseQrPayload(std::string_view raw, SetupCode &out) {
    out = SetupCode{};
    raw = detail::trimSpaces(raw);
    if (raw.size() < 22U || raw.size() > 96U) return false;
    if ((raw[0] != 'M' && raw[0] != 'm') || (raw[1] != 'T' && raw[1] != 't') || raw[2] != ':') return false;
    const std::string_view body = raw.substr(3U);

    // Base38 decode (up to 64 bytes — standard 88-bit payload is 11 bytes / 19 chars).
    std::array<std::uint8_t, 64> bytes{};
    std::size_t byteLen = 0U;
    std::size_t i = 0U;
    while (i < body.size()) {
        const std::size_t rem = body.size() - i;
        std::size_t chars = 0U, outBytes = 0U;
        if (rem >= 5U) {
            chars = 5U;
            outBytes = 3U;
        } else if (rem == 4U) {
            chars = 4U;
            outBytes = 2U;
        } else if (rem == 2U) {
            chars = 2U;
            outBytes = 1U;
        } else {
            return false; // Invalid Base38 chunk length (1 or 3).
        }
        std::uint32_t val = 0U;
        std::uint32_t mult = 1U;
        for (std::size_t c = 0U; c < chars; ++c) {
            const int d = detail::base38Value(body[i + c]);
            if (d < 0) return false;
            val += static_cast<std::uint32_t>(d) * mult;
            mult *= 38U;
        }
        const std::uint32_t maxVal = outBytes == 1U ? 0xFFU : (outBytes == 2U ? 0xFFFFU : 0xFFFFFFU);
        if (val > maxVal || byteLen + outBytes > bytes.size()) return false;
        for (std::size_t b = 0U; b < outBytes; ++b) bytes[byteLen++] = static_cast<std::uint8_t>((val >> (b * 8U)) & 0xFFU);
        i += chars;
    }
    if (byteLen < 11U) return false;

    std::size_t bitPos = 0U;
    const auto readBits = [&](std::size_t n) -> std::uint32_t {
        std::uint32_t v = 0U;
        for (std::size_t b = 0U; b < n; ++b) {
            const std::uint32_t bit = (bytes[bitPos / 8U] >> (bitPos % 8U)) & 1U;
            v |= (bit << b);
            ++bitPos;
        }
        return v;
    };
    out.version = static_cast<std::uint8_t>(readBits(3U));
    out.vendor_id = static_cast<std::uint16_t>(readBits(16U));
    out.product_id = static_cast<std::uint16_t>(readBits(16U));
    out.commissioning_flow = static_cast<std::uint8_t>(readBits(2U));
    out.discovery_caps = static_cast<std::uint8_t>(readBits(8U));
    out.discriminator = static_cast<std::uint16_t>(readBits(12U));
    out.passcode = readBits(27U);
    out.is_short_discriminator = false;
    out.is_qr = true;
    out.has_vid_pid = true;
    return out.version == 0U && out.commissioning_flow <= 2U && isValidPasscode(out.passcode);
}

/** Parses an 11- or 21-digit Matter manual pairing code (Core Spec §5.1.4). */
constexpr bool parseManualPayload(std::string_view raw, SetupCode &out) {
    out = SetupCode{};
    char digits[22]{};
    std::size_t n = 0U;
    for (const char c : raw) {
        if (c == '-' || c == ' ' || c == '\t' || c == '\r' || c == '\n') continue;
        if (c < '0' || c > '9' || n >= 21U) return false;
        digits[n++] = c;
    }
    if (n != 11U && n != 21U) return false;
    const std::string_view sv(digits, n);
    if (!detail::validateVerhoeff(sv)) return false;

    const std::uint32_t c1 = detail::parseDigits(sv.substr(0U, 1U));
    const std::uint32_t c2 = detail::parseDigits(sv.substr(1U, 5U));
    const std::uint32_t c3 = detail::parseDigits(sv.substr(6U, 4U));
    if (c1 > 7U || c2 > 0xFFFFU || c3 > 0x1FFFU) return false;
    const bool hasVidPid = (c1 & 0x04U) != 0U;
    if ((n == 21U) != hasVidPid) return false;

    const std::uint16_t discHigh = static_cast<std::uint16_t>(c1 & 0x03U);
    const std::uint16_t discLow = static_cast<std::uint16_t>((c2 >> 14U) & 0x03U);
    out.discriminator = static_cast<std::uint16_t>((discHigh << 2U) | discLow);
    out.passcode = ((c3 & 0x1FFFU) << 14U) | (c2 & 0x3FFFU);
    out.is_short_discriminator = true;
    out.is_qr = false;
    out.has_vid_pid = hasVidPid;
    if (hasVidPid) {
        const std::uint32_t vid = detail::parseDigits(sv.substr(10U, 5U));
        const std::uint32_t pid = detail::parseDigits(sv.substr(15U, 5U));
        if (vid > 0xFFFFU || pid > 0xFFFFU) return false;
        out.vendor_id = static_cast<std::uint16_t>(vid);
        out.product_id = static_cast<std::uint16_t>(pid);
    }
    return isValidPasscode(out.passcode);
}

/** Auto-detects and parses either a Matter QR ("MT:...") or 11/21-digit manual setup code. */
constexpr bool parseSetupCode(std::string_view raw, SetupCode &out) {
    const std::string_view t = detail::trimSpaces(raw);
    if (t.size() >= 3U && (t[0] == 'M' || t[0] == 'm') && (t[1] == 'T' || t[1] == 't') && t[2] == ':')
        return parseQrPayload(t, out);
    return parseManualPayload(t, out);
}

} // namespace haus::matter
