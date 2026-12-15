/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Secret hygiene shared by the native core: zeroization the optimizer cannot drop, and a
 * comparison whose time does not depend on where two equal-length buffers differ.
 */

#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <type_traits>

namespace haus::crypto {

constexpr void zeroize(std::span<std::uint8_t> bytes) {
    if consteval {
        std::ranges::fill(bytes, std::uint8_t{0});
    } else {
        volatile std::uint8_t *p = bytes.data();
        for (std::size_t i = 0; i < bytes.size(); ++i) p[i] = 0U;
    }
}

template <class T>
    requires std::is_trivially_copyable_v<T>
constexpr void zeroize(T &object) {
    if consteval {
        object = T{};
    } else {
        volatile unsigned char *p = reinterpret_cast<volatile unsigned char *>(&object);
        for (std::size_t i = 0; i < sizeof(T); ++i) p[i] = 0U;
    }
}

/** Clears a struct, padding included (memset at run time). For outputs; secrets use zeroize. */
template <class T>
    requires std::is_trivially_copyable_v<T>
constexpr void clear(T &object) {
    if consteval {
        object = T{};
    } else {
        std::memset(&object, 0, sizeof(T));
    }
}

/** True when both buffers hold the same bytes. Sizes are public; contents are compared in full. */
constexpr bool equal(std::span<const std::uint8_t> a, std::span<const std::uint8_t> b) {
    if (a.size() != b.size()) return false;
    std::uint8_t diff = 0U;
    for (std::size_t i = 0; i < a.size(); ++i) diff = static_cast<std::uint8_t>(diff | (a[i] ^ b[i]));
    return diff == 0U;
}

/** True when any byte is set, reading every byte (an all-zero key is no key). */
constexpr bool nonzero(std::span<const std::uint8_t> bytes) {
    std::uint8_t acc = 0U;
    for (const std::uint8_t b : bytes) acc = static_cast<std::uint8_t>(acc | b);
    return acc != 0U;
}

} // namespace haus::crypto
