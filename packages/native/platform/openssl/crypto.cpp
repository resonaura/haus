/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The cryptography platform interface over OpenSSL's libcrypto, for POSIX hosts. */

#include "haus/platform/crypto.h"

#include <climits>
#include <cstring>
#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/kdf.h>
#include <openssl/params.h>

namespace {

constexpr size_t kModMax = 512U;

bool fits(size_t len) { return len <= static_cast<size_t>(INT_MAX); }

/** A raw X25519 or Ed25519 private key, freed by the caller (the library clears it). */
EVP_PKEY *privateKey(int type, const uint8_t key[32]) {
    return EVP_PKEY_new_raw_private_key(type, nullptr, key, 32U);
}

bool publicOf(int type, uint8_t out[32], const uint8_t key[32]) {
    if (out == nullptr || key == nullptr) return false;
    EVP_PKEY *pkey = privateKey(type, key);
    size_t len = 32U;
    const bool ok = pkey != nullptr && EVP_PKEY_get_raw_public_key(pkey, out, &len) == 1 && len == 32U;
    EVP_PKEY_free(pkey);
    return ok;
}

/** Big numbers of one modular operation; secrets live in the secure heap where it is set up. */
struct Numbers {
    BN_CTX *ctx = BN_CTX_secure_new();
    BIGNUM *m = BN_new();
    BIGNUM *a = BN_secure_new();
    BIGNUM *b = BN_secure_new();
    BIGNUM *r = BN_secure_new();
    Numbers() = default;
    Numbers(const Numbers &) = delete;
    Numbers &operator=(const Numbers &) = delete;
    ~Numbers() {
        BN_clear_free(r);
        BN_clear_free(b);
        BN_clear_free(a);
        BN_free(m);
        BN_CTX_free(ctx);
    }
    [[nodiscard]] bool ready() const {
        return ctx != nullptr && m != nullptr && a != nullptr && b != nullptr && r != nullptr;
    }
    /** Reads the modulus and the first operand, reduced. */
    bool load(const uint8_t *mod, const uint8_t *first, size_t len) {
        if (!ready() || mod == nullptr || first == nullptr || len == 0U || len > kModMax || mod[0] == 0U ||
            (mod[len - 1U] & 1U) == 0U)
            return false;
        return BN_bin2bn(mod, static_cast<int>(len), m) != nullptr &&
               BN_bin2bn(first, static_cast<int>(len), a) != nullptr && BN_nnmod(a, a, m, ctx) == 1;
    }
    bool second(const uint8_t *in, size_t len) {
        return in != nullptr && BN_bin2bn(in, static_cast<int>(len), b) != nullptr && BN_nnmod(b, b, m, ctx) == 1;
    }
    bool store(uint8_t *out, size_t len) const {
        return out != nullptr && BN_bn2binpad(r, out, static_cast<int>(len)) == static_cast<int>(len);
    }
};

using Binary = int (*)(BIGNUM *, const BIGNUM *, const BIGNUM *, const BIGNUM *, BN_CTX *);

bool binary(Binary op, uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod, size_t len) {
    Numbers n;
    return n.load(mod, a, len) && n.second(b, len) && op(n.r, n.a, n.b, n.m, n.ctx) == 1 && n.store(out, len);
}

} // namespace

extern "C" bool haus_platform_aes128_ecb(bool encrypt, const uint8_t key[16], const uint8_t *in, size_t len,
                                         uint8_t *out) {
    if (key == nullptr || len % 16U != 0U || !fits(len)) return false;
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

extern "C" bool haus_platform_aes128_cbc(bool encrypt, const uint8_t key[16], const uint8_t iv[16], const uint8_t *in,
                                         size_t len, uint8_t *out) {
    if (key == nullptr || iv == nullptr || len % 16U != 0U || !fits(len)) return false;
    if (len == 0U) return true;
    if (in == nullptr || out == nullptr) return false;
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (ctx == nullptr) return false;
    int written = 0, last = 0;
    const bool ok = EVP_CipherInit_ex(ctx, EVP_aes_128_cbc(), nullptr, key, iv, encrypt ? 1 : 0) == 1 &&
                    EVP_CIPHER_CTX_set_padding(ctx, 0) == 1 &&
                    EVP_CipherUpdate(ctx, out, &written, in, static_cast<int>(len)) == 1 &&
                    EVP_CipherFinal_ex(ctx, out + written, &last) == 1 &&
                    static_cast<size_t>(written) + static_cast<size_t>(last) == len;
    EVP_CIPHER_CTX_free(ctx);
    return ok;
}

extern "C" bool haus_platform_aes128_gcm_seal(const uint8_t key[16], const uint8_t nonce[12], const uint8_t *aad,
                                              size_t aad_len, const uint8_t *in, size_t len, uint8_t *out,
                                              uint8_t tag[16]) {
    if (key == nullptr || nonce == nullptr || tag == nullptr || !fits(len) || !fits(aad_len)) return false;
    if ((aad == nullptr && aad_len > 0U) || ((in == nullptr || out == nullptr) && len > 0U)) return false;
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    int written = 0, total = 0;
    bool ok = ctx != nullptr && EVP_EncryptInit_ex(ctx, EVP_aes_128_gcm(), nullptr, nullptr, nullptr) == 1 &&
              EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, 12, nullptr) == 1 &&
              EVP_EncryptInit_ex(ctx, nullptr, nullptr, key, nonce) == 1;
    if (ok && aad_len > 0U) ok = EVP_EncryptUpdate(ctx, nullptr, &written, aad, static_cast<int>(aad_len)) == 1;
    if (ok && len > 0U) { ok = EVP_EncryptUpdate(ctx, out, &written, in, static_cast<int>(len)) == 1; total = written; }
    uint8_t spare[16];
    ok = ok && EVP_EncryptFinal_ex(ctx, len > 0U ? out + total : spare, &written) == 1 &&
         static_cast<size_t>(total + written) == len && EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, 16, tag) == 1;
    EVP_CIPHER_CTX_free(ctx);
    return ok;
}

