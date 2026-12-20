/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Post-quantum cryptographic primitives for HAUS hybrid pairing (`haus-pq-v1`, Phase 78 A16):
 *   - FIPS 203 ML-KEM-768 (via PQCA mlkem-native v2.1.0, constant-time C90)
 *   - FIPS 204 ML-DSA-65  (via PQCA mldsa-native v2.1.0, MLD_CONFIG_REDUCE_RAM)
 * Large intermediate buffers use a bounded zeroizing heap allocator to protect embedded stacks.
 */

#ifndef HAUS_CRYPTO_PQ_H
#define HAUS_CRYPTO_PQ_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_PQ_MLKEM768_PK_BYTES 1184U
#define HAUS_PQ_MLKEM768_SK_BYTES 2400U
#define HAUS_PQ_MLKEM768_CT_BYTES 1088U
#define HAUS_PQ_MLKEM768_SS_BYTES 32U
#define HAUS_PQ_MLKEM768_COINS_BYTES 64U

#define HAUS_PQ_MLDSA65_SEED_BYTES 32U
#define HAUS_PQ_MLDSA65_PK_BYTES 1952U
#define HAUS_PQ_MLDSA65_SK_BYTES 4032U
#define HAUS_PQ_MLDSA65_SIG_BYTES 3309U

typedef struct {
    size_t active_bytes;
    size_t peak_bytes;
    size_t alloc_count;
    size_t alloc_failures;
} haus_pq_mem_stats_t;

void haus_pq_mem_stats_reset(void);
void haus_pq_mem_stats_get(haus_pq_mem_stats_t *out);

/** Deterministic ML-KEM-768 keypair from 64-byte `(d || z)` coins (FIPS 203). */
bool haus_pq_mlkem768_keypair_derand(uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES],
                                     uint8_t sk[HAUS_PQ_MLKEM768_SK_BYTES],
                                     const uint8_t coins[HAUS_PQ_MLKEM768_COINS_BYTES]);

/** ML-KEM-768 encapsulation with platform CSPRNG (FIPS 203). */
bool haus_pq_mlkem768_encaps(uint8_t ct[HAUS_PQ_MLKEM768_CT_BYTES],
                             uint8_t ss[HAUS_PQ_MLKEM768_SS_BYTES],
                             const uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES]);

/** ML-KEM-768 decapsulation (FIPS 203, implicit rejection on invalid ciphertext). */
bool haus_pq_mlkem768_decaps(uint8_t ss[HAUS_PQ_MLKEM768_SS_BYTES],
                             const uint8_t ct[HAUS_PQ_MLKEM768_CT_BYTES],
                             const uint8_t sk[HAUS_PQ_MLKEM768_SK_BYTES]);

/** Deterministic ML-DSA-65 keypair from 32-byte seed `xi` (FIPS 204 Algorithm 6). */
bool haus_pq_mldsa65_keypair_derand(uint8_t pk[HAUS_PQ_MLDSA65_PK_BYTES],
                                    uint8_t sk[HAUS_PQ_MLDSA65_SK_BYTES],
                                    const uint8_t seed[HAUS_PQ_MLDSA65_SEED_BYTES]);

/** Pure ML-DSA-65 signature with empty context (FIPS 204 Algorithm 2). */
bool haus_pq_mldsa65_sign(uint8_t sig[HAUS_PQ_MLDSA65_SIG_BYTES], const uint8_t *msg, size_t msg_len,
                          const uint8_t sk[HAUS_PQ_MLDSA65_SK_BYTES]);

/** Pure ML-DSA-65 verification with empty context (FIPS 204 Algorithm 3). */
bool haus_pq_mldsa65_verify(const uint8_t sig[HAUS_PQ_MLDSA65_SIG_BYTES], const uint8_t *msg,
                            size_t msg_len, const uint8_t pk[HAUS_PQ_MLDSA65_PK_BYTES]);

#ifdef __cplusplus
}
#endif

#endif
