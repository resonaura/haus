/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Text helpers the protocol headers share: a writer into a span that behaves like snprintf, a
 * substring search, what the C string functions see of a buffer, and strtol's reading of a decimal
 * number. Constexpr, no heap.
 */

#pragma once

#include <cstddef>
#include <cstdint>
#include <limits>
#include <optional>
#include <span>
#include <string_view>

namespace haus::wire {

#if defined(__GNUC__) || defined(__clang__)
#define HAUS_WIRE_NOINLINE __attribute__((noinline))
#else
#define HAUS_WIRE_NOINLINE
#endif

inline constexpr std::size_t npos = std::string_view::npos;

/** Text written into a span with a terminator, counting what did not fit, like snprintf. */
struct Text {
    std::span<char> out;
    std::size_t size = 0U;

    HAUS_WIRE_NOINLINE constexpr void put(char c) {
        if (out.size() > 1U && size < out.size() - 1U) out[size] = c;
        ++size;
    }
    HAUS_WIRE_NOINLINE constexpr void text(std::string_view s) {
        for (const char c : s) put(c);
    }
    HAUS_WIRE_NOINLINE constexpr void text(const char *s) {
        if (s != nullptr)
            for (; *s != '\0'; ++s) put(*s);
    }
    HAUS_WIRE_NOINLINE constexpr void decimal(std::uint64_t v) {
        char digits[20] = {};
        std::size_t n = 0;
        do digits[n++] = static_cast<char>('0' + v % 10U);
        while ((v /= 10U) != 0U);
        while (n > 0U) put(digits[--n]);
    }
    /** The length written, or 0 when the text and its terminator did not fit. */
    HAUS_WIRE_NOINLINE constexpr std::size_t finish() {
        if (out.empty()) return 0U;
        if (size >= out.size()) {
            out[out.size() - 1U] = '\0';
            return 0U;
        }
        out[size] = '\0';
        return size;
    }
};

/**
 * Index of `what` in `s` from `from` on, or npos. By index: GCC does not fold string_view::find
 * over a field of a temporary in a constant expression.
 */
constexpr std::size_t find(std::string_view s, std::string_view what, std::size_t from = 0U) {
    for (std::size_t i = from; i <= s.size() && what.size() <= s.size() - i; ++i) {
        std::size_t k = 0;
        while (k < what.size() && s[i + k] == what[k]) ++k;
        if (k == what.size()) return i;
    }
    return npos;
}

/** `s` up to its first NUL: what strstr and strtol see of a received buffer. */
constexpr std::string_view cstr(std::string_view s) {
    for (std::size_t i = 0; i < s.size(); ++i)
        if (s[i] == '\0') return {s.data(), i}; // not substr: no out_of_range path
    return s;
}

/** Whether `s` can go into a JSON string as it is: no quote, backslash, control character or DEL. */
constexpr bool plain(std::string_view s) {
    for (const char c : s)
        if (c == '"' || c == '\\' || static_cast<unsigned char>(c) < 0x20U || c == 0x7F) return false;
    return true;
}

/**
 * The decimal number at the start of `s`, read as strtol reads one: blanks, a sign, then digits;
 * what follows them is ignored. Nullopt without a digit; saturates at the int64 limits.
 */
HAUS_WIRE_NOINLINE constexpr std::optional<std::int64_t> integer(std::string_view s) {
    std::size_t i = 0;
    while (i < s.size() && (s[i] == ' ' || (s[i] >= '\t' && s[i] <= '\r'))) ++i;
    bool negative = false;
    if (i < s.size() && (s[i] == '+' || s[i] == '-')) negative = s[i++] == '-';
    if (i == s.size() || s[i] < '0' || s[i] > '9') return std::nullopt;
    constexpr std::uint64_t kMax = std::numeric_limits<std::int64_t>::max();
    const std::uint64_t limit = negative ? kMax + 1U : kMax;
    std::uint64_t v = 0;
    bool over = false;
    for (; i < s.size() && s[i] >= '0' && s[i] <= '9'; ++i) {
        const auto digit = static_cast<std::uint64_t>(s[i] - '0');
        if (v > (limit - digit) / 10U) over = true;
        else v = v * 10U + digit;
    }
    if (over) v = limit;
    if (!negative) return static_cast<std::int64_t>(v);
    return v == kMax + 1U ? std::numeric_limits<std::int64_t>::min() : -static_cast<std::int64_t>(v);
}

} // namespace haus::wire
