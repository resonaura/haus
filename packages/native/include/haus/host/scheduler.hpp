/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the network scheduler (Phase 78 §5.4): Air, Pro, Max and DIY hubs choose task
 * and poll capacities (and lane concurrency) at runtime instead of inheriting the embedded
 * arrays. Same algorithm as the embedded build (haus/scheduler.hpp); only the storage differs.
 * Tables are allocated once at construction and never grow while work is queued.
 */

#pragma once

#include "haus/scheduler.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace haus::scheduler {

struct Capacity {
    std::size_t tasks = HAUS_SCHED_TASK_CAP;
    std::size_t polls = HAUS_POLL_TARGET_CAP;
    std::array<std::uint8_t, HAUS_LANE_COUNT> lanes = kDefaultLaneCaps;
};

/** Field names follow the C ABI struct so both satisfy haus::scheduler::State. */
struct Host {
    std::vector<haus_sched_task_t> tasks;
    std::vector<haus_poll_target_t> polls;
    std::array<std::uint8_t, HAUS_LANE_COUNT> lane_concurrency_cap{};
    std::array<std::uint8_t, HAUS_LANE_COUNT> lane_active{};
    std::uint8_t wan_online = 1U;
    haus_degrade_level_t degrade_level = HAUS_DEGRADE_NORMAL;
    std::uint32_t enqueued = 0U;
    std::uint32_t executed = 0U;
    std::uint32_t coalesced = 0U;
    std::uint32_t shed_backpressure = 0U;
    std::uint32_t expired_ttl = 0U;
    std::uint32_t suppressed_wan_polls = 0U;

    explicit Host(const Capacity &capacity = {}) : tasks(capacity.tasks), polls(capacity.polls) {
        reset(*this);
        lane_concurrency_cap = capacity.lanes;
    }
};

static_assert(State<Host>);

} // namespace haus::scheduler
