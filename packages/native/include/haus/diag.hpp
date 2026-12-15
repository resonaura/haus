/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Diagnostics ring of the shared native core (Phase 78 §5.2): bounded, newest-wins, with the
 * total and the overwritten entries counted. Generic over the entry storage, so the C ABI ring
 * (HAUS_DIAG_RING_CAP entries) and a host ring of any capacity share one implementation.
 */

#pragma once

#include "haus/diag.h"

#include <concepts>
#include <cstdint>
#include <optional>
#include <span>
#include <type_traits>

namespace haus::diag {

template <typename R>
concept Ring = requires(R &r) {
    std::span<haus_diag_entry_t>(r.entries);
    { r.head } -> std::convertible_to<std::uint32_t>;
    { r.count } -> std::convertible_to<std::uint32_t>;
    { r.total_logged } -> std::convertible_to<std::uint64_t>;
    { r.dropped_overwritten } -> std::convertible_to<std::uint64_t>;
};

template <Ring R> constexpr void reset(R &r) {
    if constexpr (std::is_trivially_copyable_v<R>) {
        r = R{}; // one memset for the fixed C ring
        return;
    }
    for (haus_diag_entry_t &entry : std::span<haus_diag_entry_t>(r.entries)) entry = {};
    r.head = 0U;
    r.count = 0U;
    r.total_logged = 0U;
    r.dropped_overwritten = 0U;
}

template <Ring R>
constexpr void record(R &r, std::uint64_t mono, std::uint16_t subsystem, std::uint16_t code,
                      std::int32_t detail) {
    const std::span<haus_diag_entry_t> entries(r.entries);
    const auto capacity = static_cast<std::uint32_t>(entries.size());
    haus_diag_entry_t &entry = entries[r.head];
    entry.mono_ms = mono;
    entry.subsystem = subsystem;
    entry.code = code;
    entry.detail = detail;
    r.head = (r.head + 1U) % capacity;
    if (r.count < capacity) ++r.count;
    else ++r.dropped_overwritten;
    ++r.total_logged;
}

/** Entry `index` counted from the oldest one still retained. */
template <Ring R> constexpr std::optional<haus_diag_entry_t> oldest(const R &r, std::uint32_t index) {
    const std::span<const haus_diag_entry_t> entries(r.entries);
    const auto capacity = static_cast<std::uint32_t>(entries.size());
    if (index >= r.count) return std::nullopt;
    const std::uint32_t start = (r.head + capacity - r.count) % capacity;
    return entries[(start + index) % capacity];
}

} // namespace haus::diag
