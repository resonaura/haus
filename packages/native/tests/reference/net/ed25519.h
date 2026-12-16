/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Constant-time RFC 7748 (X25519) & RFC 8032 (Ed25519) over GF(2^255 - 19).
 * Uses haus_hap_sha512() from hap_crypto.h; zero static DRAM, UBSan-clean C11.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "haus/crypto/sha256.h"
#include "haus/crypto/pairing.h"

typedef int64_t haus_fe_t[16];

static inline int64_t haus_sar16(int64_t v) {
    return (v >= 0) ? (v >> 16) : -(((-v - 1) >> 16) + 1);
}

static inline void haus_fe_copy(haus_fe_t o, const haus_fe_t a) {
    memcpy(o, a, sizeof(haus_fe_t));
}

static inline void haus_fe_zero(haus_fe_t o) {
    memset(o, 0, sizeof(haus_fe_t));
}

static inline void haus_fe_one(haus_fe_t o) {
    haus_fe_zero(o);
    o[0] = 1;
}

static void haus_fe_carry(haus_fe_t o) {
    for (int i = 0; i < 16; ++i) {
        o[i] += 65536LL;
        int64_t c = haus_sar16(o[i]);
        if (i < 15) {
            o[i + 1] += c - 1;
        } else {
            o[0] += 38LL * (c - 1);
        }
        o[i] -= c * 65536LL;
    }
}

static void haus_fe_cswap(haus_fe_t p, haus_fe_t q, uint8_t b) {
    int64_t mask = -(int64_t)(b & 1U);
    for (int i = 0; i < 16; ++i) {
        int64_t t = mask & (p[i] ^ q[i]);
        p[i] ^= t;
        q[i] ^= t;
    }
}

static void haus_fe_add(haus_fe_t o, const haus_fe_t a, const haus_fe_t b) {
    for (int i = 0; i < 16; ++i) o[i] = a[i] + b[i];
}

static void haus_fe_sub(haus_fe_t o, const haus_fe_t a, const haus_fe_t b) {
    for (int i = 0; i < 16; ++i) o[i] = a[i] - b[i];
}

static void haus_fe_mul(haus_fe_t o, const haus_fe_t a, const haus_fe_t b) {
    int64_t t[31];
    memset(t, 0, sizeof(t));
    for (int i = 0; i < 16; ++i) {
        for (int j = 0; j < 16; ++j) t[i + j] += a[i] * b[j];
    }
    for (int i = 0; i < 15; ++i) t[i] += 38LL * t[i + 16];
    for (int i = 0; i < 16; ++i) o[i] = t[i];
    haus_fe_carry(o);
    haus_fe_carry(o);
}

static void haus_fe_sq(haus_fe_t o, const haus_fe_t a) {
    haus_fe_mul(o, a, a);
}

static void haus_fe_inv(haus_fe_t o, const haus_fe_t i) {
    haus_fe_t c;
    haus_fe_copy(c, i);
    for (int a = 253; a >= 0; --a) {
        haus_fe_sq(c, c);
        if (a != 2 && a != 4) haus_fe_mul(c, c, i);
    }
    haus_fe_copy(o, c);
}

static void haus_fe_pow2523(haus_fe_t o, const haus_fe_t i) {
    haus_fe_t c;
    haus_fe_copy(c, i);
    for (int a = 250; a >= 0; --a) {
        haus_fe_sq(c, c);
        if (a != 1) haus_fe_mul(c, c, i);
    }
    haus_fe_copy(o, c);
}

static void haus_fe_unpack(haus_fe_t o, const uint8_t n[32]) {
    for (int i = 0; i < 16; ++i) {
        o[i] = (int64_t)n[2 * i] + ((int64_t)n[2 * i + 1] << 8);
    }
    o[15] &= 0x7fff;
}

