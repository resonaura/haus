/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/crypto/pairing.h"
#include "haus/crypto/sha256.h"

#include <string.h>

#if !defined(ESP_PLATFORM)
#include <openssl/bn.h>
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/rand.h>
#include <openssl/sha.h>

bool haus_hap_random(uint8_t *out, size_t len) {
    return out && len > 0U && RAND_bytes(out, (int)len) == 1;
}

bool haus_hap_sha512(const uint8_t *data, size_t len, uint8_t out[HAUS_HAP_SHA512_BYTES]) {
    if (!out || (!data && len > 0U)) return false;
    return SHA512(data, len, out) != NULL;
}

bool haus_hap_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                          const uint8_t *info, size_t info_len, uint8_t *okm, size_t okm_len) {
    if (!ikm || !okm || okm_len == 0U || okm_len > 128U) return false;
    uint8_t prk[HAUS_HAP_SHA512_BYTES];
    unsigned int prk_len = 0U;
    uint8_t zero_salt[HAUS_HAP_SHA512_BYTES];
    memset(zero_salt, 0, sizeof(zero_salt));
    const uint8_t *s = (salt && salt_len > 0U) ? salt : zero_salt;
    size_t slen = (salt && salt_len > 0U) ? salt_len : sizeof(zero_salt);
    if (!HMAC(EVP_sha512(), s, (int)slen, ikm, ikm_len, prk, &prk_len) ||
        prk_len != HAUS_HAP_SHA512_BYTES)
        return false;

    uint8_t t[HAUS_HAP_SHA512_BYTES];
    size_t t_len = 0U, pos = 0U;
    uint8_t ctr = 1U;
    while (pos < okm_len) {
        uint8_t buf[HAUS_HAP_SHA512_BYTES + 128U + 1U];
        if (info_len > 128U) {
            haus_zeroize(prk, sizeof(prk));
            return false;
        }
        size_t blen = 0U;
        if (t_len > 0U) {
            memcpy(buf, t, t_len);
            blen += t_len;
        }
        if (info && info_len > 0U) {
            memcpy(buf + blen, info, info_len);
            blen += info_len;
        }
        buf[blen++] = ctr++;
        unsigned int out_len = 0U;
        if (!HMAC(EVP_sha512(), prk, HAUS_HAP_SHA512_BYTES, buf, blen, t, &out_len) ||
            out_len != HAUS_HAP_SHA512_BYTES) {
            haus_zeroize(prk, sizeof(prk));
            return false;
        }
        t_len = HAUS_HAP_SHA512_BYTES;
        size_t take = okm_len - pos;
        if (take > t_len) take = t_len;
        memcpy(okm + pos, t, take);
        pos += take;
    }
    haus_zeroize(prk, sizeof(prk));
    haus_zeroize(t, sizeof(t));
    return true;
}

bool haus_hap_aead_encrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                           size_t aad_len, const uint8_t *pt, size_t pt_len, uint8_t *ct,
                           uint8_t tag[16]) {
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (!ctx) return false;
    int len = 0, total = 0;
    bool ok = EVP_EncryptInit_ex(ctx, EVP_chacha20_poly1305(), NULL, NULL, NULL) == 1 &&
              EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, 12, NULL) == 1 &&
              EVP_EncryptInit_ex(ctx, NULL, NULL, key, nonce12) == 1;
    if (ok && aad && aad_len > 0U) {
        ok = EVP_EncryptUpdate(ctx, NULL, &len, aad, (int)aad_len) == 1;
    }
    if (ok && pt_len > 0U) {
        ok = EVP_EncryptUpdate(ctx, ct, &len, pt, (int)pt_len) == 1;
        total += len;
    }
    if (ok) ok = EVP_EncryptFinal_ex(ctx, ct + total, &len) == 1;
    if (ok) ok = EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_GET_TAG, 16, tag) == 1;
    EVP_CIPHER_CTX_free(ctx);
    return ok;
}

bool haus_hap_aead_decrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                           size_t aad_len, const uint8_t *ct, size_t ct_len, const uint8_t tag[16],
                           uint8_t *pt) {
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (!ctx) return false;
    int len = 0, total = 0;
    uint8_t tag_copy[16];
    memcpy(tag_copy, tag, 16U);
    bool ok = EVP_DecryptInit_ex(ctx, EVP_chacha20_poly1305(), NULL, NULL, NULL) == 1 &&
              EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, 12, NULL) == 1 &&
              EVP_DecryptInit_ex(ctx, NULL, NULL, key, nonce12) == 1;
    if (ok && aad && aad_len > 0U) {
        ok = EVP_DecryptUpdate(ctx, NULL, &len, aad, (int)aad_len) == 1;
    }
    if (ok && ct_len > 0U) {
        ok = EVP_DecryptUpdate(ctx, pt, &len, ct, (int)ct_len) == 1;
        total += len;
    }
    if (ok) ok = EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_TAG, 16, tag_copy) == 1;
    if (ok) ok = EVP_DecryptFinal_ex(ctx, pt + total, &len) == 1;
    EVP_CIPHER_CTX_free(ctx);
    if (!ok && pt && ct_len > 0U) haus_zeroize(pt, ct_len);
    return ok;
}

