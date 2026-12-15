/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The cryptography platform interface over mbedTLS, for ESP-IDF, whose port runs AES on the
 * chip's accelerator where it has one.
 */

#include "haus/platform/crypto.h"

#include "mbedtls/aes.h"

extern "C" bool haus_platform_aes128_ecb(bool encrypt, const uint8_t key[16], const uint8_t *in, size_t len,
                                         uint8_t *out) {
    if (key == nullptr || len % 16U != 0U) return false;
    if (len == 0U) return true;
    if (in == nullptr || out == nullptr) return false;
    mbedtls_aes_context ctx;
    mbedtls_aes_init(&ctx);
    int rc = encrypt ? mbedtls_aes_setkey_enc(&ctx, key, 128) : mbedtls_aes_setkey_dec(&ctx, key, 128);
    for (size_t at = 0; rc == 0 && at < len; at += 16U)
        rc = mbedtls_aes_crypt_ecb(&ctx, encrypt ? MBEDTLS_AES_ENCRYPT : MBEDTLS_AES_DECRYPT, in + at, out + at);
    mbedtls_aes_free(&ctx); // zeroizes the key schedule
    return rc == 0;
}
