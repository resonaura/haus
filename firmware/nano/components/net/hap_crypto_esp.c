/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * ESP-IDF (mbedTLS 3.6 + esp_random + RFC 7748/8032) cryptographic backend
 * for HomeKit HAP IP Controller (hap.c / hap_crypto.h).
 */

#include "hap_crypto.h"

#if defined(ESP_PLATFORM)

#include "../sha256.h"
#include "ed25519.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_random.h"
#include "mbedtls/bignum.h"
#include "mbedtls/chachapoly.h"
#include "mbedtls/hkdf.h"
#include "mbedtls/md.h"
#include "mbedtls/sha512.h"

// RFC 3526 Group 15 3072-bit MODP safe prime (stored in flash .rodata, 0 B DRAM).
static const uint8_t HAUS_SRP_N_3072[HAUS_HAP_SRP_BYTES] = {
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xc9, 0x0f, 0xda, 0xa2, 0x21, 0x68, 0xc2, 0x34,
    0xc4, 0xc6, 0x62, 0x8b, 0x80, 0xdc, 0x1c, 0xd1, 0x29, 0x02, 0x4e, 0x08, 0x8a, 0x67, 0xcc, 0x74,
    0x02, 0x0b, 0xbe, 0xa6, 0x3b, 0x13, 0x9b, 0x22, 0x51, 0x4a, 0x08, 0x79, 0x8e, 0x34, 0x04, 0xdd,
    0xef, 0x95, 0x19, 0xb3, 0xcd, 0x3a, 0x43, 0x1b, 0x30, 0x2b, 0x0a, 0x6d, 0xf2, 0x5f, 0x14, 0x37,
    0x4f, 0xe1, 0x35, 0x6d, 0x6d, 0x51, 0xc2, 0x45, 0xe4, 0x85, 0xb5, 0x76, 0x62, 0x5e, 0x7e, 0xc6,
    0xf4, 0x4c, 0x42, 0xe9, 0xa6, 0x37, 0xed, 0x6b, 0x0b, 0xff, 0x5c, 0xb6, 0xf4, 0x06, 0xb7, 0xed,
    0xee, 0x38, 0x6b, 0xfb, 0x5a, 0x89, 0x9f, 0xa5, 0xae, 0x9f, 0x24, 0x11, 0x7c, 0x4b, 0x1f, 0xe6,
    0x49, 0x28, 0x66, 0x51, 0xec, 0xe4, 0x5b, 0x3d, 0xc2, 0x00, 0x7c, 0xb8, 0xa1, 0x63, 0xbf, 0x05,
    0x98, 0xda, 0x48, 0x36, 0x1c, 0x55, 0xd3, 0x9a, 0x69, 0x16, 0x3f, 0xa8, 0xfd, 0x24, 0xcf, 0x5f,
    0x83, 0x65, 0x5d, 0x23, 0xdc, 0xa3, 0xad, 0x96, 0x1c, 0x62, 0xf3, 0x56, 0x20, 0x85, 0x52, 0xbb,
    0x9e, 0xd5, 0x29, 0x07, 0x70, 0x96, 0x96, 0x6d, 0x67, 0x0c, 0x35, 0x4e, 0x4a, 0xbc, 0x98, 0x04,
    0xf1, 0x74, 0x6c, 0x08, 0xca, 0x18, 0x21, 0x7c, 0x32, 0x90, 0x5e, 0x46, 0x2e, 0x36, 0xce, 0x3b,
    0xe3, 0x9e, 0x77, 0x2c, 0x18, 0x0e, 0x86, 0x03, 0x9b, 0x27, 0x83, 0xa2, 0xec, 0x07, 0xa2, 0x8f,
    0xb5, 0xc5, 0x5d, 0xf0, 0x6f, 0x4c, 0x52, 0xc9, 0xde, 0x2b, 0xcb, 0xf6, 0x95, 0x58, 0x17, 0x18,
    0x39, 0x95, 0x49, 0x7c, 0xea, 0x95, 0x6a, 0xe5, 0x15, 0xd2, 0x26, 0x18, 0x98, 0xfa, 0x05, 0x10,
    0x15, 0x72, 0x8e, 0x5a, 0x8a, 0xaa, 0xc4, 0x2d, 0xad, 0x33, 0x17, 0x0d, 0x04, 0x50, 0x7a, 0x33,
    0xa8, 0x55, 0x21, 0xab, 0xdf, 0x1c, 0xba, 0x64, 0xec, 0xfb, 0x85, 0x04, 0x58, 0xdb, 0xef, 0x0a,
    0x8a, 0xea, 0x71, 0x57, 0x5d, 0x06, 0x0c, 0x7d, 0xb3, 0x97, 0x0f, 0x85, 0xa6, 0xe1, 0xe4, 0xc7,
    0xab, 0xf5, 0xae, 0x8c, 0xdb, 0x09, 0x33, 0xd7, 0x1e, 0x8c, 0x94, 0xe0, 0x4a, 0x25, 0x61, 0x9d,
    0xce, 0xe3, 0xd2, 0x26, 0x1a, 0xd2, 0xee, 0x6b, 0xf1, 0x2f, 0xfa, 0x06, 0xd9, 0x8a, 0x08, 0x64,
    0xd8, 0x76, 0x02, 0x73, 0x3e, 0xc8, 0x6a, 0x64, 0x52, 0x1f, 0x2b, 0x18, 0x17, 0x7b, 0x20, 0x0c,
    0xbb, 0xe1, 0x17, 0x57, 0x7a, 0x61, 0x5d, 0x6c, 0x77, 0x09, 0x88, 0xc0, 0xba, 0xd9, 0x46, 0xe2,
    0x08, 0xe2, 0x4f, 0xa0, 0x74, 0xe5, 0xab, 0x31, 0x43, 0xdb, 0x5b, 0xfc, 0xe0, 0xfd, 0x10, 0x8e,
    0x4b, 0x82, 0xd1, 0x20, 0xa9, 0x3a, 0xd2, 0xca, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

bool haus_hap_random(uint8_t *out, size_t len) {
    if (!out || len == 0U) return false;
    esp_fill_random(out, len);
    return true;
}

bool haus_hap_sha512(const uint8_t *data, size_t len, uint8_t out[HAUS_HAP_SHA512_BYTES]) {
    if (!out || (!data && len > 0U)) return false;
    return mbedtls_sha512(data, len, out, 0) == 0;
}

bool haus_hap_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                          const uint8_t *info, size_t info_len, uint8_t *okm, size_t okm_len) {
    if (!ikm || !okm || okm_len == 0U || okm_len > 128U) return false;
    const mbedtls_md_info_t *md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA512);
    if (!md) return false;
    return mbedtls_hkdf(md, salt, salt_len, ikm, ikm_len, info, info_len, okm, okm_len) == 0;
}