bool haus_hap_x25519_keygen(uint8_t sk[32], uint8_t pk[32]) {
    EVP_PKEY_CTX *pctx = EVP_PKEY_CTX_new_id(EVP_PKEY_X25519, NULL);
    EVP_PKEY *pkey = NULL;
    size_t sk_len = 32U, pk_len = 32U;
    bool ok = pctx && EVP_PKEY_keygen_init(pctx) == 1 && EVP_PKEY_keygen(pctx, &pkey) == 1 &&
              EVP_PKEY_get_raw_private_key(pkey, sk, &sk_len) == 1 &&
              EVP_PKEY_get_raw_public_key(pkey, pk, &pk_len) == 1;
    EVP_PKEY_free(pkey);
    EVP_PKEY_CTX_free(pctx);
    return ok;
}

bool haus_hap_x25519_shared(const uint8_t sk[32], const uint8_t peer_pk[32], uint8_t shared[32]) {
    EVP_PKEY *priv = EVP_PKEY_new_raw_private_key(EVP_PKEY_X25519, NULL, sk, 32U);
    EVP_PKEY *peer = EVP_PKEY_new_raw_public_key(EVP_PKEY_X25519, NULL, peer_pk, 32U);
    EVP_PKEY_CTX *ctx = priv ? EVP_PKEY_CTX_new(priv, NULL) : NULL;
    size_t slen = 32U;
    bool ok = priv && peer && ctx && EVP_PKEY_derive_init(ctx) == 1 &&
              EVP_PKEY_derive_set_peer(ctx, peer) == 1 && EVP_PKEY_derive(ctx, shared, &slen) == 1 &&
              slen == 32U;
    EVP_PKEY_CTX_free(ctx);
    EVP_PKEY_free(peer);
    EVP_PKEY_free(priv);
    return ok;
}

bool haus_hap_ed25519_keygen(uint8_t seed[32], uint8_t pk[32]) {
    EVP_PKEY_CTX *pctx = EVP_PKEY_CTX_new_id(EVP_PKEY_ED25519, NULL);
    EVP_PKEY *pkey = NULL;
    size_t slen = 32U, plen = 32U;
    bool ok = pctx && EVP_PKEY_keygen_init(pctx) == 1 && EVP_PKEY_keygen(pctx, &pkey) == 1 &&
              EVP_PKEY_get_raw_private_key(pkey, seed, &slen) == 1 &&
              EVP_PKEY_get_raw_public_key(pkey, pk, &plen) == 1;
    EVP_PKEY_free(pkey);
    EVP_PKEY_CTX_free(pctx);
    return ok;
}

bool haus_hap_ed25519_sign(const uint8_t seed[32], const uint8_t *msg, size_t msg_len,
                           uint8_t sig[64]) {
    EVP_PKEY *pkey = EVP_PKEY_new_raw_private_key(EVP_PKEY_ED25519, NULL, seed, 32U);
    EVP_MD_CTX *mctx = EVP_MD_CTX_new();
    size_t slen = 64U;
    bool ok = pkey && mctx && EVP_DigestSignInit(mctx, NULL, NULL, NULL, pkey) == 1 &&
              EVP_DigestSign(mctx, sig, &slen, msg, msg_len) == 1 && slen == 64U;
    EVP_MD_CTX_free(mctx);
    EVP_PKEY_free(pkey);
    return ok;
}

bool haus_hap_ed25519_verify(const uint8_t pk[32], const uint8_t *msg, size_t msg_len,
                             const uint8_t sig[64]) {
    EVP_PKEY *pkey = EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, NULL, pk, 32U);
    EVP_MD_CTX *mctx = EVP_MD_CTX_new();
    bool ok = pkey && mctx && EVP_DigestVerifyInit(mctx, NULL, NULL, NULL, pkey) == 1 &&
              EVP_DigestVerify(mctx, sig, 64U, msg, msg_len) == 1;
    EVP_MD_CTX_free(mctx);
    EVP_PKEY_free(pkey);
    return ok;
}

