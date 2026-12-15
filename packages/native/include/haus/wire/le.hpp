/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Little-endian integers in byte buffers: the wire and flash formats of the native core. */

#pragma once

#include <cstddef>
#include <cstdint>
#include <span>

namespace haus::wire {

template <class T> constexpr void put(std::span<std::uint8_t> out, std::size_t at, T value) {
    for (std::size_t i = 0; i < sizeof(T); ++i) out[at + i] = static_cast<std::uint8_t>(value >> (i * 8U));
}

template <class T> constexpr T get(std::span<const std::uint8_t> in, std::size_t at) {
    T value = 0;
    for (std::size_t i = 0; i < sizeof(T); ++i) value = static_cast<T>(value | (static_cast<T>(in[at + i]) << (i * 8U)));
    return value;
}

constexpr void put16(std::span<std::uint8_t> out, std::size_t at, std::uint16_t v) { put(out, at, v); }
constexpr void put32(std::span<std::uint8_t> out, std::size_t at, std::uint32_t v) { put(out, at, v); }
constexpr void put64(std::span<std::uint8_t> out, std::size_t at, std::uint64_t v) { put(out, at, v); }
constexpr std::uint16_t get16(std::span<const std::uint8_t> in, std::size_t at) { return get<std::uint16_t>(in, at); }
constexpr std::uint32_t get32(std::span<const std::uint8_t> in, std::size_t at) { return get<std::uint32_t>(in, at); }
constexpr std::uint64_t get64(std::span<const std::uint8_t> in, std::size_t at) { return get<std::uint64_t>(in, at); }

} // namespace haus::wire
