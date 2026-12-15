/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the bounded resources (Phase 78 §5.4): hubs size the scratch blocks and the
 * connection table at runtime. Same algorithms as the embedded build (haus/pool.hpp). Tables are
 * allocated once and never grow afterwards.
 */

#pragma once

#include "haus/pool.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

namespace haus::pool {

/** Scratch blocks; field names follow haus_comm_pool_t. At least one block of one byte. */
struct HostBlocks {
    HostBlocks(std::size_t slots, std::size_t bytes)
        : size(std::max<std::size_t>(bytes, 1U)), storage(std::max<std::size_t>(slots, 1U) * size),
          in_use(std::max<std::size_t>(slots, 1U)) {}

    std::size_t size;
    std::vector<std::uint8_t> storage;
    std::vector<std::uint8_t> in_use;
    std::uint32_t peak_used = 0U;
    std::uint32_t alloc_failures = 0U;
};

inline std::span<std::uint8_t> block(HostBlocks &p, std::size_t i) {
    return std::span(p.storage).subspan(i * p.size, p.size);
}

/** Connection slots; field names follow haus_conn_pool_t. At least one slot. */
struct HostConnections {
    explicit HostConnections(std::size_t slots) : slots(std::max<std::size_t>(slots, 1U)) { reset(*this); }

    std::vector<haus_conn_slot_t> slots;
    std::uint32_t evictions = 0U;
    std::uint32_t rejected = 0U;
};

static_assert(Blocks<haus_comm_pool_t> && Blocks<HostBlocks>);
static_assert(Connections<haus_conn_pool_t> && Connections<HostConnections>);
static_assert(Stream<haus_json_stream_t>);

} // namespace haus::pool
