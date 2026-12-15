/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C11 reference kept for the differential test of the C++23 diagnostics ring (Phase 78 §5.2):
 * the former firmware/nano/components/storage.h bodies, unchanged except for external linkage.
 */

#include "haus/diag.h"

#include <string.h>

void haus_diag_init(haus_diag_ring_t *ring) {
    if (!ring) return;
    memset(ring, 0, sizeof(*ring));
}

void haus_diag_record(haus_diag_ring_t *ring, uint64_t mono_ms, uint16_t subsystem,
                                    uint16_t code, int32_t detail) {
    if (!ring) return;
    ring->entries[ring->head].mono_ms = mono_ms;
    ring->entries[ring->head].subsystem = subsystem;
    ring->entries[ring->head].code = code;
    ring->entries[ring->head].detail = detail;
    ring->head = (ring->head + 1U) % HAUS_DIAG_RING_CAP;
    if (ring->count < HAUS_DIAG_RING_CAP) ring->count++;
    else ring->dropped_overwritten++;
    ring->total_logged++;
}

bool haus_diag_get_oldest(const haus_diag_ring_t *ring, uint32_t index,
                                        haus_diag_entry_t *out) {
    if (!ring || !out || index >= ring->count) return false;
    uint32_t start = (ring->head + HAUS_DIAG_RING_CAP - ring->count) % HAUS_DIAG_RING_CAP;
    *out = ring->entries[(start + index) % HAUS_DIAG_RING_CAP];
    return true;
}