extern "C" bool haus_platform_aes128_gcm_open(const uint8_t key[16], const uint8_t nonce[12], const uint8_t *aad,
                                              size_t aad_len, const uint8_t *in, size_t len, const uint8_t tag[16],
                                              uint8_t *out) {
    if (out == nullptr && len > 0U) return false;
    bool ok = key != nullptr && nonce != nullptr && tag != nullptr && fits(len) && fits(aad_len) &&
              (aad != nullptr || aad_len == 0U) && (in != nullptr || len == 0U);
    EVP_CIPHER_CTX *ctx = ok ? EVP_CIPHER_CTX_new() : nullptr;
    uint8_t expected[16];
    if (tag != nullptr) std::memcpy(expected, tag, sizeof expected);
    int written = 0, total = 0;
    ok = ok && ctx != nullptr && EVP_DecryptInit_ex(ctx, EVP_aes_128_gcm(), nullptr, nullptr, nullptr) == 1 &&
         EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, 12, nullptr) == 1 &&
         EVP_DecryptInit_ex(ctx, nullptr, nullptr, key, nonce) == 1;
    if (ok && aad_len > 0U) ok = EVP_DecryptUpdate(ctx, nullptr, &written, aad, static_cast<int>(aad_len)) == 1;
    if (ok && len > 0U) { ok = EVP_DecryptUpdate(ctx, out, &written, in, static_cast<int>(len)) == 1; total = written; }
    uint8_t spare[16];
    ok = ok && EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, 16, expected) == 1 &&
         EVP_DecryptFinal_ex(ctx, len > 0U ? out + total : spare, &written) == 1 &&
         static_cast<size_t>(total + written) == len;
    EVP_CIPHER_CTX_free(ctx);
    if (!ok && out != nullptr && len > 0U) OPENSSL_cleanse(out, len);
    return ok;
}

extern "C" bool haus_platform_md5(const haus_platform_part_t *parts, size_t count, uint8_t out[16]) {
    if (out == nullptr || (parts == nullptr && count > 0U)) return false;
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    bool ok = ctx != nullptr && EVP_DigestInit_ex(ctx, EVP_md5(), nullptr) == 1;
    for (size_t i = 0; ok && i < count; ++i) {
        if (parts[i].data == nullptr && parts[i].len > 0U) ok = false;
        else if (parts[i].len > 0U) ok = EVP_DigestUpdate(ctx, parts[i].data, parts[i].len) == 1;
    }
    unsigned int len = 0U;
    ok = ok && EVP_DigestFinal_ex(ctx, out, &len) == 1 && len == 16U;
    EVP_MD_CTX_free(ctx);
    return ok;
}

extern "C" bool haus_platform_sha512(const haus_platform_part_t *parts, size_t count, uint8_t out[64]) {
    if (out == nullptr || (parts == nullptr && count > 0U)) return false;
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    bool ok = ctx != nullptr && EVP_DigestInit_ex(ctx, EVP_sha512(), nullptr) == 1;
    for (size_t i = 0; ok && i < count; ++i) {
        if (parts[i].data == nullptr && parts[i].len > 0U) ok = false;
        else if (parts[i].len > 0U) ok = EVP_DigestUpdate(ctx, parts[i].data, parts[i].len) == 1;
    }
    unsigned int len = 0U;
    ok = ok && EVP_DigestFinal_ex(ctx, out, &len) == 1 && len == 64U;
    EVP_MD_CTX_free(ctx); // clears the state
    return ok;
}