static void haus_fe_pack(uint8_t o[32], const haus_fe_t n) {
    haus_fe_t t, m;
    haus_fe_copy(t, n);
    haus_fe_carry(t);
    haus_fe_carry(t);
    haus_fe_carry(t);
    for (int j = 0; j < 2; ++j) {
        m[0] = t[0] - 0xffed;
        for (int i = 1; i < 15; ++i) {
            m[i] = t[i] - 0xffff - ((m[i - 1] < 0) ? 1 : 0);
            m[i - 1] &= 0xffff;
        }
        m[15] = t[15] - 0x7fff - ((m[14] < 0) ? 1 : 0);
        uint8_t borrow = (m[15] < 0) ? 1U : 0U;
        m[14] &= 0xffff;
        haus_fe_cswap(t, m, (uint8_t)(1U - borrow));
    }
    for (int i = 0; i < 16; ++i) {
        o[2 * i] = (uint8_t)(t[i] & 0xff);
        o[2 * i + 1] = (uint8_t)((t[i] >> 8) & 0xff);
    }
}

static uint8_t haus_fe_neq(const haus_fe_t a, const haus_fe_t b) {
    uint8_t c[32], d[32];
    haus_fe_pack(c, a);
    haus_fe_pack(d, b);
    return haus_ct_eq(c, d, 32U) ? 0U : 1U;
}

static uint8_t haus_fe_parity(const haus_fe_t a) {
    uint8_t d[32];
    haus_fe_pack(d, a);
    return (uint8_t)(d[0] & 1U);
}

// RFC 7748 X25519 scalar multiplication: out = scalar * point.
static bool haus_x25519_scalarmult(uint8_t out[32], const uint8_t scalar[32],
                                   const uint8_t point[32]) {
    static const haus_fe_t a24 = {0xdb41, 1, 0};
    uint8_t z[32];
    memcpy(z, scalar, 32U);
    z[0] &= 248U;
    z[31] = (uint8_t)((z[31] & 127U) | 64U);

    haus_fe_t x, a, b, c, d, e, f;
    haus_fe_unpack(x, point);
    haus_fe_one(a);
    haus_fe_zero(b);
    haus_fe_copy(c, x);
    haus_fe_one(d);

    for (int i = 254; i >= 0; --i) {
        uint8_t r = (uint8_t)((z[i >> 3] >> (i & 7)) & 1U);
        haus_fe_cswap(a, c, r);
        haus_fe_cswap(b, d, r);
        haus_fe_add(e, a, b);
        haus_fe_sub(a, a, b);
        haus_fe_add(b, c, d);
        haus_fe_sub(c, c, d);
        haus_fe_mul(d, e, c);
        haus_fe_mul(b, b, a);
        haus_fe_sq(e, e);
        haus_fe_sq(a, a);
        haus_fe_add(c, d, b);
        haus_fe_sub(d, d, b);
        haus_fe_sq(b, d);
        haus_fe_mul(d, b, x);
        haus_fe_sq(c, c);
        haus_fe_sub(f, e, a);
        haus_fe_mul(b, f, a24);
        haus_fe_add(b, b, e);
        haus_fe_mul(b, b, f);
        haus_fe_mul(a, e, a);
        haus_fe_cswap(a, c, r);
        haus_fe_cswap(b, d, r);
    }
    haus_fe_inv(b, b);
    haus_fe_mul(a, a, b);
    haus_fe_pack(out, a);
    haus_zeroize(z, sizeof(z));
    // RFC 7748 §6.1: reject low-order points yielding all-zero shared secret.
    uint8_t acc = 0U;
    for (int i = 0; i < 32; ++i) acc |= out[i];
    return acc != 0U;
}

static bool haus_x25519_base(uint8_t pk[32], const uint8_t sk[32]) {
    static const uint8_t base9[32] = {9U};
    return haus_x25519_scalarmult(pk, sk, base9);
}

// Extended twisted Edwards coordinates (X:Y:Z:T), x=X/Z, y=Y/Z, xy=T/Z.
typedef struct {
    haus_fe_t f[4];
} haus_ge_t;

