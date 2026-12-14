/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define HAUS_SHA256_BYTES 32U

typedef struct {
    uint32_t state[8];
    uint64_t bit_len;
    uint8_t buf[64];
    size_t buf_len;
} haus_sha256_ctx_t;

static inline uint32_t haus_rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32U - n));
}

static inline void haus_sha256_transform(haus_sha256_ctx_t *ctx, const uint8_t block[64]) {
    static const uint32_t k[64] = {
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
    uint32_t w[64];
    for (size_t i = 0; i < 16U; ++i) {
        w[i] = ((uint32_t)block[i * 4U] << 24) | ((uint32_t)block[i * 4U + 1U] << 16) |
               ((uint32_t)block[i * 4U + 2U] << 8) | (uint32_t)block[i * 4U + 3U];
    }
    for (size_t i = 16U; i < 64U; ++i) {
        uint32_t s0 = haus_rotr32(w[i - 15U], 7U) ^ haus_rotr32(w[i - 15U], 18U) ^ (w[i - 15U] >> 3);
        uint32_t s1 = haus_rotr32(w[i - 2U], 17U) ^ haus_rotr32(w[i - 2U], 19U) ^ (w[i - 2U] >> 10);
        w[i] = w[i - 16U] + s0 + w[i - 7U] + s1;
    }
    uint32_t a = ctx->state[0], b = ctx->state[1], c = ctx->state[2], d = ctx->state[3];
    uint32_t e = ctx->state[4], f = ctx->state[5], g = ctx->state[6], h = ctx->state[7];
    for (size_t i = 0; i < 64U; ++i) {
        uint32_t S1 = haus_rotr32(e, 6U) ^ haus_rotr32(e, 11U) ^ haus_rotr32(e, 25U);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = h + S1 + ch + k[i] + w[i];
        uint32_t S0 = haus_rotr32(a, 2U) ^ haus_rotr32(a, 13U) ^ haus_rotr32(a, 22U);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = S0 + maj;
        h = g;
        g = f;
        f = e;
        e = d + t1;
        d = c;
        c = b;
        b = a;
        a = t1 + t2;
    }
    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    ctx->state[5] += f;
    ctx->state[6] += g;
    ctx->state[7] += h;
}

static inline void haus_sha256_init(haus_sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667U;
    ctx->state[1] = 0xbb67ae85U;
    ctx->state[2] = 0x3c6ef372U;
    ctx->state[3] = 0xa54ff53aU;
    ctx->state[4] = 0x510e527fU;
    ctx->state[5] = 0x9b05688cU;
    ctx->state[6] = 0x1f83d9abU;
    ctx->state[7] = 0x5be0cd19U;
    ctx->bit_len = 0;
    ctx->buf_len = 0;
}

static inline void haus_sha256_update(haus_sha256_ctx_t *ctx, const uint8_t *data, size_t len) {
    if (!ctx || (!data && len > 0U)) return;
    for (size_t i = 0; i < len; ++i) {
        ctx->buf[ctx->buf_len++] = data[i];
        if (ctx->buf_len == 64U) {
            haus_sha256_transform(ctx, ctx->buf);
            ctx->bit_len += 512U;
            ctx->buf_len = 0;
        }
    }
}

static inline void haus_sha256_final(haus_sha256_ctx_t *ctx, uint8_t out[HAUS_SHA256_BYTES]) {
    uint64_t total_bits = ctx->bit_len + (uint64_t)ctx->buf_len * 8U;
    ctx->buf[ctx->buf_len++] = 0x80U;
    if (ctx->buf_len > 56U) {
        while (ctx->buf_len < 64U) ctx->buf[ctx->buf_len++] = 0;
        haus_sha256_transform(ctx, ctx->buf);
        ctx->buf_len = 0;
    }
    while (ctx->buf_len < 56U) ctx->buf[ctx->buf_len++] = 0;
    for (int i = 7; i >= 0; --i) {
        ctx->buf[56U + (size_t)(7 - i)] = (uint8_t)((total_bits >> (unsigned)(i * 8)) & 0xffU);
    }
    haus_sha256_transform(ctx, ctx->buf);
    for (size_t i = 0; i < 8U; ++i) {
        out[i * 4U] = (uint8_t)((ctx->state[i] >> 24) & 0xffU);
        out[i * 4U + 1U] = (uint8_t)((ctx->state[i] >> 16) & 0xffU);
        out[i * 4U + 2U] = (uint8_t)((ctx->state[i] >> 8) & 0xffU);
        out[i * 4U + 3U] = (uint8_t)(ctx->state[i] & 0xffU);
    }
}

static inline void haus_sha256(const uint8_t *data, size_t len, uint8_t out[HAUS_SHA256_BYTES]) {
    haus_sha256_ctx_t ctx;
    haus_sha256_init(&ctx);
    haus_sha256_update(&ctx, data, len);
    haus_sha256_final(&ctx, out);
}

// Constant-time memory zeroization and comparison for cryptographic secrets and MACs.
static inline void haus_zeroize(void *ptr, size_t len) {
    volatile uint8_t *p = (volatile uint8_t *)ptr;
    for (size_t i = 0; i < len; ++i) p[i] = 0U;
}

static inline int haus_ct_eq(const uint8_t *a, const uint8_t *b, size_t len) {
    uint8_t diff = 0U;
    for (size_t i = 0; i < len; ++i) diff |= (uint8_t)(a[i] ^ b[i]);
    return diff == 0U;
}

// Streaming RFC 2104 HMAC-SHA256 (zero malloc, safe for MCU stacks).
typedef struct {
    haus_sha256_ctx_t inner;
    uint8_t opad[64];
} haus_hmac_sha256_ctx_t;

static inline void haus_hmac_sha256_init(haus_hmac_sha256_ctx_t *ctx, const uint8_t *key,
                                         size_t key_len) {
    uint8_t k0[64];
    memset(k0, 0, sizeof(k0));
    if (key_len > 64U) {
        haus_sha256(key, key_len, k0);
    } else if (key && key_len > 0U) {
        memcpy(k0, key, key_len);
    }
    uint8_t ipad[64];
    for (size_t i = 0; i < 64U; ++i) {
        ipad[i] = (uint8_t)(k0[i] ^ 0x36U);
        ctx->opad[i] = (uint8_t)(k0[i] ^ 0x5cU);
    }
    haus_sha256_init(&ctx->inner);
    haus_sha256_update(&ctx->inner, ipad, sizeof(ipad));
    haus_zeroize(k0, sizeof(k0));
    haus_zeroize(ipad, sizeof(ipad));
}

static inline void haus_hmac_sha256_update(haus_hmac_sha256_ctx_t *ctx, const uint8_t *data,
                                           size_t len) {
    haus_sha256_update(&ctx->inner, data, len);
}

static inline void haus_hmac_sha256_final(haus_hmac_sha256_ctx_t *ctx,
                                          uint8_t out[HAUS_SHA256_BYTES]) {
    uint8_t inner_hash[HAUS_SHA256_BYTES];
    haus_sha256_final(&ctx->inner, inner_hash);
    haus_sha256_ctx_t outer;
    haus_sha256_init(&outer);
    haus_sha256_update(&outer, ctx->opad, sizeof(ctx->opad));
    haus_sha256_update(&outer, inner_hash, sizeof(inner_hash));
    haus_sha256_final(&outer, out);
    haus_zeroize(inner_hash, sizeof(inner_hash));
    haus_zeroize(ctx, sizeof(*ctx));
}

static inline void haus_hmac_sha256(const uint8_t *key, size_t key_len, const uint8_t *msg,
                                    size_t msg_len, uint8_t out[HAUS_SHA256_BYTES]) {
    haus_hmac_sha256_ctx_t ctx;
    haus_hmac_sha256_init(&ctx, key, key_len);
    haus_hmac_sha256_update(&ctx, msg, msg_len);
    haus_hmac_sha256_final(&ctx, out);
}

// RFC 5869 HKDF-SHA256 (bounded output <= 64 bytes, zero heap allocation).
static inline int haus_hkdf_sha256(const uint8_t *salt, size_t salt_len, const uint8_t *ikm,
                                   size_t ikm_len, const uint8_t *info, size_t info_len,
                                   uint8_t *okm, size_t okm_len) {
    if (!okm || okm_len == 0U || okm_len > 64U) return 0;
    uint8_t zero_salt[HAUS_SHA256_BYTES];
    memset(zero_salt, 0, sizeof(zero_salt));
    const uint8_t *use_salt = (salt && salt_len > 0U) ? salt : zero_salt;
    size_t use_salt_len = (salt && salt_len > 0U) ? salt_len : sizeof(zero_salt);
    uint8_t prk[HAUS_SHA256_BYTES];
    haus_hmac_sha256(use_salt, use_salt_len, ikm, ikm_len, prk);

    uint8_t t[HAUS_SHA256_BYTES];
    size_t t_len = 0U, written = 0U;
    uint8_t counter = 1U;
    while (written < okm_len) {
        haus_hmac_sha256_ctx_t h;
        haus_hmac_sha256_init(&h, prk, sizeof(prk));
        if (t_len > 0U) haus_hmac_sha256_update(&h, t, t_len);
        if (info && info_len > 0U) haus_hmac_sha256_update(&h, info, info_len);
        haus_hmac_sha256_update(&h, &counter, 1U);
        haus_hmac_sha256_final(&h, t);
        t_len = sizeof(t);
        size_t take = okm_len - written;
        if (take > sizeof(t)) take = sizeof(t);
        memcpy(okm + written, t, take);
        written += take;
        counter++;
    }
    haus_zeroize(prk, sizeof(prk));
    haus_zeroize(t, sizeof(t));
    return 1;
}
