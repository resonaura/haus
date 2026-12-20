/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
/*
 * Shared FIPS-202 adapter for mlkem-native: reuses mldsa-native's already-linked
 * Keccak-f[1600] permutation and SHAKE256 routines (~4.5 KiB flash saved).
 */
#ifndef HAUS_MLKEM_FIPS202_H
#define HAUS_MLKEM_FIPS202_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define SHAKE128_RATE 168
#define SHAKE256_RATE 136
#define SHA3_256_RATE 136
#define SHA3_384_RATE 104
#define SHA3_512_RATE 72
#define SHA3_256_HASHBYTES 32
#define SHA3_512_HASHBYTES 64

typedef struct {
    uint64_t ctx[25];
} MLK_ALIGN mlk_shake128ctx;

/* Symbols compiled into pq_mldsa.c from PQCA mldsa-native's fips202 + keccakf1600. */
extern void haus_mld_shake256(uint8_t *output, size_t outlen, const uint8_t *input, size_t inlen);
extern void haus_mld_keccakf1600_permute(uint64_t *state);
extern void haus_mld_keccakf1600_xor_bytes(uint64_t *state, const unsigned char *data, unsigned offset,
                                           unsigned length);
extern void haus_mld_keccakf1600_extract_bytes(uint64_t *state, unsigned char *data, unsigned offset,
                                               unsigned length);

static MLK_INLINE void mlk_shake128_init(mlk_shake128ctx *s) { memset(s->ctx, 0, sizeof(s->ctx)); }
static MLK_INLINE void mlk_shake128_release(mlk_shake128ctx *s) { mlk_zeroize(s->ctx, sizeof(s->ctx)); }

static MLK_INLINE void haus_mlk_absorb_final(uint64_t s[25], const uint8_t *in, size_t inlen, unsigned rate,
                                             uint8_t domain) {
    while (inlen >= rate) {
        haus_mld_keccakf1600_xor_bytes(s, in, 0U, rate);
        haus_mld_keccakf1600_permute(s);
        in += rate;
        inlen -= rate;
    }
    if (inlen > 0U) haus_mld_keccakf1600_xor_bytes(s, in, 0U, (unsigned)inlen);
    haus_mld_keccakf1600_xor_bytes(s, &domain, (unsigned)inlen, 1U);
    uint8_t end = 0x80U;
    haus_mld_keccakf1600_xor_bytes(s, &end, rate - 1U, 1U);
}

static MLK_INLINE void mlk_shake128_absorb_once(mlk_shake128ctx *s, const uint8_t *in, size_t inlen) {
    haus_mlk_absorb_final(s->ctx, in, inlen, SHAKE128_RATE, 0x1fU);
}

static MLK_INLINE void mlk_shake128_squeezeblocks(uint8_t *out, size_t nblocks, mlk_shake128ctx *s) {
    while (nblocks > 0U) {
        haus_mld_keccakf1600_permute(s->ctx);
        haus_mld_keccakf1600_extract_bytes(s->ctx, out, 0U, SHAKE128_RATE);
        out += SHAKE128_RATE;
        --nblocks;
    }
}

static MLK_INLINE void mlk_shake256(uint8_t *out, size_t outlen, const uint8_t *in, size_t inlen) {
    haus_mld_shake256(out, outlen, in, inlen);
}

static MLK_INLINE void haus_mlk_sha3_common(uint8_t *out, unsigned outlen, const uint8_t *in, size_t inlen,
                                            unsigned rate) {
    uint64_t s[25];
    memset(s, 0, sizeof(s));
    haus_mlk_absorb_final(s, in, inlen, rate, 0x06U);
    haus_mld_keccakf1600_permute(s);
    haus_mld_keccakf1600_extract_bytes(s, out, 0U, outlen);
    mlk_zeroize(s, sizeof(s));
}

static MLK_INLINE void mlk_sha3_256(uint8_t *out, const uint8_t *in, size_t inlen) {
    haus_mlk_sha3_common(out, SHA3_256_HASHBYTES, in, inlen, SHA3_256_RATE);
}

static MLK_INLINE void mlk_sha3_512(uint8_t *out, const uint8_t *in, size_t inlen) {
    haus_mlk_sha3_common(out, SHA3_512_HASHBYTES, in, inlen, SHA3_512_RATE);
}

#endif /* HAUS_MLKEM_FIPS202_H */