extern "C" bool haus_platform_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                                          const uint8_t *info, size_t info_len, uint8_t *out, size_t out_len) {
    if (out == nullptr || out_len == 0U || out_len > 255U * 64U || ikm == nullptr || ikm_len == 0U ||
        info_len > 1024U)
        return false;
    if ((salt == nullptr && salt_len > 0U) || (info == nullptr && info_len > 0U)) return false;
    EVP_KDF *kdf = EVP_KDF_fetch(nullptr, OSSL_KDF_NAME_HKDF, nullptr);
    EVP_KDF_CTX *ctx = kdf != nullptr ? EVP_KDF_CTX_new(kdf) : nullptr;
    char digest[] = "SHA512";
    OSSL_PARAM params[5];
    size_t n = 0;
    params[n++] = OSSL_PARAM_construct_utf8_string(OSSL_KDF_PARAM_DIGEST, digest, 0U);
    params[n++] = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_KEY, const_cast<uint8_t *>(ikm), ikm_len);
    if (salt_len > 0U)
        params[n++] = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_SALT, const_cast<uint8_t *>(salt), salt_len);
    if (info_len > 0U)
        params[n++] = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_INFO, const_cast<uint8_t *>(info), info_len);
    params[n] = OSSL_PARAM_construct_end();
    const bool ok = ctx != nullptr && EVP_KDF_derive(ctx, out, out_len, params) == 1;
    EVP_KDF_CTX_free(ctx); // clears the key material
    EVP_KDF_free(kdf);
    return ok;
}

extern "C" bool haus_platform_aead_seal(const uint8_t key[32], const uint8_t nonce[12], const uint8_t *aad,
                                        size_t aad_len, const uint8_t *in, size_t len, uint8_t *out, uint8_t tag[16]) {
    if (key == nullptr || nonce == nullptr || tag == nullptr || !fits(len) || !fits(aad_len)) return false;
    if ((aad == nullptr && aad_len > 0U) || ((in == nullptr || out == nullptr) && len > 0U)) return false;
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    int written = 0;
    bool ok = ctx != nullptr && EVP_EncryptInit_ex(ctx, EVP_chacha20_poly1305(), nullptr, nullptr, nullptr) == 1 &&
              EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, 12, nullptr) == 1 &&
              EVP_EncryptInit_ex(ctx, nullptr, nullptr, key, nonce) == 1;
    if (ok && aad_len > 0U) ok = EVP_EncryptUpdate(ctx, nullptr, &written, aad, static_cast<int>(aad_len)) == 1;
    int total = 0;
    if (ok && len > 0U) {
        ok = EVP_EncryptUpdate(ctx, out, &written, in, static_cast<int>(len)) == 1;
        total = written;
    }
    uint8_t spare[16];
    ok = ok && EVP_EncryptFinal_ex(ctx, len > 0U ? out + total : spare, &written) == 1 &&
         static_cast<size_t>(total + written) == len && EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_GET_TAG, 16, tag) == 1;
    EVP_CIPHER_CTX_free(ctx);
    return ok;
}

extern "C" bool haus_platform_aead_open(const uint8_t key[32], const uint8_t nonce[12], const uint8_t *aad,
                                        size_t aad_len, const uint8_t *in, size_t len, const uint8_t tag[16],
                                        uint8_t *out) {
    if (out == nullptr && len > 0U) return false;
    bool ok = key != nullptr && nonce != nullptr && tag != nullptr && fits(len) && fits(aad_len) &&
              (aad != nullptr || aad_len == 0U) && (in != nullptr || len == 0U);
    EVP_CIPHER_CTX *ctx = ok ? EVP_CIPHER_CTX_new() : nullptr;
    uint8_t expected[16];
    if (tag != nullptr) std::memcpy(expected, tag, sizeof(expected));
    int written = 0;
    ok = ok && ctx != nullptr && EVP_DecryptInit_ex(ctx, EVP_chacha20_poly1305(), nullptr, nullptr, nullptr) == 1 &&
         EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, 12, nullptr) == 1 &&
         EVP_DecryptInit_ex(ctx, nullptr, nullptr, key, nonce) == 1;
    if (ok && aad_len > 0U) ok = EVP_DecryptUpdate(ctx, nullptr, &written, aad, static_cast<int>(aad_len)) == 1;
    int total = 0;
    if (ok && len > 0U) {
        ok = EVP_DecryptUpdate(ctx, out, &written, in, static_cast<int>(len)) == 1;
        total = written;
    }
    uint8_t spare[16];
    ok = ok && EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_TAG, 16, expected) == 1 &&
         EVP_DecryptFinal_ex(ctx, len > 0U ? out + total : spare, &written) == 1 &&
         static_cast<size_t>(total + written) == len;
    EVP_CIPHER_CTX_free(ctx);
    if (!ok && out != nullptr && len > 0U) OPENSSL_cleanse(out, len);
    return ok;
}

