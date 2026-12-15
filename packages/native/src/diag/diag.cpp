/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the diagnostics ring (haus/diag.h) over haus/diag.hpp. */

#include "haus/diag.hpp"

namespace {

static_assert([] {
    haus_diag_ring_t ring{};
    for (std::int32_t i = 0; i < 100; ++i) haus::diag::record(ring, 7U, 2U, 3U, i);
    const auto first = haus::diag::oldest(ring, 0U);
    const auto last = haus::diag::oldest(ring, HAUS_DIAG_RING_CAP - 1U);
    return ring.count == HAUS_DIAG_RING_CAP && ring.total_logged == 100U &&
           ring.dropped_overwritten == 100U - HAUS_DIAG_RING_CAP && first && first->detail == 36 &&
           last && last->detail == 99 && !haus::diag::oldest(ring, HAUS_DIAG_RING_CAP);
}(), "the ring keeps the newest entries in order and counts what it overwrote");

} // namespace

extern "C" void haus_diag_init(haus_diag_ring_t *ring) {
    if (ring != nullptr) haus::diag::reset(*ring);
}

extern "C" void haus_diag_record(haus_diag_ring_t *ring, uint64_t mono_ms, uint16_t subsystem,
                                 uint16_t code, int32_t detail) {
    if (ring != nullptr) haus::diag::record(*ring, mono_ms, subsystem, code, detail);
}

extern "C" bool haus_diag_get_oldest(const haus_diag_ring_t *ring, uint32_t index,
                                     haus_diag_entry_t *out) {
    if (ring == nullptr || out == nullptr) return false;
    const auto entry = haus::diag::oldest(*ring, index);
    if (entry) *out = *entry;
    return entry.has_value();
}
