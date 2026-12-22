/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The cryptography platform interface over mbedTLS, for ESP-IDF, whose port runs AES, SHA and
 * big-number arithmetic on the chip's accelerators where it has them. The curves come from
 * libsodium (`platform/sodium`): mbedTLS 3.6 has no Ed25519. Builds against mbedTLS 2.28 (the
 * hosts' packages) and 3.x (ESP-IDF).
 */

#include "haus/platform/crypto.h"

#include "mbedtls/aes.h"
#include "mbedtls/bignum.h"
#include "mbedtls/chachapoly.h"
#include "mbedtls/gcm.h"
#include "mbedtls/hkdf.h"
#include "mbedtls/md.h"
#include "mbedtls/platform_util.h"
#include "mbedtls/sha512.h"
#include "mbedtls/version.h"
#if defined(ESP_PLATFORM)
#include "esp_rom_md5.h"
#else
#include "mbedtls/md5.h"
#endif
#include <cstring>

#if MBEDTLS_VERSION_MAJOR < 3
#define HAUS_SHA512_STARTS mbedtls_sha512_starts_ret
#define HAUS_SHA512_UPDATE mbedtls_sha512_update_ret
#define HAUS_SHA512_FINISH mbedtls_sha512_finish_ret
#else
#define HAUS_SHA512_STARTS mbedtls_sha512_starts
#define HAUS_SHA512_UPDATE mbedtls_sha512_update
#define HAUS_SHA512_FINISH mbedtls_sha512_finish
#endif

namespace {

constexpr size_t kModMax = 512U;

/** Big numbers of one modular operation, cleared and freed on every path. */
struct Numbers {
    mbedtls_mpi m, a, b, r, rr;
    Numbers() {
        mbedtls_mpi_init(&m);
        mbedtls_mpi_init(&a);
        mbedtls_mpi_init(&b);
        mbedtls_mpi_init(&r);
        mbedtls_mpi_init(&rr);
    }
    Numbers(const Numbers &) = delete;
    Numbers &operator=(const Numbers &) = delete;
    ~Numbers() { // mbedtls_mpi_free zeroizes the limbs
        mbedtls_mpi_free(&rr);
        mbedtls_mpi_free(&r);
        mbedtls_mpi_free(&b);
        mbedtls_mpi_free(&a);
        mbedtls_mpi_free(&m);
    }
    /** Reads the modulus and the first operand, reduced. */
    bool load(const uint8_t *mod, const uint8_t *first, size_t len) {
        if (mod == nullptr || first == nullptr || len == 0U || len > kModMax || mod[0] == 0U ||
            (mod[len - 1U] & 1U) == 0U)
            return false;
        return mbedtls_mpi_read_binary(&m, mod, len) == 0 && mbedtls_mpi_read_binary(&a, first, len) == 0 &&
               mbedtls_mpi_mod_mpi(&a, &a, &m) == 0;
    }
    bool second(const uint8_t *in, size_t len) {
        return in != nullptr && mbedtls_mpi_read_binary(&b, in, len) == 0 && mbedtls_mpi_mod_mpi(&b, &b, &m) == 0;
    }
    /** Reduces `r` into [0, m) and writes it padded. */
    bool store(uint8_t *out, size_t len) {
        return out != nullptr && mbedtls_mpi_mod_mpi(&r, &r, &m) == 0 && mbedtls_mpi_write_binary(&r, out, len) == 0;
    }
};

} // namespace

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

extern "C" bool haus_platform_aes128_cbc(bool encrypt, const uint8_t key[16], const uint8_t iv[16], const uint8_t *in,
                                         size_t len, uint8_t *out) {
    if (key == nullptr || iv == nullptr || len % 16U != 0U) return false;
    if (len == 0U) return true;
    if (in == nullptr || out == nullptr) return false;
    uint8_t ivCopy[16];
    std::memcpy(ivCopy, iv, sizeof ivCopy);
    mbedtls_aes_context ctx;
    mbedtls_aes_init(&ctx);
    int rc = encrypt ? mbedtls_aes_setkey_enc(&ctx, key, 128) : mbedtls_aes_setkey_dec(&ctx, key, 128);
    if (rc == 0) rc = mbedtls_aes_crypt_cbc(&ctx, encrypt ? MBEDTLS_AES_ENCRYPT : MBEDTLS_AES_DECRYPT, len, ivCopy, in, out);
    mbedtls_aes_free(&ctx);
    mbedtls_platform_zeroize(ivCopy, sizeof ivCopy);
    return rc == 0;
}

extern "C" bool haus_platform_aes128_gcm_seal(const uint8_t key[16], const uint8_t nonce[12], const uint8_t *aad,
                                              size_t aad_len, const uint8_t *in, size_t len, uint8_t *out,
                                              uint8_t tag[16]) {
    if (key == nullptr || nonce == nullptr || tag == nullptr) return false;
    if ((aad == nullptr && aad_len > 0U) || ((in == nullptr || out == nullptr) && len > 0U)) return false;
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    const bool ok = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128) == 0 &&
                    mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, len, nonce, 12U, aad, aad_len, in, out, 16U, tag) == 0;
    mbedtls_gcm_free(&ctx);
    return ok;
}

