/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Ed25519's S = (k * a + r) mod L for the ESP-IDF images, which link it in place of libsodium's
 * sc25519_muladd (firmware/nano/targets/sodium.cmake). That function repeats the whole reduction
 * of sc25519_reduce behind its own multiplication: 11 KB on Xtensa. This one makes the exact
 * 512-bit value and hands it to sc25519_reduce, which signing links anyway, so the result is the
 * same canonical scalar. tests/crypto/scalar.cpp compares both forms.
 */

#include "haus/crypto/wide.hpp"

#include <bit>
#include <cstdint>
#include <cstring>

#include <sodium.h>

static_assert(std::endian::native == std::endian::little);

extern "C" void sc25519_reduce(unsigned char s[64]);

/* Named and out of line: tools/timing.ts checks the machine code of all three. */
extern "C" __attribute__((noinline)) void haus_wide_column(std::uint32_t &word, std::uint32_t factor,
                                                           std::uint32_t other, std::uint32_t &carry) {
    haus::crypto::wideColumn(word, factor, other, carry);
}

extern "C" __attribute__((noinline)) void haus_wide_row(std::uint32_t *out, std::uint32_t factor,
                                                        const std::uint32_t *other) {
    haus::crypto::wideRow(out, factor, other, haus_wide_column);
}

extern "C" void __wrap_sc25519_muladd(unsigned char s[32], const unsigned char a[32], const unsigned char b[32],
                                      const unsigned char c[32]) {
    haus::crypto::Wide256 x, y, z;
    std::memcpy(x.data(), a, 32U);
    std::memcpy(y.data(), b, 32U);
    std::memcpy(z.data(), c, 32U);
    haus::crypto::Wide512 wide = haus::crypto::wideMulAdd(x, y, z, haus_wide_row);
    auto *bytes = reinterpret_cast<unsigned char *>(wide.data());
    sc25519_reduce(bytes);
    std::memcpy(s, bytes, 32U);
    sodium_memzero(x.data(), 32U);
    sodium_memzero(y.data(), 32U);
    sodium_memzero(z.data(), 32U);
    sodium_memzero(bytes, 64U);
}
