/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#ifndef HAUS_MLDSA_CONFIG_H
#define HAUS_MLDSA_CONFIG_H

#define MLD_CONFIG_PARAMETER_SET 65
#define MLD_CONFIG_NAMESPACE_PREFIX haus_mld
#define MLD_CONFIG_INTERNAL_API_QUALIFIER
#define MLD_CONFIG_REDUCE_RAM
#define MLD_CONFIG_NO_ASM
#define MLD_CONFIG_SERIAL_FIPS202_ONLY
#define MLD_CONFIG_CUSTOM_ZEROIZE
#define MLD_CONFIG_CUSTOM_RANDOMBYTES
#define MLD_CONFIG_CUSTOM_ALLOC_FREE

#if !defined(__ASSEMBLER__)
#include "haus_pq_alloc.h"
#include "mldsa/src/sys.h"

static MLD_INLINE void mld_zeroize(void *ptr, size_t len) {
    haus_pq_zeroize(ptr, len);
}

static MLD_INLINE int mld_randombytes(uint8_t *ptr, size_t len) {
    return haus_pq_randombytes(ptr, len);
}

#define MLD_CUSTOM_ALLOC(v, T, N) T *(v) = (T *)haus_pq_alloc(sizeof(T) * (size_t)(N))
#define MLD_CUSTOM_FREE(v, T, N) haus_pq_free((v), sizeof(T) * (size_t)(N))
#endif

#endif