extern "C" bool haus_platform_aes128_gcm_open(const uint8_t key[16], const uint8_t nonce[12], const uint8_t *aad,
                                              size_t aad_len, const uint8_t *in, size_t len, const uint8_t tag[16],
                                              uint8_t *out) {
    if (out == nullptr && len > 0U) return false;
    bool ok = key != nullptr && nonce != nullptr && tag != nullptr && (aad != nullptr || aad_len == 0U) &&
              (in != nullptr || len == 0U);
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    ok = ok && mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128) == 0 &&
         mbedtls_gcm_auth_decrypt(&ctx, len, nonce, 12U, aad, aad_len, tag, 16U, in, out) == 0;
    mbedtls_gcm_free(&ctx);
    if (!ok && out != nullptr && len > 0U) mbedtls_platform_zeroize(out, len);
    return ok;
}

extern "C" bool haus_platform_md5(const haus_platform_part_t *parts, size_t count, uint8_t out[16]) {
    if (out == nullptr || (parts == nullptr && count > 0U)) return false;
#if defined(ESP_PLATFORM)
    md5_context_t ctx;
    esp_rom_md5_init(&ctx);
    for (size_t i = 0; i < count; ++i) {
        if (parts[i].data == nullptr && parts[i].len > 0U) return false;
        if (parts[i].len > 0U) esp_rom_md5_update(&ctx, parts[i].data, parts[i].len);
    }
    esp_rom_md5_final(out, &ctx);
    return true;
#else
    mbedtls_md5_context ctx;
    mbedtls_md5_init(&ctx);
#if MBEDTLS_VERSION_MAJOR < 3
    bool ok = mbedtls_md5_starts_ret(&ctx) == 0;
    for (size_t i = 0; ok && i < count; ++i) {
        if (parts[i].data == nullptr && parts[i].len > 0U) ok = false;
        else if (parts[i].len > 0U) ok = mbedtls_md5_update_ret(&ctx, parts[i].data, parts[i].len) == 0;
    }
    ok = ok && mbedtls_md5_finish_ret(&ctx, out) == 0;
#else
    bool ok = mbedtls_md5_starts(&ctx) == 0;
    for (size_t i = 0; ok && i < count; ++i) {
        if (parts[i].data == nullptr && parts[i].len > 0U) ok = false;
        else if (parts[i].len > 0U) ok = mbedtls_md5_update(&ctx, parts[i].data, parts[i].len) == 0;
    }
    ok = ok && mbedtls_md5_finish(&ctx, out) == 0;
#endif
    mbedtls_md5_free(&ctx);
    return ok;
#endif
}

extern "C" bool haus_platform_sha512(const haus_platform_part_t *parts, size_t count, uint8_t out[64]) {
    if (out == nullptr || (parts == nullptr && count > 0U)) return false;
    mbedtls_sha512_context ctx;
    mbedtls_sha512_init(&ctx);
    bool ok = HAUS_SHA512_STARTS(&ctx, 0) == 0;
    for (size_t i = 0; ok && i < count; ++i) {
        if (parts[i].data == nullptr && parts[i].len > 0U) ok = false;
        else if (parts[i].len > 0U) ok = HAUS_SHA512_UPDATE(&ctx, parts[i].data, parts[i].len) == 0;
    }
    ok = ok && HAUS_SHA512_FINISH(&ctx, out) == 0;
    mbedtls_sha512_free(&ctx); // zeroizes the state
    return ok;
}