static bool srp_compute_k(const BIGNUM *N, BIGNUM *k_out) {
    uint8_t buf[HAUS_HAP_SRP_BYTES * 2U];
    memset(buf, 0, sizeof(buf));
    if (BN_bn2binpad(N, buf, HAUS_HAP_SRP_BYTES) != (int)HAUS_HAP_SRP_BYTES) return false;
    buf[sizeof(buf) - 1U] = 5U; // g = 5 padded to N length
    uint8_t h[HAUS_HAP_SHA512_BYTES];
    if (!haus_hap_sha512(buf, sizeof(buf), h)) return false;
    return BN_bin2bn(h, HAUS_HAP_SHA512_BYTES, k_out) != NULL;
}

static bool srp_compute_x(const char *pin, const uint8_t salt[16], BIGNUM *x_out) {
    char up[64];
    int n = snprintf(up, sizeof(up), "Pair-Setup:%s", pin);
    if (n <= 0 || (size_t)n >= sizeof(up)) return false;
    uint8_t inner[HAUS_HAP_SHA512_BYTES];
    if (!haus_hap_sha512((const uint8_t *)up, (size_t)n, inner)) return false;
    uint8_t cat[16U + HAUS_HAP_SHA512_BYTES];
    memcpy(cat, salt, 16U);
    memcpy(cat + 16U, inner, HAUS_HAP_SHA512_BYTES);
    uint8_t h[HAUS_HAP_SHA512_BYTES];
    bool ok = haus_hap_sha512(cat, sizeof(cat), h) &&
              BN_bin2bn(h, HAUS_HAP_SHA512_BYTES, x_out) != NULL;
    haus_zeroize(up, sizeof(up));
    haus_zeroize(inner, sizeof(inner));
    haus_zeroize(cat, sizeof(cat));
    return ok;
}

static bool srp_compute_proofs(const BIGNUM *N, const uint8_t salt[16],
                               const uint8_t A_pad[HAUS_HAP_SRP_BYTES],
                               const uint8_t B_pad[HAUS_HAP_SRP_BYTES],
                               const uint8_t K[HAUS_HAP_SHA512_BYTES],
                               uint8_t M1[HAUS_HAP_SHA512_BYTES],
                               uint8_t M2[HAUS_HAP_SHA512_BYTES]) {
    uint8_t n_bytes[HAUS_HAP_SRP_BYTES], hn[HAUS_HAP_SHA512_BYTES], hg[HAUS_HAP_SHA512_BYTES];
    uint8_t g_byte = 5U, hi[HAUS_HAP_SHA512_BYTES], hng[HAUS_HAP_SHA512_BYTES];
    if (BN_bn2binpad(N, n_bytes, HAUS_HAP_SRP_BYTES) != (int)HAUS_HAP_SRP_BYTES) return false;
    if (!haus_hap_sha512(n_bytes, HAUS_HAP_SRP_BYTES, hn) ||
        !haus_hap_sha512(&g_byte, 1U, hg) ||
        !haus_hap_sha512((const uint8_t *)"Pair-Setup", 10U, hi))
        return false;
    for (size_t i = 0; i < HAUS_HAP_SHA512_BYTES; ++i) hng[i] = (uint8_t)(hn[i] ^ hg[i]);

    EVP_MD_CTX *c1 = EVP_MD_CTX_new();
    EVP_MD_CTX *c2 = EVP_MD_CTX_new();
    bool ok = c1 && c2 && EVP_DigestInit_ex(c1, EVP_sha512(), NULL) == 1 &&
              EVP_DigestUpdate(c1, hng, sizeof(hng)) == 1 &&
              EVP_DigestUpdate(c1, hi, sizeof(hi)) == 1 && EVP_DigestUpdate(c1, salt, 16U) == 1 &&
              EVP_DigestUpdate(c1, A_pad, HAUS_HAP_SRP_BYTES) == 1 &&
              EVP_DigestUpdate(c1, B_pad, HAUS_HAP_SRP_BYTES) == 1 &&
              EVP_DigestUpdate(c1, K, HAUS_HAP_SHA512_BYTES) == 1 &&
              EVP_DigestFinal_ex(c1, M1, NULL) == 1 &&
              EVP_DigestInit_ex(c2, EVP_sha512(), NULL) == 1 &&
              EVP_DigestUpdate(c2, A_pad, HAUS_HAP_SRP_BYTES) == 1 &&
              EVP_DigestUpdate(c2, M1, HAUS_HAP_SHA512_BYTES) == 1 &&
              EVP_DigestUpdate(c2, K, HAUS_HAP_SHA512_BYTES) == 1 &&
              EVP_DigestFinal_ex(c2, M2, NULL) == 1;
    EVP_MD_CTX_free(c1);
    EVP_MD_CTX_free(c2);
    return ok;
}

