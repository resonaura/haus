/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the network scheduler (haus/scheduler.h) over the shared C++23 algorithm in
 * haus/scheduler.hpp, instantiated for the caller-allocated, fixed-capacity embedded state.
 */

#include "haus/scheduler.hpp"

namespace sched = haus::scheduler;

namespace {

constexpr haus_sched_task_t sample(std::uint8_t priority, sched::Clock deadline) {
    haus_sched_task_t t{};
    t.priority = priority;
    t.deadline_ms = deadline;
    return t;
}

constexpr haus_poll_target_t target(std::uint8_t lane, bool available, std::uint16_t errors,
                                    bool push, sched::Clock command) {
    haus_poll_target_t p{};
    p.lane = lane;
    p.available = available ? 1U : 0U;
    p.consecutive_errors = errors;
    p.push_healthy = push ? 1U : 0U;
    p.last_command_ms = command;
    return p;
}

static_assert(sched::score(sample(4, 0), 0) == 450U);
static_assert(sched::score(sample(4, 0), 8000) == 150U, "aging caps the boost at three steps");
static_assert(sched::score(sample(2, 7000), 1000) == 206U, "deadline seconds break priority ties");
static_assert(sched::interval(target(HAUS_LANE_LAN, false, 3, false, 0), 0).ms == 20000U);
static_assert(sched::interval(target(HAUS_LANE_LAN, false, 90, false, 0), 0).ms == 300000U);
static_assert(sched::interval(target(HAUS_LANE_CLOUD, true, 0, true, 0), 0).ms == 180000U);
static_assert(sched::interval(target(HAUS_LANE_LAN, true, 0, false, 100), 5100).tier ==
              HAUS_POLL_POST_CMD);

} // namespace

extern "C" void haus_net_scheduler_init(haus_net_scheduler_t *s) {
    if (s != nullptr) sched::reset(*s);
}

extern "C" void haus_net_scheduler_set_wan(haus_net_scheduler_t *s, bool wan_online) {
    if (s != nullptr) s->wan_online = wan_online ? 1U : 0U;
}

extern "C" void haus_net_scheduler_set_degrade(haus_net_scheduler_t *s, haus_degrade_level_t level) {
    if (s != nullptr) s->degrade_level = level;
}

extern "C" bool haus_net_scheduler_enqueue(haus_net_scheduler_t *s, haus_sched_lane_t lane,
                                           uint8_t priority, uint8_t flags, uint32_t endpoint_id,
                                           uint32_t arg, uint64_t coalesce_key, uint64_t now_ms,
                                           uint32_t ttl_ms, uint32_t deadline_ms, haus_sched_fn_t fn,
                                           void *ctx) {
    return s != nullptr && sched::enqueue(*s, lane, priority, flags, endpoint_id, arg, coalesce_key,
                                          now_ms, ttl_ms, deadline_ms, fn, ctx);
}

extern "C" size_t haus_net_scheduler_pump(haus_net_scheduler_t *s, uint64_t now_ms, size_t max_steps) {
    return s != nullptr ? sched::pump(*s, now_ms, max_steps) : 0U;
}

extern "C" bool haus_poll_register(haus_net_scheduler_t *s, uint32_t endpoint_id,
                                   haus_sched_lane_t lane, bool safety_critical, bool push_healthy,
                                   uint64_t now_ms) {
    return s != nullptr &&
           sched::registerPoll(*s, endpoint_id, lane, safety_critical, push_healthy, now_ms);
}

extern "C" void haus_poll_notify_command(haus_net_scheduler_t *s, uint32_t endpoint_id,
                                         uint64_t now_ms) {
    if (s != nullptr) sched::notifyCommand(*s, endpoint_id, now_ms);
}

extern "C" void haus_poll_notify_ui(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms) {
    if (s != nullptr) sched::notifyUi(*s, endpoint_id, now_ms);
}

extern "C" void haus_poll_set_push_health(haus_net_scheduler_t *s, uint32_t endpoint_id,
                                          bool push_healthy) {
    if (s != nullptr) sched::setPushHealth(*s, endpoint_id, push_healthy);
}

extern "C" uint32_t haus_poll_record_result(haus_net_scheduler_t *s, uint32_t endpoint_id,
                                            uint64_t now_ms, bool ok, bool state_changed) {
    return s != nullptr ? sched::recordResult(*s, endpoint_id, now_ms, ok, state_changed)
                        : sched::kUnknownEndpointMs;
}

extern "C" size_t haus_poll_collect_due(haus_net_scheduler_t *s, uint64_t now_ms,
                                        uint32_t *out_endpoints, size_t max_out) {
    if (s == nullptr || out_endpoints == nullptr || max_out == 0U) return 0U;
    return sched::collectDue(*s, now_ms, std::span<uint32_t>(out_endpoints, max_out));
}
