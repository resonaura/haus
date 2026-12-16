/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Encoding checks the core applies before an Ed25519 signature reaches a library, so every
 * platform accepts the same set (§7.2, audit finding C5). RFC 8032 §5.1.3 says decoding fails for a
 * y at least p, and §5.1.7 that S must be below L. Like libsodium, small-order public keys and R
 * values are refused too: no key generated per §5.1.5 has small order, and accepting them lets
 * one signature verify under many keys. Inputs are public, so these comparisons may branch.
 */

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>

namespace haus::ed25519 {

inline constexpr std::size_t kKey = 32;
inline constexpr std::size_t kSignature = 64;
using Encoding = std::array<std::uint8_t, kKey>;

/** p = 2^255 − 19, little-endian. */
inline constexpr Encoding kP = {0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
                                0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
                                0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f};

/** L = 2^252 + 27742317777372353535851937790883648493, the group order, little-endian. */
inline constexpr Encoding kL = {0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7,
                                0xa2, 0xde, 0xf9, 0xde, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                                0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10};

/**
 * The y encodings (sign bit clear) of the eight points of order dividing 8, derived from the
 * curve equation: 0 (order 4), 1 (the identity), the two of order 8 and p − 1 (order 2), plus p and
 * p + 1, the non-canonical spellings of 0 and 1.
 */
inline constexpr std::array<Encoding, 7> kSmallOrder = {{
    {0x00},
    {0x01},
    {0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98, 0xf0,
     0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53, 0xfc, 0x05},
    {0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67, 0x0f,
     0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac, 0x03, 0x7a},
    {0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
     0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f},
    {0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
     0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f},
    {0xee, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
     0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f},
}};

namespace detail {

/** The 32 bytes at `v`, with bit 255 (the x sign of a point) cleared when `point`. */
constexpr std::uint8_t byte(std::span<const std::uint8_t, kKey> v, std::size_t i, bool point) {
    return i == kKey - 1U && point ? static_cast<std::uint8_t>(v[i] & 0x7fU) : v[i];
}

/** Little-endian `v < limit`. */
constexpr bool below(std::span<const std::uint8_t, kKey> v, const Encoding &limit, bool point) {
    for (std::size_t i = kKey; i-- > 0U;) {
        const std::uint8_t b = byte(v, i, point);
        if (b != limit[i]) return b < limit[i];
    }
    return false;
}

} // namespace detail

/** S of a signature is canonical: below L. */
constexpr bool canonicalScalar(std::span<const std::uint8_t, kKey> s) { return detail::below(s, kL, false); }

/** A point encoding whose y is below p. */
constexpr bool canonicalPoint(std::span<const std::uint8_t, kKey> point) {
    return detail::below(point, kP, true);
}

/** A point encoding of small order, whatever its sign bit. */
constexpr bool smallOrder(std::span<const std::uint8_t, kKey> point) {
    for (const Encoding &bad : kSmallOrder) {
        bool same = true;
        for (std::size_t i = 0; i < kKey; ++i) same = same && detail::byte(point, i, true) == bad[i];
        if (same) return true;
    }
    return false;
}

/** A public key worth verifying under: canonical and not of small order. */
constexpr bool acceptableKey(std::span<const std::uint8_t, kKey> key) {
    return canonicalPoint(key) && !smallOrder(key);
}

/** A key and signature pair a library may judge: the key acceptable, R not of small order, S
 * canonical. */
constexpr bool acceptable(std::span<const std::uint8_t, kKey> key, std::span<const std::uint8_t, kSignature> sig) {
    return acceptableKey(key) && !smallOrder(sig.first<kKey>()) && canonicalScalar(sig.last<kKey>());
}

} // namespace haus::ed25519