bool haus_hap_srp_client_step(const char *pin, const uint8_t salt[16],
                              const uint8_t server_pub[HAUS_HAP_SRP_BYTES],
                              haus_hap_srp_client_t *out) {
    if (!pin || !salt || !server_pub || !out) return false;
    BN_CTX *ctx = BN_CTX_new();
    BIGNUM *N = BN_get_rfc3526_prime_3072(NULL);
    BIGNUM *g = BN_new(), *k = BN_new(), *a = BN_new(), *A = BN_new(), *B = BN_new();
    BIGNUM *u = BN_new(), *x = BN_new(), *gx = BN_new(), *kgx = BN_new();
    BIGNUM *base = BN_new(), *exp = BN_new(), *S = BN_new(), *rem = BN_new();
    uint8_t a_bytes[32], ab_cat[HAUS_HAP_SRP_BYTES * 2U], uh[HAUS_HAP_SHA512_BYTES];
    uint8_t s_pad[HAUS_HAP_SRP_BYTES];
    bool ok = false;

    if (!ctx || !N || !g || !k || !a || !A || !B || !u || !x || !gx || !kgx || !base || !exp ||
        !S || !rem)
        goto done;
    BN_set_word(g, 5U);
    if (!srp_compute_k(N, k) || !haus_hap_random(a_bytes, sizeof(a_bytes))) goto done;
    BN_bin2bn(a_bytes, sizeof(a_bytes), a);
    BN_bin2bn(server_pub, HAUS_HAP_SRP_BYTES, B);
    // Security check: reject B mod N == 0.
    if (!BN_mod(rem, B, N, ctx) || BN_is_zero(rem)) goto done;
    if (!BN_mod_exp(A, g, a, N, ctx)) goto done;
    if (BN_bn2binpad(A, out->client_pub, HAUS_HAP_SRP_BYTES) != (int)HAUS_HAP_SRP_BYTES) goto done;

    memcpy(ab_cat, out->client_pub, HAUS_HAP_SRP_BYTES);
    memcpy(ab_cat + HAUS_HAP_SRP_BYTES, server_pub, HAUS_HAP_SRP_BYTES);
    if (!haus_hap_sha512(ab_cat, sizeof(ab_cat), uh)) goto done;
    BN_bin2bn(uh, HAUS_HAP_SHA512_BYTES, u);
    if (BN_is_zero(u) || !srp_compute_x(pin, salt, x)) goto done;

    if (!BN_mod_exp(gx, g, x, N, ctx) || !BN_mod_mul(kgx, k, gx, N, ctx) ||
        !BN_mod_sub(base, B, kgx, N, ctx) || !BN_mul(exp, u, x, ctx) || !BN_add(exp, a, exp) ||
        !BN_mod_exp(S, base, exp, N, ctx))
        goto done;
    if (BN_bn2binpad(S, s_pad, HAUS_HAP_SRP_BYTES) != (int)HAUS_HAP_SRP_BYTES) goto done;
    if (!haus_hap_sha512(s_pad, HAUS_HAP_SRP_BYTES, out->session_key)) goto done;
    ok = srp_compute_proofs(N, salt, out->client_pub, server_pub, out->session_key,
                            out->client_proof, out->expected_server_proof);

done:
    haus_zeroize(a_bytes, sizeof(a_bytes));
    haus_zeroize(s_pad, sizeof(s_pad));
    BN_clear_free(rem);
    BN_clear_free(S);
    BN_clear_free(exp);
    BN_clear_free(base);
    BN_clear_free(kgx);
    BN_clear_free(gx);
    BN_clear_free(x);
    BN_clear_free(u);
    BN_clear_free(B);
    BN_clear_free(A);
    BN_clear_free(a);
    BN_clear_free(k);
    BN_clear_free(g);
    BN_free(N);
    BN_CTX_free(ctx);
    return ok;
}