extern "C" bool haus_platform_x25519(uint8_t out[32], const uint8_t scalar[32], const uint8_t point[32]) {
    if (out == nullptr || scalar == nullptr || point == nullptr) return false;
    EVP_PKEY *own = privateKey(EVP_PKEY_X25519, scalar);
    EVP_PKEY *peer = EVP_PKEY_new_raw_public_key(EVP_PKEY_X25519, nullptr, point, 32U);
    EVP_PKEY_CTX *ctx = own != nullptr ? EVP_PKEY_CTX_new(own, nullptr) : nullptr;
    size_t len = 32U;
    // OpenSSL refuses an all-zero shared secret itself.
    const bool ok = peer != nullptr && ctx != nullptr && EVP_PKEY_derive_init(ctx) == 1 &&
                    EVP_PKEY_derive_set_peer(ctx, peer) == 1 && EVP_PKEY_derive(ctx, out, &len) == 1 && len == 32U;
    EVP_PKEY_CTX_free(ctx);
    EVP_PKEY_free(peer);
    EVP_PKEY_free(own);
    if (!ok) OPENSSL_cleanse(out, 32U);
    return ok;
}

extern "C" bool haus_platform_x25519_public(uint8_t out[32], const uint8_t scalar[32]) {
    return publicOf(EVP_PKEY_X25519, out, scalar);
}

extern "C" bool haus_platform_ed25519_public(uint8_t out[32], const uint8_t seed[32]) {
    return publicOf(EVP_PKEY_ED25519, out, seed);
}

extern "C" bool haus_platform_ed25519_sign(uint8_t sig[64], const uint8_t seed[32], const uint8_t *msg, size_t len) {
    if (sig == nullptr || seed == nullptr || (msg == nullptr && len > 0U)) return false;
    static const uint8_t kEmpty[1] = {0U};
    EVP_PKEY *pkey = privateKey(EVP_PKEY_ED25519, seed);
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    size_t written = 64U;
    const bool ok = pkey != nullptr && ctx != nullptr &&
                    EVP_DigestSignInit(ctx, nullptr, nullptr, nullptr, pkey) == 1 &&
                    EVP_DigestSign(ctx, sig, &written, len > 0U ? msg : kEmpty, len) == 1 && written == 64U;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(pkey);
    return ok;
}

extern "C" bool haus_platform_ed25519_verify(const uint8_t sig[64], const uint8_t key[32], const uint8_t *msg,
                                             size_t len) {
    if (sig == nullptr || key == nullptr || (msg == nullptr && len > 0U)) return false;
    static const uint8_t kEmpty[1] = {0U};
    EVP_PKEY *pkey = EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, nullptr, key, 32U);
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    const bool ok = pkey != nullptr && ctx != nullptr &&
                    EVP_DigestVerifyInit(ctx, nullptr, nullptr, nullptr, pkey) == 1 &&
                    EVP_DigestVerify(ctx, sig, 64U, len > 0U ? msg : kEmpty, len) == 1;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(pkey);
    return ok;
}

extern "C" bool haus_platform_mod_exp(uint8_t *out, const uint8_t *base, const uint8_t *exp, size_t exp_len,
                                      const uint8_t *mod, size_t len) {
    if (exp == nullptr || exp_len == 0U || exp_len > kModMax) return false;
    Numbers n;
    if (!n.load(mod, base, len) || BN_bin2bn(exp, static_cast<int>(exp_len), n.b) == nullptr) return false;
    // The secret exponent takes OpenSSL's constant-time ladder, never BN_mod_exp_mont_word (C4).
    BN_set_flags(n.a, BN_FLG_CONSTTIME);
    BN_set_flags(n.b, BN_FLG_CONSTTIME);
    return BN_mod_exp_mont_consttime(n.r, n.a, n.b, n.m, n.ctx, nullptr) == 1 && n.store(out, len);
}

extern "C" bool haus_platform_mod_mul(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod,
                                      size_t len) {
    return binary(BN_mod_mul, out, a, b, mod, len);
}

extern "C" bool haus_platform_mod_add(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod,
                                      size_t len) {
    return binary(BN_mod_add, out, a, b, mod, len);
}

extern "C" bool haus_platform_mod_sub(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod,
                                      size_t len) {
    return binary(BN_mod_sub, out, a, b, mod, len);
}
