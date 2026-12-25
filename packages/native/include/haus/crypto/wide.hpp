/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * A 256-bit multiply-add for secret operands: no branch and no memory index depends on a value.
 * The carries are computed with bit logic, because GCC turns a 64-bit addition on Xtensa, which
 * has no carry flag, into a branch (docs/history/2026-12-15-crypto-audit.md, C1).
 */

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <utility>

namespace haus::crypto {

/** Little-endian 32-bit words. */
using Wide256 = std::array<std::uint32_t, 8>;
using Wide512 = std::array<std::uint32_t, 16>;

namespace detail {

/** x + y, with the carry added to `carry`. */
constexpr std::uint32_t addCarry(std::uint32_t x, std::uint32_t y, std::uint32_t &carry) {
    const std::uint32_t sum = x + y;
    carry += ((x & y) | ((x | y) & ~sum)) >> 31U;
    return sum;
}

} // namespace detail

/** word += factor * other + carry; `carry` becomes the high half. The sum never exceeds 64 bits. */
constexpr void wideColumn(std::uint32_t &word, std::uint32_t factor, std::uint32_t other, std::uint32_t &carry) {
    const std::uint64_t product = static_cast<std::uint64_t>(factor) * other;
    auto high = static_cast<std::uint32_t>(product >> 32U);
    const std::uint32_t low = detail::addCarry(static_cast<std::uint32_t>(product), word, high);
    word = detail::addCarry(low, carry, high);
    carry = high;
}

namespace detail {

template <typename Column, std::size_t... I>
constexpr void row(std::uint32_t *out, std::uint32_t factor, const std::uint32_t *other, Column column,
                   std::index_sequence<I...>) {
    std::uint32_t carry = 0U;
    (column(out[I], factor, other[I], carry), ...);
    out[sizeof...(I)] = carry;
}

template <typename Row, std::size_t... I>
constexpr void rows(Wide512 &out, const Wide256 &a, const Wide256 &b, Row row, std::index_sequence<I...>) {
    (row(out.data() + I, a[I], b.data()), ...);
}

} // namespace detail

/** out[0..7] += factor * other; out[8] becomes the carry. */
template <typename Column>
constexpr void wideRow(std::uint32_t *out, std::uint32_t factor, const std::uint32_t *other, Column column) {
    detail::row(out, factor, other, column, std::make_index_sequence<8U>{});
}

/** a * b + c, exact: the largest result is 2^512 - 2^256. */
template <typename Row>
constexpr Wide512 wideMulAdd(const Wide256 &a, const Wide256 &b, const Wide256 &c, Row row) {
    Wide512 out{c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]};
    detail::rows(out, a, b, row, std::make_index_sequence<8U>{});
    return out;
}

constexpr Wide512 wideMulAdd(const Wide256 &a, const Wide256 &b, const Wide256 &c) {
    return wideMulAdd(a, b, c, [](std::uint32_t *out, std::uint32_t factor, const std::uint32_t *other) {
        wideRow(out, factor, other, wideColumn);
    });
}

namespace detail {

inline constexpr std::uint32_t kOnes = 0xffffffffU;
inline constexpr Wide256 kMax{kOnes, kOnes, kOnes, kOnes, kOnes, kOnes, kOnes, kOnes};

// (2^256 - 1)^2 + (2^256 - 1) = 2^512 - 2^256
static_assert(wideMulAdd(kMax, kMax, kMax) ==
              Wide512{0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, kOnes, kOnes, kOnes, kOnes, kOnes, kOnes, kOnes, kOnes});
static_assert(wideMulAdd(kMax, Wide256{}, kMax) == Wide512{kOnes, kOnes, kOnes, kOnes, kOnes, kOnes, kOnes, kOnes});
static_assert(wideMulAdd(kMax, Wide256{1U}, Wide256{1U}) == Wide512{0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 1U});

} // namespace detail

} // namespace haus::crypto
