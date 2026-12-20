/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#ifndef HAUS_PQ_ALLOC_H
#define HAUS_PQ_ALLOC_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void *haus_pq_alloc(size_t bytes);
void haus_pq_free(void *ptr, size_t bytes);
void haus_pq_zeroize(void *ptr, size_t bytes);
int haus_pq_randombytes(uint8_t *out, size_t len);

#ifdef __cplusplus
}
#endif

#endif
