/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of SHA-256, HMAC-SHA256 and HKDF-SHA256 (haus/crypto/sha256.h) over
 * haus/crypto/sha256.hpp. The published vectors (FIPS 180-2 examples, RFC 4231, RFC 5869) are
 * checked at compile time against the same code.
 */

#include "haus/crypto/sha256.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

namespace {

namespace crypto = haus::crypto;
using crypto::Bytes;

template <std::size_t N> consteval std::array<std::uint8_t, N> hex(std::string_view text) {
    const auto nibble = [](char c) {
        return static_cast<std::uint8_t>(c <= '9' ? c - '0' : c - 'a' + 10);
    };
    std::array<std::uint8_t, N> out{};
    for (std::size_t i = 0; i < N; ++i)
        out[i] = static_cast<std::uint8_t>((nibble(text[2U * i]) << 4) | nibble(text[2U * i + 1U]));
    return out;
}

template <std::size_t N> consteval std::array<std::uint8_t, N - 1U> text(const char (&s)[N]) {
    std::array<std::uint8_t, N - 1U> out{};
    for (std::size_t i = 0; i + 1U < N; ++i) out[i] = static_cast<std::uint8_t>(s[i]);
    return out;
}

template <std::size_t N> consteval std::array<std::uint8_t, N> filled(std::uint8_t value) {
    std::array<std::uint8_t, N> out{};
    out.fill(value);
    return out;
}

consteval bool digests(Bytes message, std::string_view expected) {
    return crypto::sha256(message) == hex<32>(expected);
}

static_assert(digests(text("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
static_assert(digests({}, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"));
static_assert(digests(text("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
                      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"),
              "two-block padding");
static_assert(digests(text("abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnop"
                           "qrlmnopqrsmnopqrstnopqrstu"),
                      "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1"));

static_assert([] {
    std::array<std::uint8_t, 130> message{};
    for (std::size_t i = 0; i < message.size(); ++i) message[i] = static_cast<std::uint8_t>(i * 7U + 3U);
    const crypto::Digest whole = crypto::sha256(message);
    for (const std::size_t split : {0U, 1U, 56U, 63U, 64U, 65U, 129U}) {
        haus_sha256_ctx_t ctx{};
        crypto::init(ctx);
        crypto::update(ctx, Bytes{message}.first(split));
        crypto::update(ctx, Bytes{message}.subspan(split));
        crypto::Digest out{};
        crypto::finish(ctx, out);
        if (out != whole) return false;
    }
    return true;
}(), "streaming in two pieces equals one-shot at every block boundary");

consteval bool tags(Bytes key, Bytes message, std::string_view expected) {
    return crypto::hmac(key, message) == hex<32>(expected);
}

static_assert(tags(filled<20>(0x0bU), text("Hi There"),
                   "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"),
              "RFC 4231 case 1");
static_assert(tags(text("Jefe"), text("what do ya want for nothing?"),
                   "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"),
              "RFC 4231 case 2");
static_assert(tags(filled<20>(0xaaU), filled<50>(0xddU),
                   "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe"),
              "RFC 4231 case 3");
static_assert(tags(hex<25>("0102030405060708090a0b0c0d0e0f10111213141516171819"), filled<50>(0xcdU),
                   "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b"),
              "RFC 4231 case 4");
static_assert(tags(filled<131>(0xaaU), text("Test Using Larger Than Block-Size Key - Hash Key First"),
                   "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"),
              "RFC 4231 case 6: a key longer than a block is hashed first");
static_assert(tags(filled<131>(0xaaU),
                   text("This is a test using a larger than block-size key and a larger than block-size data. "
                        "The key needs to be hashed before being used by the HMAC algorithm."),
                   "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2"),
              "RFC 4231 case 7");

static_assert([] {
    haus_hmac_sha256_ctx_t ctx{};
    crypto::init(ctx, text("Jefe"));
    crypto::update(ctx, text("what do ya "));
    crypto::update(ctx, text("want for nothing?"));
    crypto::Digest out{};
    crypto::finish(ctx, out);
    const haus_hmac_sha256_ctx_t cleared{};
    for (std::size_t i = 0; i < 64U; ++i)
        if (ctx.opad[i] != cleared.opad[i] || ctx.inner.buf[i] != 0U) return false;
    return out == crypto::hmac(text("Jefe"), text("what do ya want for nothing?")) && ctx.inner.buf_len == 0U &&
           ctx.inner.state[0] == 0U;
}(), "streaming HMAC equals one-shot and final zeroizes the context");

consteval bool derives(Bytes salt, Bytes info, std::size_t length, std::string_view expected) {
    std::array<std::uint8_t, 64> okm{};
    if (!crypto::hkdf(salt, filled<22>(0x0bU), info, std::span{okm}.first(length))) return false;
    const std::array<std::uint8_t, 64> want = hex<64>(expected);
    for (std::size_t i = 0; i < length; ++i)
        if (okm[i] != want[i]) return false;
    for (std::size_t i = length; i < okm.size(); ++i)
        if (okm[i] != 0U) return false;
    return true;
}

static_assert(derives(hex<13>("000102030405060708090a0b0c"), hex<10>("f0f1f2f3f4f5f6f7f8f9"), 42U,
                      "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"
                      "00000000000000000000000000000000000000000000"),
              "RFC 5869 case 1");
static_assert(derives({}, {}, 42U,
                      "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8"
                      "00000000000000000000000000000000000000000000"),
              "RFC 5869 case 3: an absent salt is 32 zero bytes");
static_assert(derives(hex<13>("000102030405060708090a0b0c"), hex<10>("f0f1f2f3f4f5f6f7f8f9"), 64U,
                      "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"
                      "b4b0a85a993b89b9b65683d60f0106d28fff039d0b6f"),
              "the longest output the firmware allows, a prefix-extension of case 1");
static_assert([] {
    std::array<std::uint8_t, 82> okm{};
    const auto ikm = filled<22>(0x0bU);
    return !crypto::hkdf({}, ikm, {}, std::span{okm}.first(0U)) && !crypto::hkdf({}, ikm, {}, std::span{okm}.first(65U)) &&
           !crypto::hkdf({}, ikm, {}, okm) && okm == std::array<std::uint8_t, 82>{};
}(), "outputs of 0 or more than 64 bytes are refused without writing");

static_assert(crypto::equal(text("same"), text("same")) && !crypto::equal(text("same"), text("sane")) &&
              !crypto::equal(text("same"), text("sam")) && crypto::equal({}, {}));

// C ABI. Null data with a length is empty data; a null key is the empty key.

Bytes view(const std::uint8_t *data, std::size_t len) { return data != nullptr ? Bytes{data, len} : Bytes{}; }

crypto::DigestOut digestOut(std::uint8_t *out) { return crypto::DigestOut{out, crypto::kDigestBytes}; }

} // namespace

extern "C" {

void haus_sha256_init(haus_sha256_ctx_t *ctx) {
    if (ctx != nullptr) crypto::init(*ctx);
}

void haus_sha256_update(haus_sha256_ctx_t *ctx, const std::uint8_t *data, std::size_t len) {
    if (ctx != nullptr) crypto::update(*ctx, view(data, len));
}

void haus_sha256_final(haus_sha256_ctx_t *ctx, std::uint8_t out[HAUS_SHA256_BYTES]) {
    if (ctx != nullptr && out != nullptr) crypto::finish(*ctx, digestOut(out));
}

void haus_sha256(const std::uint8_t *data, std::size_t len, std::uint8_t out[HAUS_SHA256_BYTES]) {
    if (out != nullptr) crypto::sha256(view(data, len), digestOut(out));
}

void haus_zeroize(void *ptr, std::size_t len) {
    if (ptr != nullptr) crypto::zeroize(std::span<std::uint8_t>{static_cast<std::uint8_t *>(ptr), len});
}

int haus_ct_eq(const std::uint8_t *a, const std::uint8_t *b, std::size_t len) {
    if (len == 0U) return 1;
    if (a == nullptr || b == nullptr) return 0;
    return crypto::equal(Bytes{a, len}, Bytes{b, len}) ? 1 : 0;
}

void haus_hmac_sha256_init(haus_hmac_sha256_ctx_t *ctx, const std::uint8_t *key, std::size_t key_len) {
    if (ctx != nullptr) crypto::init(*ctx, view(key, key_len));
}

void haus_hmac_sha256_update(haus_hmac_sha256_ctx_t *ctx, const std::uint8_t *data, std::size_t len) {
    if (ctx != nullptr) crypto::update(*ctx, view(data, len));
}

void haus_hmac_sha256_final(haus_hmac_sha256_ctx_t *ctx, std::uint8_t out[HAUS_SHA256_BYTES]) {
    if (ctx != nullptr && out != nullptr) crypto::finish(*ctx, digestOut(out));
}

void haus_hmac_sha256(const std::uint8_t *key, std::size_t key_len, const std::uint8_t *msg, std::size_t msg_len,
                      std::uint8_t out[HAUS_SHA256_BYTES]) {
    if (out != nullptr) crypto::hmac(view(key, key_len), view(msg, msg_len), digestOut(out));
}

int haus_hkdf_sha256(const std::uint8_t *salt, std::size_t salt_len, const std::uint8_t *ikm, std::size_t ikm_len,
                     const std::uint8_t *info, std::size_t info_len, std::uint8_t *okm, std::size_t okm_len) {
    if (okm == nullptr) return 0;
    return crypto::hkdf(view(salt, salt_len), view(ikm, ikm_len), view(info, info_len),
                        std::span<std::uint8_t>{okm, okm_len})
               ? 1
               : 0;
}

} // extern "C"