static const haus_fe_t HAUS_ED_D = {0x78a3, 0x1359, 0x4dca, 0x75eb, 0xd8ab, 0x4141, 0x0a4d, 0x0070,
                                    0xe898, 0x7779, 0x4079, 0x8cc7, 0xfe73, 0x2b6f, 0x6cee, 0x5203};
static const haus_fe_t HAUS_ED_D2 = {0xf159, 0x26b2, 0x9b94, 0xebd6, 0xb156, 0x8283,
                                     0x149a, 0x00e0, 0xd130, 0xeef3, 0x80f2, 0x198e,
                                     0xfce7, 0x56df, 0xd9dc, 0x2406};
static const haus_fe_t HAUS_ED_BX = {0xd51a, 0x8f25, 0x2d60, 0xc956, 0xa7b2, 0x9525,
                                     0xc760, 0x692c, 0xdc5c, 0xfdd6, 0xe231, 0xc0a4,
                                     0x53fe, 0xcd6e, 0x36d3, 0x2169};
static const haus_fe_t HAUS_ED_BY = {0x6658, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666,
                                     0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666,
                                     0x6666, 0x6666, 0x6666, 0x6666};
static const haus_fe_t HAUS_ED_I = {0xa0b0, 0x4a0e, 0x1b27, 0xc4ee, 0xe478, 0xad2f, 0x1806, 0x2f43,
                                    0xd7a7, 0x3dfb, 0x0099, 0x2b4d, 0xdf0b, 0x4fc1, 0x2480, 0x2b83};
static const uint8_t HAUS_ED_L[32] = {0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58,
                                      0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
                                      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                                      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10};

static void haus_ge_cswap(haus_ge_t *p, haus_ge_t *q, uint8_t b) {
    for (int i = 0; i < 4; ++i) haus_fe_cswap(p->f[i], q->f[i], b);
}

static void haus_ge_add(haus_ge_t *p, const haus_ge_t *q) {
    haus_fe_t a, b, c, d, t, e, f, g, h;
    haus_fe_sub(a, p->f[1], p->f[0]);
    haus_fe_sub(t, q->f[1], q->f[0]);
    haus_fe_mul(a, a, t);
    haus_fe_add(b, p->f[0], p->f[1]);
    haus_fe_add(t, q->f[0], q->f[1]);
    haus_fe_mul(b, b, t);
    haus_fe_mul(c, p->f[3], q->f[3]);
    haus_fe_mul(c, c, HAUS_ED_D2);
    haus_fe_mul(d, p->f[2], q->f[2]);
    haus_fe_add(d, d, d);
    haus_fe_sub(e, b, a);
    haus_fe_sub(f, d, c);
    haus_fe_add(g, d, c);
    haus_fe_add(h, b, a);
    haus_fe_mul(p->f[0], e, f);
    haus_fe_mul(p->f[1], h, g);
    haus_fe_mul(p->f[2], g, f);
    haus_fe_mul(p->f[3], e, h);
}

static void haus_ge_scalarmult(haus_ge_t *p, const haus_ge_t *q, const uint8_t s[32]) {
    haus_ge_t qcur = *q;
    haus_fe_zero(p->f[0]);
    haus_fe_one(p->f[1]);
    haus_fe_one(p->f[2]);
    haus_fe_zero(p->f[3]);
    for (int i = 255; i >= 0; --i) {
        uint8_t b = (uint8_t)((s[i >> 3] >> (i & 7)) & 1U);
        haus_ge_cswap(p, &qcur, b);
        haus_ge_add(&qcur, p);
        haus_ge_add(p, p);
        haus_ge_cswap(p, &qcur, b);
    }
}

static void haus_ge_scalarbase(haus_ge_t *p, const uint8_t s[32]) {
    haus_ge_t base;
    haus_fe_copy(base.f[0], HAUS_ED_BX);
    haus_fe_copy(base.f[1], HAUS_ED_BY);
    haus_fe_one(base.f[2]);
    haus_fe_mul(base.f[3], HAUS_ED_BX, HAUS_ED_BY);
    haus_ge_scalarmult(p, &base, s);
}

