/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * SHA-256, HMAC-SHA256 (RFC 2104) and HKDF-SHA256 (RFC 5869, outputs of at most 64 bytes).
 * Constexpr and heap-free: src/sha256/sha256.cpp checks the published vectors at compile time
 * with the same code firmware runs through the C ABI (haus/crypto/sha256.h).
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <span>

namespace haus::crypto {

inline constexpr std::size_t kDigestBytes = HAUS_SHA256_BYTES;
inline constexpr std::size_t kBlockBytes = 64U;
inline constexpr std::size_t kMaxOkm = 64U;

using Bytes = std::span<const std::uint8_t>;
using Digest = std::array<std::uint8_t, kDigestBytes>;
using DigestOut = std::span<std::uint8_t, kDigestBytes>;

namespace detail {

inline constexpr std::array<std::uint32_t, 64> kRound = {
    0x428a2f98U, 0x71374491U, 0xb5c0fbcfU, 0xe9b5dba5U, 0x3956c25bU, 0x59f111f1U, 0x923f82a4U,
    0xab1c5ed5U, 0xd807aa98U, 0x12835b01U, 0x243185beU, 0x550c7dc3U, 0x72be5d74U, 0x80deb1feU,
    0x9bdc06a7U, 0xc19bf174U, 0xe49b69c1U, 0xefbe4786U, 0x0fc19dc6U, 0x240ca1ccU, 0x2de92c6fU,
    0x4a7484aaU, 0x5cb0a9dcU, 0x76f988daU, 0x983e5152U, 0xa831c66dU, 0xb00327c8U, 0xbf597fc7U,
    0xc6e00bf3U, 0xd5a79147U, 0x06ca6351U, 0x14292967U, 0x27b70a85U, 0x2e1b2138U, 0x4d2c6dfcU,
    0x53380d13U, 0x650a7354U, 0x766a0abbU, 0x81c2c92eU, 0x92722c85U, 0xa2bfe8a1U, 0xa81a664bU,
    0xc24b8b70U, 0xc76c51a3U, 0xd192e819U, 0xd6990624U, 0xf40e3585U, 0x106aa070U, 0x19a4c116U,
    0x1e376c08U, 0x2748774cU, 0x34b0bcb5U, 0x391c0cb3U, 0x4ed8aa4aU, 0x5b9cca4fU, 0x682e6ff3U,
    0x748f82eeU, 0x78a5636fU, 0x84c87814U, 0x8cc70208U, 0x90befffaU, 0xa4506cebU, 0xbef9a3f7U,
    0xc67178f2U,
};

constexpr void transform(haus_sha256_ctx_t &ctx, const std::uint8_t (&block)[kBlockBytes]) {
    std::array<std::uint32_t, 64> w{};
    for (std::size_t i = 0; i < 16U; ++i) {
        w[i] = (std::uint32_t{block[i * 4U]} << 24) | (std::uint32_t{block[i * 4U + 1U]} << 16) |
               (std::uint32_t{block[i * 4U + 2U]} << 8) | std::uint32_t{block[i * 4U + 3U]};
    }
    for (std::size_t i = 16U; i < 64U; ++i) {
        const std::uint32_t s0 = std::rotr(w[i - 15U], 7) ^ std::rotr(w[i - 15U], 18) ^ (w[i - 15U] >> 3);
        const std::uint32_t s1 = std::rotr(w[i - 2U], 17) ^ std::rotr(w[i - 2U], 19) ^ (w[i - 2U] >> 10);
        w[i] = w[i - 16U] + s0 + w[i - 7U] + s1;
    }
    std::array<std::uint32_t, 8> v{};
    std::ranges::copy(ctx.state, v.begin());
    for (std::size_t i = 0; i < 64U; ++i) {
        const std::uint32_t big1 = std::rotr(v[4], 6) ^ std::rotr(v[4], 11) ^ std::rotr(v[4], 25);
        const std::uint32_t choose = (v[4] & v[5]) ^ (~v[4] & v[6]);
        const std::uint32_t t1 = v[7] + big1 + choose + kRound[i] + w[i];
        const std::uint32_t big0 = std::rotr(v[0], 2) ^ std::rotr(v[0], 13) ^ std::rotr(v[0], 22);
        const std::uint32_t majority = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
        for (std::size_t j = 7U; j > 0U; --j) v[j] = v[j - 1U];
        v[4] += t1;
        v[0] = t1 + big0 + majority;
    }
    for (std::size_t j = 0; j < 8U; ++j) ctx.state[j] += v[j];
}

} // namespace detail

// SHA-256.

constexpr void init(haus_sha256_ctx_t &ctx) {
    constexpr std::array<std::uint32_t, 8> iv = {0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U, 0xa54ff53aU,
                                                 0x510e527fU, 0x9b05688cU, 0x1f83d9abU, 0x5be0cd19U};
    std::ranges::copy(iv, std::begin(ctx.state));
    ctx.bit_len = 0U;
    ctx.buf_len = 0U;
}

constexpr void update(haus_sha256_ctx_t &ctx, Bytes data) {
    while (!data.empty()) {
        const std::size_t take = std::min(kBlockBytes - ctx.buf_len, data.size());
        std::ranges::copy(data.first(take), std::begin(ctx.buf) + ctx.buf_len);
        ctx.buf_len += take;
        data = data.subspan(take);
        if (ctx.buf_len == kBlockBytes) {
            detail::transform(ctx, ctx.buf);
            ctx.bit_len += 512U;
            ctx.buf_len = 0U;
        }
    }
}

constexpr void finish(haus_sha256_ctx_t &ctx, DigestOut out) {
    const std::uint64_t total = ctx.bit_len + std::uint64_t{ctx.buf_len} * 8U;
    ctx.buf[ctx.buf_len++] = 0x80U;
    if (ctx.buf_len > 56U) {
        while (ctx.buf_len < kBlockBytes) ctx.buf[ctx.buf_len++] = 0U;
        detail::transform(ctx, ctx.buf);
        ctx.buf_len = 0U;
    }
    while (ctx.buf_len < 56U) ctx.buf[ctx.buf_len++] = 0U;
    for (std::size_t i = 0; i < 8U; ++i) ctx.buf[56U + i] = static_cast<std::uint8_t>(total >> (56U - 8U * i));
    detail::transform(ctx, ctx.buf);
    for (std::size_t i = 0; i < 8U; ++i) {
        for (std::size_t b = 0; b < 4U; ++b)
            out[i * 4U + b] = static_cast<std::uint8_t>(ctx.state[i] >> (24U - 8U * b));
    }
}

constexpr void sha256(Bytes data, DigestOut out) {
    haus_sha256_ctx_t ctx{};
    init(ctx);
    update(ctx, data);
    finish(ctx, out);
}

constexpr Digest sha256(Bytes data) {
    Digest out{};
    sha256(data, out);
    return out;
}

// HMAC-SHA256.

constexpr void init(haus_hmac_sha256_ctx_t &ctx, Bytes key) {
    std::array<std::uint8_t, kBlockBytes> k0{};
    if (key.size() > kBlockBytes) sha256(key, DigestOut{k0.data(), kDigestBytes});
    else std::ranges::copy(key, k0.begin());
    std::array<std::uint8_t, kBlockBytes> ipad{};
    for (std::size_t i = 0; i < kBlockBytes; ++i) {
        ipad[i] = static_cast<std::uint8_t>(k0[i] ^ 0x36U);
        ctx.opad[i] = static_cast<std::uint8_t>(k0[i] ^ 0x5cU);
    }
    init(ctx.inner);
    update(ctx.inner, ipad);
    zeroize(k0);
    zeroize(ipad);
}

constexpr void update(haus_hmac_sha256_ctx_t &ctx, Bytes data) { update(ctx.inner, data); }

/** Writes the tag and zeroizes the context, which must be initialized again before reuse. */
constexpr void finish(haus_hmac_sha256_ctx_t &ctx, DigestOut out) {
    Digest inner{};
    finish(ctx.inner, inner);
    haus_sha256_ctx_t outer{};
    init(outer);
    update(outer, ctx.opad);
    update(outer, inner);
    finish(outer, out);
    zeroize(inner);
    zeroize(outer);
    zeroize(ctx);
}

constexpr void hmac(Bytes key, Bytes message, DigestOut out) {
    haus_hmac_sha256_ctx_t ctx{};
    init(ctx, key);
    update(ctx, message);
    finish(ctx, out);
}

constexpr Digest hmac(Bytes key, Bytes message) {
    Digest out{};
    hmac(key, message, out);
    return out;
}

// HKDF-SHA256 (extract, then expand to at most 64 bytes).

constexpr bool hkdf(Bytes salt, Bytes ikm, Bytes info, std::span<std::uint8_t> okm) {
    if (okm.empty() || okm.size() > kMaxOkm) return false;
    const std::array<std::uint8_t, kDigestBytes> zeroSalt{};
    Digest prk{};
    hmac(salt.empty() ? Bytes{zeroSalt} : salt, ikm, prk);
    Digest t{};
    std::size_t tLen = 0U;
    std::size_t written = 0U;
    std::uint8_t counter = 1U;
    while (written < okm.size()) {
        haus_hmac_sha256_ctx_t h{};
        init(h, prk);
        update(h, Bytes{t}.first(tLen));
        update(h, info);
        update(h, Bytes{&counter, 1U});
        finish(h, t);
        tLen = t.size();
        const std::size_t take = std::min(okm.size() - written, t.size());
        std::ranges::copy(Bytes{t}.first(take), okm.begin() + static_cast<std::ptrdiff_t>(written));
        written += take;
        ++counter;
    }
    zeroize(prk);
    zeroize(t);
    return true;
}

} // namespace haus::crypto
