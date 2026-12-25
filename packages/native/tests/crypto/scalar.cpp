/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The scalar of an Ed25519 signature on the ESP-IDF images: the function that replaces
 * libsodium's sc25519_muladd there equals libsodium's own scalar arithmetic, and signatures made
 * with it are those of RFC 8032 §7.1.
 */

// The images link this file; its sc25519_reduce is internal to libsodium, so the test supplies it.
#include "../../platform/sodium/scalar.cpp"

#include <algorithm>
#include <array>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>
#include <span>
#include <string_view>

#include <sodium.h>

extern "C" void sc25519_reduce(unsigned char s[64]) {
    std::array<unsigned char, 32> out{};
    crypto_core_ed25519_scalar_reduce(out.data(), s);
    std::copy(out.begin(), out.end(), s);
}

namespace {

using Bytes = std::array<unsigned char, 32>;

[[noreturn]] void fail(const char *what) {
    std::fprintf(stderr, "scalar: %s\n", what);
    std::exit(1);
}

void check(const Bytes &a, const Bytes &b, const Bytes &c) {
    // scalar_add keeps 256 bits of its sum, so it gets a reduced c.
    std::array<unsigned char, 64> wideC{};
    std::memcpy(wideC.data(), c.data(), c.size());
    Bytes ours{}, product{}, reduced{}, theirs{};
    __wrap_sc25519_muladd(ours.data(), a.data(), b.data(), c.data());
    crypto_core_ed25519_scalar_reduce(reduced.data(), wideC.data());
    crypto_core_ed25519_scalar_mul(product.data(), a.data(), b.data());
    crypto_core_ed25519_scalar_add(theirs.data(), product.data(), reduced.data());
    if (ours != theirs) fail("a * b + c differs from libsodium");
}

/** SHA-512 of up to three parts, reduced modulo L. */
Bytes hashScalar(std::initializer_list<std::span<const unsigned char>> parts) {
    crypto_hash_sha512_state state;
    crypto_hash_sha512_init(&state);
    for (const auto part : parts) crypto_hash_sha512_update(&state, part.data(), part.size());
    std::array<unsigned char, 64> hash{};
    crypto_hash_sha512_final(&state, hash.data());
    Bytes out{};
    crypto_core_ed25519_scalar_reduce(out.data(), hash.data());
    return out;
}

/** A signature after RFC 8032 §5.1.6 whose S comes from the function under test. */
std::array<unsigned char, 64> sign(const Bytes &seed, const Bytes &key, std::span<const unsigned char> message) {
    std::array<unsigned char, 64> expanded{}, out{};
    crypto_hash_sha512(expanded.data(), seed.data(), seed.size());
    Bytes secret{}, point{}, s{};
    std::copy_n(expanded.begin(), 32, secret.begin());
    secret[0] &= 248U;
    secret[31] = static_cast<unsigned char>((secret[31] & 127U) | 64U);
    const Bytes r = hashScalar({std::span(expanded).last<32>(), message});
    if (crypto_scalarmult_ed25519_base_noclamp(point.data(), r.data()) != 0) fail("no point for r");
    const Bytes k = hashScalar({point, key, message});
    __wrap_sc25519_muladd(s.data(), k.data(), secret.data(), r.data());
    std::copy(point.begin(), point.end(), out.begin());
    std::copy(s.begin(), s.end(), out.begin() + 32);
    return out;
}

template <std::size_t Size> std::array<unsigned char, Size> hex(std::string_view text) {
    std::array<unsigned char, Size + 1> buffer{}; // never empty: an empty array may have no address
    std::size_t length = 0;
    if (sodium_hex2bin(buffer.data(), buffer.size(), text.data(), text.size(), nullptr, &length, nullptr) != 0 ||
        length != Size) {
        fail("bad vector");
    }
    std::array<unsigned char, Size> out{};
    std::copy_n(buffer.begin(), Size, out.begin());
    return out;
}

template <std::size_t Size>
void vector(std::string_view seed, std::string_view key, std::string_view message, std::string_view signature) {
    const auto text = hex<Size>(message);
    const auto want = hex<64>(signature);
    const auto publicKey = hex<32>(key);
    if (sign(hex<32>(seed), publicKey, text) != want) fail("signature differs from RFC 8032");
    if (crypto_sign_verify_detached(want.data(), text.data(), text.size(), publicKey.data()) != 0)
        fail("signature of RFC 8032 does not verify");
}

/** RFC 8032 §7.1: tests 1 to 3 and SHA(abc). */
void vectors() {
    vector<0>("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
              "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
              "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd2"
              "5bf5f0595bbe24655141438e7a100b");
    vector<1>("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
              "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
              "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c38"
              "7b2eaeb4302aeeb00d291612bb0c00");
    vector<2>("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
              "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025", "af82",
              "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a"
              "7c15e9716ed28dc027beceea1ec40a");
    vector<64>("833fe62409237b9d62ec77587520911e9a759cec1d19755b7da901b96dca3d42",
               "ec172b93ad5e563bf4932c70e1245034c35467ef2efd4d64ebf819683467e2bf",
               "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd45"
               "4d4423643ce80e2a9ac94fa54ca49f",
               "dc2a4459e7369633a52b1bf277839a00201009a3efbf3ecb69bea2186c26b58909351fc9ac90b3ecfdfbc7c66431e0303d"
               "ca179c138ac17ad9bef1177331a704");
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
    Bytes power{}; // 2^252, the largest power of two below L
    power[31] = 0x10U;
    const std::initializer_list<Bytes> edges{zero, one, ones, order, below, power};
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
    vectors();
    std::puts("scalar: 200216 products match libsodium, 4 signatures match RFC 8032");
    return 0;
}
