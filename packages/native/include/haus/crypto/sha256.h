/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of SHA-256, HMAC-SHA256 (RFC 2104) and HKDF-SHA256 (RFC 5869) with outputs of at most
 * 64 bytes; implemented by haus/crypto/sha256.hpp. Contexts are plain structs a caller may keep
 * anywhere; a context must come from the matching init before update or final.
 *
 * Null pointers are tolerated: null data with a length is empty data and a null key is the
 * empty key. Calls without a context or an output do nothing; haus_ct_eq answers 0 for null
 * buffers with a nonzero length and haus_hkdf_sha256 answers 0 without an output.
 */

#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_SHA256_BYTES 32U

typedef struct {
    uint32_t state[8];
    uint64_t bit_len;
    uint8_t buf[64];
    size_t buf_len;
} haus_sha256_ctx_t;

typedef struct {
    haus_sha256_ctx_t inner;
    uint8_t opad[64];
} haus_hmac_sha256_ctx_t;

void haus_sha256_init(haus_sha256_ctx_t *ctx);
void haus_sha256_update(haus_sha256_ctx_t *ctx, const uint8_t *data, size_t len);
void haus_sha256_final(haus_sha256_ctx_t *ctx, uint8_t out[HAUS_SHA256_BYTES]);
void haus_sha256(const uint8_t *data, size_t len, uint8_t out[HAUS_SHA256_BYTES]);

/* Zeroization that is not optimized away, and a comparison in time independent of contents. */
void haus_zeroize(void *ptr, size_t len);
int haus_ct_eq(const uint8_t *a, const uint8_t *b, size_t len);

/* Streaming HMAC-SHA256; final zeroizes the context. */
void haus_hmac_sha256_init(haus_hmac_sha256_ctx_t *ctx, const uint8_t *key, size_t key_len);
void haus_hmac_sha256_update(haus_hmac_sha256_ctx_t *ctx, const uint8_t *data, size_t len);
void haus_hmac_sha256_final(haus_hmac_sha256_ctx_t *ctx, uint8_t out[HAUS_SHA256_BYTES]);
void haus_hmac_sha256(const uint8_t *key, size_t key_len, const uint8_t *msg, size_t msg_len,
                      uint8_t out[HAUS_SHA256_BYTES]);

/* Fills okm_len (1..64) bytes and answers 1; answers 0 for any other length. An absent salt is
 * 32 zero bytes, as RFC 5869 specifies. */
int haus_hkdf_sha256(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                     const uint8_t *info, size_t info_len, uint8_t *okm, size_t okm_len);

#ifdef __cplusplus
}
#endif
