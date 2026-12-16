/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Compact 44-byte little-endian binary encoding for bounded history journal records. */

#pragma once

#include "haus/storage/journal.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>

namespace haus::storage::journal {

constexpr std::uint32_t crc32(std::span<const std::uint8_t> data) {
    std::uint32_t c = 0xffffffffU;
    for (const std::uint8_t b : data) {
        c ^= b;
        for (int i = 0; i < 8; ++i) c = (c & 1U) != 0U ? (c >> 1U) ^ 0xedb88320U : (c >> 1U);
    }
    return c ^ 0xffffffffU;
}

constexpr void pack(const haus_journal_event_t &ev, std::uint32_t epoch,
                    std::span<std::uint8_t, HAUS_JOURNAL_REC_BYTES> out) {
    wire::put16(out, 0U, HAUS_JOURNAL_MAGIC);
    wire::put16(out, 2U, static_cast<std::uint16_t>(epoch & 0xffffU));
    wire::put64(out, 4U, ev.seq);
    wire::put64(out, 12U, ev.mono_ms);
    wire::put32(out, 20U, ev.wall_s);
    wire::put32(out, 24U, ev.endpoint_id);
    wire::put16(out, 28U, ev.prop_id);
    out[30] = ev.val_type;
    out[31] = ev.origin_kind;
    wire::put64(out, 32U, static_cast<std::uint64_t>(ev.value));
    wire::put32(out, 40U, crc32(out.subspan(0U, 40U)));
}

constexpr bool unpack(std::span<const std::uint8_t, HAUS_JOURNAL_REC_BYTES> in, haus_journal_event_t &ev) {
    if (wire::get16(in, 0U) != HAUS_JOURNAL_MAGIC) return false;
    if (crc32(in.subspan(0U, 40U)) != wire::get32(in, 40U)) return false;
    ev.seq = wire::get64(in, 4U);
    ev.mono_ms = wire::get64(in, 12U);
    ev.wall_s = wire::get32(in, 20U);
    ev.endpoint_id = wire::get32(in, 24U);
    ev.prop_id = wire::get16(in, 28U);
    ev.val_type = in[30];
    ev.origin_kind = in[31];
    ev.value = static_cast<std::int64_t>(wire::get64(in, 32U));
    return ev.seq >= 1U;
}

} // namespace haus::storage::journal