static void haus_ge_pack(uint8_t r[32], const haus_ge_t *p) {
    haus_fe_t zi, tx, ty;
    haus_fe_inv(zi, p->f[2]);
    haus_fe_mul(tx, p->f[0], zi);
    haus_fe_mul(ty, p->f[1], zi);
    haus_fe_pack(r, ty);
    r[31] ^= (uint8_t)(haus_fe_parity(tx) << 7);
}

static bool haus_ge_unpack_neg(haus_ge_t *r, const uint8_t p[32]) {
    haus_fe_t t, chk, num, den, den2, den4, den6;
    haus_fe_one(r->f[2]);
    haus_fe_unpack(r->f[1], p);
    haus_fe_sq(num, r->f[1]);
    haus_fe_mul(den, num, HAUS_ED_D);
    haus_fe_sub(num, num, r->f[2]);
    haus_fe_add(den, r->f[2], den);
    haus_fe_sq(den2, den);
    haus_fe_sq(den4, den2);
    haus_fe_mul(den6, den4, den2);
    haus_fe_mul(t, den6, num);
    haus_fe_mul(t, t, den);
    haus_fe_pow2523(t, t);
    haus_fe_mul(t, t, num);
    haus_fe_mul(t, t, den);
    haus_fe_mul(t, t, den);
    haus_fe_mul(r->f[0], t, den);

    haus_fe_sq(chk, r->f[0]);
    haus_fe_mul(chk, chk, den);
    if (haus_fe_neq(chk, num)) haus_fe_mul(r->f[0], r->f[0], HAUS_ED_I);
    haus_fe_sq(chk, r->f[0]);
    haus_fe_mul(chk, chk, den);
    if (haus_fe_neq(chk, num)) return false;

    if (haus_fe_parity(r->f[0]) == (uint8_t)(p[31] >> 7)) {
        haus_fe_t zero;
        haus_fe_zero(zero);
        haus_fe_sub(r->f[0], zero, r->f[0]);
    }
    haus_fe_mul(r->f[3], r->f[0], r->f[1]);
    return true;
}

static void haus_sc_reduce_mod_l(uint8_t out[32], int64_t x[64]) {
    for (int i = 63; i >= 32; --i) {
        int64_t carry = 0;
        for (int j = i - 32; j < i - 12; ++j) {
            x[j] += carry - 16LL * x[i] * (int64_t)HAUS_ED_L[j - (i - 32)];
            carry = (x[j] + 128LL) / 256LL;
            if ((x[j] + 128LL) < 0 && ((x[j] + 128LL) % 256LL) != 0) carry -= 1;
            x[j] -= carry * 256LL;
        }
        x[i - 12] += carry;
        x[i] = 0;
    }
    int64_t carry = 0;
    for (int j = 0; j < 32; ++j) {
        x[j] += carry - (x[31] >> 4) * (int64_t)HAUS_ED_L[j];
        carry = (x[j] >= 0) ? (x[j] >> 8) : -(((-x[j] - 1) >> 8) + 1);
        x[j] &= 255LL;
    }
    for (int j = 0; j < 32; ++j) x[j] -= carry * (int64_t)HAUS_ED_L[j];
    for (int i = 0; i < 32; ++i) {
        x[i + 1] += (x[i] >= 0) ? (x[i] >> 8) : -(((-x[i] - 1) >> 8) + 1);
        out[i] = (uint8_t)(x[i] & 255LL);
    }
}

static void haus_sc_reduce64(uint8_t out[32], const uint8_t in[64]) {
    int64_t x[64];
    for (int i = 0; i < 64; ++i) x[i] = (int64_t)in[i];
    haus_sc_reduce_mod_l(out, x);
}

static bool haus_sc_is_canonical(const uint8_t s[32]) {
    for (int i = 31; i >= 0; --i) {
        if (s[i] < HAUS_ED_L[i]) return true;
        if (s[i] > HAUS_ED_L[i]) return false;
    }
    return false; // equal to L -> non-canonical
}

