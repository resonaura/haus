/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The cryptography platform interface over OpenSSL's libcrypto, for POSIX hosts. */

#include "haus/platform/crypto.h"

#include <climits>
#include <openssl/evp.h>

extern "C" bool haus_platform_aes128_ecb(bool encrypt, const uint8_t key[16], const uint8_t *in, size_t len,
                                         uint8_t *out) {
    if (key == nullptr || len % 16U != 0U || len > static_cast<size_t>(INT_MAX)) return false;
    if (len == 0U) return true;
    if (in == nullptr || out == nullptr) return false;
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (ctx == nullptr) return false;
    int written = 0;
    int last = 0;
    const bool ok = EVP_CipherInit_ex(ctx, EVP_aes_128_ecb(), nullptr, key, nullptr, encrypt ? 1 : 0) == 1 &&
                    EVP_CIPHER_CTX_set_padding(ctx, 0) == 1 &&
                    EVP_CipherUpdate(ctx, out, &written, in, static_cast<int>(len)) == 1 &&
                    EVP_CipherFinal_ex(ctx, out + written, &last) == 1 &&
                    static_cast<size_t>(written) + static_cast<size_t>(last) == len;
    EVP_CIPHER_CTX_free(ctx); // clears the key schedule
    return ok;
}
