/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#ifndef HAUS_MLKEM_CONFIG_H
#define HAUS_MLKEM_CONFIG_H

#define MLK_CONFIG_PARAMETER_SET 768
#define MLK_CONFIG_NAMESPACE_PREFIX haus_mlk
#define MLK_CONFIG_NO_ASM
#define MLK_CONFIG_SERIAL_FIPS202_ONLY
#define MLK_CONFIG_FIPS202_CUSTOM_HEADER "../../haus_mlkem_fips202.h"
#define MLK_CONFIG_CUSTOM_ZEROIZE
#define MLK_CONFIG_CUSTOM_RANDOMBYTES
#define MLK_CONFIG_CUSTOM_ALLOC_FREE

#if !defined(__ASSEMBLER__)
#include "haus_pq_alloc.h"
#include "mlkem/src/sys.h"

static MLK_INLINE void mlk_zeroize(void *ptr, size_t len) {
    haus_pq_zeroize(ptr, len);
}

static MLK_INLINE int mlk_randombytes(uint8_t *ptr, size_t len) {
    return haus_pq_randombytes(ptr, len);
}

#define MLK_CUSTOM_ALLOC(v, T, N) T *(v) = (T *)haus_pq_alloc(sizeof(T) * (size_t)(N))
#define MLK_CUSTOM_FREE(v, T, N) haus_pq_free((v), sizeof(T) * (size_t)(N))
#endif

#endif