bool haus_hap_aead_encrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                           size_t aad_len, const uint8_t *pt, size_t pt_len, uint8_t *ct,
                           uint8_t tag[16]) {
    if (!key || !nonce12 || !tag) return false;
    mbedtls_chachapoly_context ctx;
    mbedtls_chachapoly_init(&ctx);
    bool ok = mbedtls_chachapoly_setkey(&ctx, key) == 0 &&
              mbedtls_chachapoly_encrypt_and_tag(&ctx, pt_len, nonce12, aad, aad_len, pt, ct,
                                                 tag) == 0;
    mbedtls_chachapoly_free(&ctx);
    return ok;
}

bool haus_hap_aead_decrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                           size_t aad_len, const uint8_t *ct, size_t ct_len, const uint8_t tag[16],
                           uint8_t *pt) {
    if (!key || !nonce12 || !tag) return false;
    mbedtls_chachapoly_context ctx;
    mbedtls_chachapoly_init(&ctx);
    bool ok = mbedtls_chachapoly_setkey(&ctx, key) == 0 &&
              mbedtls_chachapoly_auth_decrypt(&ctx, ct_len, nonce12, aad, aad_len, tag, ct, pt) ==
                  0;
    mbedtls_chachapoly_free(&ctx);
    if (!ok && pt && ct_len > 0U) haus_zeroize(pt, ct_len);
    return ok;
}