static bool haus_ed25519_sha512_cat(const uint8_t *a, size_t alen, const uint8_t *b, size_t blen,
                                    const uint8_t *c, size_t clen, uint8_t out[64]) {
    size_t total = alen + blen + clen;
    uint8_t stack_buf[640];
    uint8_t *buf = (total <= sizeof(stack_buf)) ? stack_buf : (uint8_t *)malloc(total);
    if (!buf) return false;
    if (alen > 0U) memcpy(buf, a, alen);
    if (blen > 0U) memcpy(buf + alen, b, blen);
    if (clen > 0U) memcpy(buf + alen + blen, c, clen);
    bool ok = haus_hap_sha512(buf, total, out);
    haus_zeroize(buf, total);
    if (buf != stack_buf) free(buf);
    return ok;
}

static bool haus_ed25519_pk_from_seed(const uint8_t seed[32], uint8_t pk[32]) {
    uint8_t az[64];
    if (!haus_hap_sha512(seed, 32U, az)) return false;
    az[0] &= 248U;
    az[31] = (uint8_t)((az[31] & 63U) | 64U);
    haus_ge_t p;
    haus_ge_scalarbase(&p, az);
    haus_ge_pack(pk, &p);
    haus_zeroize(az, sizeof(az));
    return true;
}

static bool haus_ed25519_sign_pure(const uint8_t seed[32], const uint8_t *msg, size_t msg_len,
                                   uint8_t sig[64]) {
    uint8_t az[64], pk[32], r_hash[64], r_sc[32], h_hash[64], h_sc[32];
    if (!haus_hap_sha512(seed, 32U, az)) return false;
    az[0] &= 248U;
    az[31] = (uint8_t)((az[31] & 63U) | 64U);
    haus_ge_t p;
    haus_ge_scalarbase(&p, az);
    haus_ge_pack(pk, &p);

    if (!haus_ed25519_sha512_cat(az + 32, 32U, msg, msg_len, NULL, 0U, r_hash)) {
        haus_zeroize(az, sizeof(az));
        return false;
    }
    haus_sc_reduce64(r_sc, r_hash);
    haus_ge_scalarbase(&p, r_sc);
    haus_ge_pack(sig, &p);

    bool ok = haus_ed25519_sha512_cat(sig, 32U, pk, 32U, msg, msg_len, h_hash);
    if (ok) {
        haus_sc_reduce64(h_sc, h_hash);
        int64_t x[64];
        memset(x, 0, sizeof(x));
        for (int i = 0; i < 32; ++i) x[i] = (int64_t)r_sc[i];
        for (int i = 0; i < 32; ++i) {
            for (int j = 0; j < 32; ++j) x[i + j] += (int64_t)h_sc[i] * (int64_t)az[j];
        }
        haus_sc_reduce_mod_l(sig + 32, x);
    }
    haus_zeroize(az, sizeof(az));
    haus_zeroize(r_hash, sizeof(r_hash));
    haus_zeroize(r_sc, sizeof(r_sc));
    return ok;
}

static bool haus_ed25519_verify_pure(const uint8_t pk[32], const uint8_t *msg, size_t msg_len,
                                     const uint8_t sig[64]) {
    if (!haus_sc_is_canonical(sig + 32)) return false;
    haus_ge_t a_neg, sb, ha;
    if (!haus_ge_unpack_neg(&a_neg, pk)) return false;
    uint8_t h_hash[64], h_sc[32], r_check[32];
    if (!haus_ed25519_sha512_cat(sig, 32U, pk, 32U, msg, msg_len, h_hash)) return false;
    haus_sc_reduce64(h_sc, h_hash);
    haus_ge_scalarmult(&ha, &a_neg, h_sc);
    haus_ge_scalarbase(&sb, sig + 32);
    haus_ge_add(&sb, &ha);
    haus_ge_pack(r_check, &sb);
    return haus_ct_eq(r_check, sig, 32U) != 0;
}
