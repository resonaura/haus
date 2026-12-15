/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the endpoint state cache (Phase 78 §5.4): the number of endpoint slots is
 * chosen at runtime; fields per endpoint and the frame format are those of the embedded build.
 * Slots are allocated once at construction and never grow.
 */

#pragma once

#include "haus/state.hpp"

#include <cstddef>
#include <cstdint>
#include <vector>

namespace haus::state {

/** Field names follow the C ABI struct so both satisfy haus::state::Cache. */
struct Host {
    std::vector<haus_ep_state_slot_t> slots;
    std::uint32_t home_revision = 0U;
    std::uint32_t delta_packets_emitted = 0U;
    std::uint32_t skipped_unchanged = 0U;
    std::uint32_t rejected_stale = 0U;
    std::uint32_t edge_events_preserved = 0U;

    explicit Host(std::size_t endpoints = HAUS_STATE_MAX_ENDPOINTS) : slots(endpoints) {}
};

static_assert(Cache<Host>);

} // namespace haus::state