bool haus_hap_srp_server_start(const char *pin, haus_hap_srp_server_t *srv) {
    if (!pin || !srv) return false;
    memset(srv, 0, sizeof(*srv));
    BN_CTX *ctx = BN_CTX_new();
    BIGNUM *N = BN_get_rfc3526_prime_3072(NULL);
    BIGNUM *g = BN_new(), *k = BN_new(), *x = BN_new(), *v = BN_new();
    BIGNUM *b = BN_new(), *gb = BN_new(), *kv = BN_new(), *B = BN_new();
    bool ok = false;

    if (!ctx || !N || !g || !k || !x || !v || !b || !gb || !kv || !B) goto done;
    BN_set_word(g, 5U);
    if (!haus_hap_random(srv->salt, 16U) || !haus_hap_random(srv->server_priv, 32U) ||
        !srp_compute_k(N, k) || !srp_compute_x(pin, srv->salt, x))
        goto done;
    BN_bin2bn(srv->server_priv, 32U, b);
    if (!BN_mod_exp(v, g, x, N, ctx) || !BN_mod_exp(gb, g, b, N, ctx) ||
        !BN_mod_mul(kv, k, v, N, ctx) || !BN_mod_add(B, kv, gb, N, ctx))
        goto done;
    ok = BN_bn2binpad(v, srv->verifier, HAUS_HAP_SRP_BYTES) == (int)HAUS_HAP_SRP_BYTES &&
         BN_bn2binpad(B, srv->server_pub, HAUS_HAP_SRP_BYTES) == (int)HAUS_HAP_SRP_BYTES;

done:
    BN_clear_free(B);
    BN_clear_free(kv);
    BN_clear_free(gb);
    BN_clear_free(b);
    BN_clear_free(v);
    BN_clear_free(x);
    BN_clear_free(k);
    BN_clear_free(g);
    BN_free(N);
    BN_CTX_free(ctx);
    return ok;
}

bool haus_hap_srp_server_verify(haus_hap_srp_server_t *srv,
                                const uint8_t client_pub[HAUS_HAP_SRP_BYTES],
                                const uint8_t client_proof[HAUS_HAP_SHA512_BYTES]) {
    if (!srv || !client_pub || !client_proof) return false;
    BN_CTX *ctx = BN_CTX_new();
    BIGNUM *N = BN_get_rfc3526_prime_3072(NULL);
    BIGNUM *A = BN_new(), *v = BN_new(), *b = BN_new(), *u = BN_new();
    BIGNUM *vu = BN_new(), *Avu = BN_new(), *S = BN_new(), *rem = BN_new();
    uint8_t ab_cat[HAUS_HAP_SRP_BYTES * 2U], uh[HAUS_HAP_SHA512_BYTES];
    uint8_t s_pad[HAUS_HAP_SRP_BYTES], expected_m1[HAUS_HAP_SHA512_BYTES];
    bool ok = false;

    if (!ctx || !N || !A || !v || !b || !u || !vu || !Avu || !S || !rem) goto done;
    BN_bin2bn(client_pub, HAUS_HAP_SRP_BYTES, A);
    BN_bin2bn(srv->verifier, HAUS_HAP_SRP_BYTES, v);
    BN_bin2bn(srv->server_priv, 32U, b);
    if (!BN_mod(rem, A, N, ctx) || BN_is_zero(rem)) goto done;

    memcpy(ab_cat, client_pub, HAUS_HAP_SRP_BYTES);
    memcpy(ab_cat + HAUS_HAP_SRP_BYTES, srv->server_pub, HAUS_HAP_SRP_BYTES);
    if (!haus_hap_sha512(ab_cat, sizeof(ab_cat), uh)) goto done;
    BN_bin2bn(uh, HAUS_HAP_SHA512_BYTES, u);
    if (BN_is_zero(u)) goto done;
    if (!BN_mod_exp(vu, v, u, N, ctx) || !BN_mod_mul(Avu, A, vu, N, ctx) ||
        !BN_mod_exp(S, Avu, b, N, ctx))
        goto done;
    if (BN_bn2binpad(S, s_pad, HAUS_HAP_SRP_BYTES) != (int)HAUS_HAP_SRP_BYTES) goto done;
    if (!haus_hap_sha512(s_pad, HAUS_HAP_SRP_BYTES, srv->session_key)) goto done;
    if (!srp_compute_proofs(N, srv->salt, client_pub, srv->server_pub, srv->session_key,
                            expected_m1, srv->server_proof))
        goto done;
    ok = haus_ct_eq(expected_m1, client_proof, HAUS_HAP_SHA512_BYTES) != 0;

done:
    haus_zeroize(s_pad, sizeof(s_pad));
    haus_zeroize(expected_m1, sizeof(expected_m1));
    BN_clear_free(rem);
    BN_clear_free(S);
    BN_clear_free(Avu);
    BN_clear_free(vu);
    BN_clear_free(u);
    BN_clear_free(b);
    BN_clear_free(v);
    BN_clear_free(A);
    BN_free(N);
    BN_CTX_free(ctx);
    return ok;
}
#endif