bool haus_hap_x25519_keygen(uint8_t sk[32], uint8_t pk[32]) {
    if (!sk || !pk || !haus_hap_random(sk, 32U)) return false;
    return haus_x25519_base(pk, sk);
}

bool haus_hap_x25519_shared(const uint8_t sk[32], const uint8_t peer_pk[32], uint8_t shared[32]) {
    if (!sk || !peer_pk || !shared) return false;
    return haus_x25519_scalarmult(shared, sk, peer_pk);
}

bool haus_hap_ed25519_keygen(uint8_t seed[32], uint8_t pk[32]) {
    if (!seed || !pk || !haus_hap_random(seed, 32U)) return false;
    return haus_ed25519_pk_from_seed(seed, pk);
}

bool haus_hap_ed25519_sign(const uint8_t seed[32], const uint8_t *msg, size_t msg_len,
                           uint8_t sig[64]) {
    if (!seed || !sig || (!msg && msg_len > 0U)) return false;
    return haus_ed25519_sign_pure(seed, msg, msg_len, sig);
}

bool haus_hap_ed25519_verify(const uint8_t pk[32], const uint8_t *msg, size_t msg_len,
                             const uint8_t sig[64]) {
    if (!pk || !sig || (!msg && msg_len > 0U)) return false;
    return haus_ed25519_verify_pure(pk, msg, msg_len, sig);
}

static bool esp_srp_compute_k(mbedtls_mpi *k_out) {
    uint8_t pad_g[HAUS_HAP_SRP_BYTES];
    memset(pad_g, 0, sizeof(pad_g));
    pad_g[HAUS_HAP_SRP_BYTES - 1U] = 5U;
    uint8_t h[HAUS_HAP_SHA512_BYTES];
    mbedtls_sha512_context c;
    mbedtls_sha512_init(&c);
    bool ok = mbedtls_sha512_starts(&c, 0) == 0 &&
              mbedtls_sha512_update(&c, HAUS_SRP_N_3072, HAUS_HAP_SRP_BYTES) == 0 &&
              mbedtls_sha512_update(&c, pad_g, HAUS_HAP_SRP_BYTES) == 0 &&
              mbedtls_sha512_finish(&c, h) == 0 &&
              mbedtls_mpi_read_binary(k_out, h, sizeof(h)) == 0;
    mbedtls_sha512_free(&c);
    return ok;
}

static bool esp_srp_compute_x(const char *pin, const uint8_t salt[16], mbedtls_mpi *x_out) {
    char up[64];
    int n = snprintf(up, sizeof(up), "Pair-Setup:%s", pin);
    if (n <= 0 || (size_t)n >= sizeof(up)) return false;
    uint8_t inner[HAUS_HAP_SHA512_BYTES], cat[16U + HAUS_HAP_SHA512_BYTES], h[HAUS_HAP_SHA512_BYTES];
    bool ok = haus_hap_sha512((const uint8_t *)up, (size_t)n, inner);
    if (ok) {
        memcpy(cat, salt, 16U);
        memcpy(cat + 16U, inner, HAUS_HAP_SHA512_BYTES);
        ok = haus_hap_sha512(cat, sizeof(cat), h) &&
             mbedtls_mpi_read_binary(x_out, h, sizeof(h)) == 0;
    }
    haus_zeroize(up, sizeof(up));
    haus_zeroize(inner, sizeof(inner));
    haus_zeroize(cat, sizeof(cat));
    return ok;
}

