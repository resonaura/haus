/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The scalar of an Ed25519 signature on the ESP-IDF images (platform/sodium/scalar.cpp): the
 * exact a * b + c, reduced once, equals libsodium's own scalar arithmetic.
 */

#include "haus/crypto/wide.hpp"

#include <array>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

#include <sodium.h>

namespace {

using Bytes = std::array<unsigned char, 32>;

haus::crypto::Wide256 words(const Bytes &in) {
    haus::crypto::Wide256 out{};
    std::memcpy(out.data(), in.data(), in.size());
    return out;
}

void check(const Bytes &a, const Bytes &b, const Bytes &c) {
    const auto wide = haus::crypto::wideMulAdd(words(a), words(b), words(c));
    std::array<unsigned char, 64> exact{};
    std::memcpy(exact.data(), wide.data(), exact.size());
    // scalar_add keeps 256 bits of its sum, so it gets a reduced c.
    std::array<unsigned char, 64> wideC{};
    std::memcpy(wideC.data(), c.data(), c.size());
    Bytes ours{}, product{}, reduced{}, theirs{};
    crypto_core_ed25519_scalar_reduce(reduced.data(), wideC.data());
    crypto_core_ed25519_scalar_reduce(ours.data(), exact.data());
    crypto_core_ed25519_scalar_mul(product.data(), a.data(), b.data());
    crypto_core_ed25519_scalar_add(theirs.data(), product.data(), reduced.data());
    if (ours == theirs) return;
    std::fprintf(stderr, "scalar: a * b + c differs from libsodium\n");
    std::exit(1);
}

} // namespace

int main() {
    if (sodium_init() < 0) return 1;
    Bytes zero{}, one{}, ones{}, order{}, below{};
    one[0] = 1U;
    ones.fill(0xffU);
    // L = 2^252 + 27742317777372353535851937790883648493
    order = {0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14};
    order[31] = 0x10U;
    below = order;
    below[0] = 0xecU;
    const std::initializer_list<Bytes> edges{zero, one, ones, order, below};
    for (const auto &a : edges)
        for (const auto &b : edges)
            for (const auto &c : edges) check(a, b, c);
    for (int i = 0; i < 200000; ++i) {
        Bytes a, b, c;
        randombytes_buf(a.data(), a.size());
        randombytes_buf(b.data(), b.size());
        randombytes_buf(c.data(), c.size());
        check(a, b, c);
    }
    std::puts("scalar: 200125 products match libsodium");
    return 0;
}
