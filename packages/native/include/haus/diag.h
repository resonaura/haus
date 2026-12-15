/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Bounded diagnostics ring (C ABI): newest entries overwrite the oldest, which are counted. */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_DIAG_RING_CAP 64U

typedef struct {
    uint64_t mono_ms;
    uint16_t code;
    uint16_t subsystem;
    int32_t detail;
} haus_diag_entry_t;

typedef struct {
    haus_diag_entry_t entries[HAUS_DIAG_RING_CAP];
    uint32_t head;
    uint32_t count;
    uint64_t total_logged;
    uint64_t dropped_overwritten;
} haus_diag_ring_t;

void haus_diag_init(haus_diag_ring_t *ring);
void haus_diag_record(haus_diag_ring_t *ring, uint64_t mono_ms, uint16_t subsystem, uint16_t code,
                      int32_t detail);
// Entry `index` counted from the oldest retained one; false past the retained count.
bool haus_diag_get_oldest(const haus_diag_ring_t *ring, uint32_t index, haus_diag_entry_t *out);

#ifdef __cplusplus
}
#endif