static bool esp_srp_compute_proofs(const uint8_t salt[16],
                                   const uint8_t a_pad[HAUS_HAP_SRP_BYTES],
                                   const uint8_t b_pad[HAUS_HAP_SRP_BYTES],
                                   const uint8_t key[HAUS_HAP_SHA512_BYTES],
                                   uint8_t m1[HAUS_HAP_SHA512_BYTES],
                                   uint8_t m2[HAUS_HAP_SHA512_BYTES]) {
    uint8_t hn[HAUS_HAP_SHA512_BYTES], hg[HAUS_HAP_SHA512_BYTES], hi[HAUS_HAP_SHA512_BYTES];
    uint8_t hng[HAUS_HAP_SHA512_BYTES], g_byte = 5U;
    if (!haus_hap_sha512(HAUS_SRP_N_3072, HAUS_HAP_SRP_BYTES, hn) ||
        !haus_hap_sha512(&g_byte, 1U, hg) ||
        !haus_hap_sha512((const uint8_t *)"Pair-Setup", 10U, hi))
        return false;
    for (size_t i = 0; i < HAUS_HAP_SHA512_BYTES; ++i) hng[i] = (uint8_t)(hn[i] ^ hg[i]);

    mbedtls_sha512_context c;
    mbedtls_sha512_init(&c);
    bool ok = mbedtls_sha512_starts(&c, 0) == 0 &&
              mbedtls_sha512_update(&c, hng, sizeof(hng)) == 0 &&
              mbedtls_sha512_update(&c, hi, sizeof(hi)) == 0 &&
              mbedtls_sha512_update(&c, salt, 16U) == 0 &&
              mbedtls_sha512_update(&c, a_pad, HAUS_HAP_SRP_BYTES) == 0 &&
              mbedtls_sha512_update(&c, b_pad, HAUS_HAP_SRP_BYTES) == 0 &&
              mbedtls_sha512_update(&c, key, HAUS_HAP_SHA512_BYTES) == 0 &&
              mbedtls_sha512_finish(&c, m1) == 0 &&
              mbedtls_sha512_starts(&c, 0) == 0 &&
              mbedtls_sha512_update(&c, a_pad, HAUS_HAP_SRP_BYTES) == 0 &&
              mbedtls_sha512_update(&c, m1, HAUS_HAP_SHA512_BYTES) == 0 &&
              mbedtls_sha512_update(&c, key, HAUS_HAP_SHA512_BYTES) == 0 &&
              mbedtls_sha512_finish(&c, m2) == 0;
    mbedtls_sha512_free(&c);
    return ok;
}