extern "C" bool haus_platform_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                                          const uint8_t *info, size_t info_len, uint8_t *out, size_t out_len) {
    if (out == nullptr || out_len == 0U || out_len > 255U * 64U || ikm == nullptr || ikm_len == 0U ||
        info_len > 1024U)
        return false;
    if ((salt == nullptr && salt_len > 0U) || (info == nullptr && info_len > 0U)) return false;
    const mbedtls_md_info_t *md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA512);
    // mbedtls_hkdf zeroizes its pseudorandom key and output block.
    return md != nullptr && mbedtls_hkdf(md, salt, salt_len, ikm, ikm_len, info, info_len, out, out_len) == 0;
}

extern "C" bool haus_platform_aead_seal(const uint8_t key[32], const uint8_t nonce[12], const uint8_t *aad,
                                        size_t aad_len, const uint8_t *in, size_t len, uint8_t *out, uint8_t tag[16]) {
    if (key == nullptr || nonce == nullptr || tag == nullptr) return false;
    if ((aad == nullptr && aad_len > 0U) || ((in == nullptr || out == nullptr) && len > 0U)) return false;
    mbedtls_chachapoly_context ctx;
    mbedtls_chachapoly_init(&ctx);
    const bool ok = mbedtls_chachapoly_setkey(&ctx, key) == 0 &&
                    mbedtls_chachapoly_encrypt_and_tag(&ctx, len, nonce, aad, aad_len, in, out, tag) == 0;
    mbedtls_chachapoly_free(&ctx); // zeroizes the key
    return ok;
}

extern "C" bool haus_platform_aead_open(const uint8_t key[32], const uint8_t nonce[12], const uint8_t *aad,
                                        size_t aad_len, const uint8_t *in, size_t len, const uint8_t tag[16],
                                        uint8_t *out) {
    if (out == nullptr && len > 0U) return false;
    bool ok = key != nullptr && nonce != nullptr && tag != nullptr && (aad != nullptr || aad_len == 0U) &&
              (in != nullptr || len == 0U);
    mbedtls_chachapoly_context ctx;
    mbedtls_chachapoly_init(&ctx);
    // auth_decrypt decrypts while it authenticates, then zeroizes `out` when the tag differs.
    ok = ok && mbedtls_chachapoly_setkey(&ctx, key) == 0 &&
         mbedtls_chachapoly_auth_decrypt(&ctx, len, nonce, aad, aad_len, tag, in, out) == 0;
    mbedtls_chachapoly_free(&ctx);
    if (!ok && out != nullptr && len > 0U) mbedtls_platform_zeroize(out, len);
    return ok;
}

extern "C" bool haus_platform_mod_exp(uint8_t *out, const uint8_t *base, const uint8_t *exp, size_t exp_len,
                                      const uint8_t *mod, size_t len) {
    if (exp == nullptr || exp_len == 0U || exp_len > kModMax) return false;
    Numbers n;
    // mbedtls_mpi_exp_mod is mbedTLS's exponentiation for secret exponents; on ESP-IDF the port
    // replaces it with the MPI accelerator (audit C7).
    return n.load(mod, base, len) && mbedtls_mpi_read_binary(&n.b, exp, exp_len) == 0 &&
           mbedtls_mpi_exp_mod(&n.r, &n.a, &n.b, &n.m, &n.rr) == 0 && n.store(out, len);
}

extern "C" bool haus_platform_mod_mul(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod,
                                      size_t len) {
    Numbers n;
    return n.load(mod, a, len) && n.second(b, len) && mbedtls_mpi_mul_mpi(&n.r, &n.a, &n.b) == 0 && n.store(out, len);
}

extern "C" bool haus_platform_mod_add(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod,
                                      size_t len) {
    Numbers n;
    return n.load(mod, a, len) && n.second(b, len) && mbedtls_mpi_add_mpi(&n.r, &n.a, &n.b) == 0 && n.store(out, len);
}

extern "C" bool haus_platform_mod_sub(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod,
                                      size_t len) {
    Numbers n;
    // mbedtls_mpi_mod_mpi in store() lifts a negative difference into [0, m).
    return n.load(mod, a, len) && n.second(b, len) && mbedtls_mpi_sub_mpi(&n.r, &n.a, &n.b) == 0 && n.store(out, len);
}