bool haus_hap_srp_client_step(const char *pin, const uint8_t salt[16],
                              const uint8_t server_pub[HAUS_HAP_SRP_BYTES],
                              haus_hap_srp_client_t *out) {
    if (!pin || !salt || !server_pub || !out) return false;
    mbedtls_mpi N, g, k, a, A, B, u, x, gx, kgx, base, exp, S, rem, rr;
    mbedtls_mpi_init(&N);
    mbedtls_mpi_init(&g);
    mbedtls_mpi_init(&k);
    mbedtls_mpi_init(&a);
    mbedtls_mpi_init(&A);
    mbedtls_mpi_init(&B);
    mbedtls_mpi_init(&u);
    mbedtls_mpi_init(&x);
    mbedtls_mpi_init(&gx);
    mbedtls_mpi_init(&kgx);
    mbedtls_mpi_init(&base);
    mbedtls_mpi_init(&exp);
    mbedtls_mpi_init(&S);
    mbedtls_mpi_init(&rem);
    mbedtls_mpi_init(&rr);

    uint8_t a_bytes[32], uh[HAUS_HAP_SHA512_BYTES];
    uint8_t *s_pad = (uint8_t *)malloc(HAUS_HAP_SRP_BYTES);
    bool ok = false;
    if (!s_pad) goto done;

    if (mbedtls_mpi_read_binary(&N, HAUS_SRP_N_3072, HAUS_HAP_SRP_BYTES) != 0 ||
        mbedtls_mpi_lset(&g, 5) != 0 || !esp_srp_compute_k(&k) ||
        !haus_hap_random(a_bytes, sizeof(a_bytes)) ||
        mbedtls_mpi_read_binary(&a, a_bytes, sizeof(a_bytes)) != 0 ||
        mbedtls_mpi_read_binary(&B, server_pub, HAUS_HAP_SRP_BYTES) != 0)
        goto done;

    // Security check: reject B mod N == 0.
    if (mbedtls_mpi_mod_mpi(&rem, &B, &N) != 0 || mbedtls_mpi_cmp_int(&rem, 0) == 0) goto done;
    if (mbedtls_mpi_exp_mod(&A, &g, &a, &N, &rr) != 0 ||
        mbedtls_mpi_write_binary(&A, out->client_pub, HAUS_HAP_SRP_BYTES) != 0)
        goto done;

    {
        mbedtls_sha512_context uc;
        mbedtls_sha512_init(&uc);
        bool uok = mbedtls_sha512_starts(&uc, 0) == 0 &&
                   mbedtls_sha512_update(&uc, out->client_pub, HAUS_HAP_SRP_BYTES) == 0 &&
                   mbedtls_sha512_update(&uc, server_pub, HAUS_HAP_SRP_BYTES) == 0 &&
                   mbedtls_sha512_finish(&uc, uh) == 0;
        mbedtls_sha512_free(&uc);
        if (!uok || mbedtls_mpi_read_binary(&u, uh, sizeof(uh)) != 0 ||
            mbedtls_mpi_cmp_int(&u, 0) == 0)
            goto done;
    }

    if (!esp_srp_compute_x(pin, salt, &x) ||
        mbedtls_mpi_exp_mod(&gx, &g, &x, &N, &rr) != 0 ||
        mbedtls_mpi_mul_mpi(&kgx, &k, &gx) != 0 ||
        mbedtls_mpi_mod_mpi(&kgx, &kgx, &N) != 0 ||
        mbedtls_mpi_sub_mpi(&base, &rem, &kgx) != 0)
        goto done;
    if (mbedtls_mpi_cmp_int(&base, 0) < 0 && mbedtls_mpi_add_mpi(&base, &base, &N) != 0) goto done;

    if (mbedtls_mpi_mul_mpi(&exp, &u, &x) != 0 || mbedtls_mpi_add_mpi(&exp, &a, &exp) != 0 ||
        mbedtls_mpi_exp_mod(&S, &base, &exp, &N, &rr) != 0 ||
        mbedtls_mpi_write_binary(&S, s_pad, HAUS_HAP_SRP_BYTES) != 0 ||
        !haus_hap_sha512(s_pad, HAUS_HAP_SRP_BYTES, out->session_key))
        goto done;

    ok = esp_srp_compute_proofs(salt, out->client_pub, server_pub, out->session_key,
                                out->client_proof, out->expected_server_proof);

done:
    haus_zeroize(a_bytes, sizeof(a_bytes));
    if (s_pad) {
        haus_zeroize(s_pad, HAUS_HAP_SRP_BYTES);
        free(s_pad);
    }
    mbedtls_mpi_free(&rr);
    mbedtls_mpi_free(&rem);
    mbedtls_mpi_free(&S);
    mbedtls_mpi_free(&exp);
    mbedtls_mpi_free(&base);
    mbedtls_mpi_free(&kgx);
    mbedtls_mpi_free(&gx);
    mbedtls_mpi_free(&x);
    mbedtls_mpi_free(&u);
    mbedtls_mpi_free(&B);
    mbedtls_mpi_free(&A);
    mbedtls_mpi_free(&a);
    mbedtls_mpi_free(&k);
    mbedtls_mpi_free(&g);
    mbedtls_mpi_free(&N);
    return ok;
}

#endif
