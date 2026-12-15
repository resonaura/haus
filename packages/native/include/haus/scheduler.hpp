/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Network scheduler algorithm of the shared native core (Phase 78 §5.2–§5.4): lane-bounded task
 * queue with coalescing, semantic barriers, priority aging and deadline scoring, plus adaptive
 * poll tiers. One implementation, generic over where the tables live:
 *  - embedded: the caller-allocated, fixed-capacity haus_net_scheduler_t (C ABI, no heap);
 *  - host: haus::scheduler::Host (haus/host/scheduler.hpp) with capacities chosen at runtime.
 * No exceptions, RTTI, virtual dispatch, heap or static constructors in this header.
 */

#pragma once

#include "haus/scheduler.h"

#include <algorithm>
#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <span>
#include <type_traits>

namespace haus::scheduler {

using Clock = std::uint64_t;

/** Scheduler state: task and poll tables plus the lane, WAN, degradation and counter fields. */
template <typename S>
concept State = requires(S &s) {
    std::span<haus_sched_task_t>(s.tasks);
    std::span<haus_poll_target_t>(s.polls);
    { s.lane_concurrency_cap[0] } -> std::convertible_to<std::uint8_t>;
    { s.lane_active[0] } -> std::convertible_to<std::uint8_t>;
    { s.wan_online } -> std::convertible_to<std::uint8_t>;
    { s.degrade_level } -> std::convertible_to<haus_degrade_level_t>;
    { s.enqueued } -> std::convertible_to<std::uint32_t>;
    { s.executed } -> std::convertible_to<std::uint32_t>;
    { s.coalesced } -> std::convertible_to<std::uint32_t>;
    { s.shed_backpressure } -> std::convertible_to<std::uint32_t>;
    { s.expired_ttl } -> std::convertible_to<std::uint32_t>;
    { s.suppressed_wan_polls } -> std::convertible_to<std::uint32_t>;
};

/** One unit of network work; `fn` runs with `ctx` when the task is pumped. */
struct Request {
    haus_sched_lane_t lane = HAUS_LANE_LAN;
    std::uint8_t priority = 4; // 1 = critical safety .. 8 = background telemetry
    std::uint8_t flags = 0;
    std::uint32_t endpoint = 0;
    std::uint32_t arg = 0;
    std::uint64_t coalesceKey = 0; // 0 = never coalesce
    std::uint32_t ttlMs = 0;       // 0 = never expires
    std::uint32_t deadlineMs = 0;  // relative; 0 = none
    haus_sched_fn_t fn = nullptr;
    void *ctx = nullptr;
};

/** Poll result returned with the interval it selected. */
struct Interval {
    std::uint32_t ms;
    haus_poll_tier_t tier;
};

inline constexpr std::array<std::uint8_t, HAUS_LANE_COUNT> kDefaultLaneCaps{4, 2, 2, 2, 2, 1};
inline constexpr std::uint32_t kUnknownEndpointMs = 30000U;

namespace detail {

inline constexpr std::uint8_t kCritical = HAUS_FLAG_CRITICAL_SAFETY;
inline constexpr std::uint8_t kBarrier = HAUS_FLAG_BARRIER;
inline constexpr std::uint8_t kStateSync = HAUS_FLAG_STATE_SYNC;

constexpr bool has(std::uint8_t flags, std::uint8_t bits) { return (flags & bits) != 0U; }

/** True when `since` is set and lies at most `window` before `now`. */
constexpr bool within(Clock now, Clock since, Clock window) {
    return since > 0U && now >= since && now - since <= window;
}

constexpr Clock deadlineAt(Clock now, std::uint32_t deadline) {
    return deadline != 0U ? now + deadline : 0U;
}

template <State S> constexpr bool cloudSuppressed(const S &s, std::uint8_t lane, std::uint8_t priority) {
    return lane == HAUS_LANE_CLOUD && s.wan_online == 0U && priority >= 6U;
}

/** Degradation and WAN admission; counts the refusal it makes. */
template <State S>
constexpr bool admitted(S &s, std::uint8_t lane, std::uint8_t priority, std::uint8_t flags) {
    if (s.degrade_level >= HAUS_DEGRADE_SHED_DISCOVERY && priority >= 7U && !has(flags, kCritical)) {
        ++s.shed_backpressure;
        return false;
    }
    if (s.degrade_level >= HAUS_DEGRADE_AUTO_ONLY && !has(flags, kCritical | kStateSync) &&
        priority > 2U) {
        ++s.shed_backpressure;
        return false;
    }
    if (cloudSuppressed(s, lane, priority)) {
        ++s.suppressed_wan_polls;
        return false;
    }
    return true;
}

/** Newest-first search for a coalescible task; a barrier on the same endpoint stops it. */
constexpr haus_sched_task_t *coalescible(std::span<haus_sched_task_t> tasks, std::uint32_t endpoint,
                                         std::uint64_t key, std::uint8_t lane) {
    for (auto it = tasks.rbegin(); it != tasks.rend(); ++it) {
        if (it->in_use == 0U) continue;
        if (it->endpoint_id == endpoint && has(it->flags, kBarrier)) return nullptr;
        if (it->coalesce_key == key && it->lane == lane) return &*it;
    }
    return nullptr;
}

/** A free slot, else the lowest-priority (highest number) non-critical task worse than `priority`. */
template <State S> constexpr haus_sched_task_t *slotFor(S &s, std::uint8_t priority) {
    std::span<haus_sched_task_t> tasks(s.tasks);
    const auto free = std::ranges::find_if(tasks, [](const auto &t) { return t.in_use == 0U; });
    if (free != tasks.end()) return &*free;
    haus_sched_task_t *victim = nullptr;
    std::uint8_t worst = priority;
    for (auto &t : tasks) {
        if (!has(t.flags, kCritical) && t.priority > worst) {
            worst = t.priority;
            victim = &t;
        }
    }
    ++s.shed_backpressure;
    return victim;
}

template <State S, typename Visit> constexpr void forEndpoint(S &s, std::uint32_t endpoint, Visit visit) {
    for (auto &p : std::span<haus_poll_target_t>(s.polls))
        if (p.in_use != 0U && p.endpoint_id == endpoint) visit(p);
}

} // namespace detail

/** Lower is sooner: aged priority in hundreds plus remaining deadline seconds (capped at 50). */
constexpr std::uint32_t score(const haus_sched_task_t &t, Clock now) {
    const Clock waited = now > t.created_ms ? now - t.created_ms : 0U;
    const auto boost = static_cast<std::uint8_t>(std::min<Clock>(waited / 2000U, 3U));
    const auto priority = t.priority > boost ? static_cast<std::uint8_t>(t.priority - boost) : 1U;
    std::uint32_t deadline = 50U;
    if (t.deadline_ms > 0U) {
        const Clock remaining = t.deadline_ms > now ? t.deadline_ms - now : 0U;
        deadline = remaining > 50000U ? 50U : static_cast<std::uint32_t>(remaining / 1000U);
    }
    return std::uint32_t{priority} * 100U + deadline;
}

/** Poll cadence by tier: errors back off, push reconciles, commands and UI tighten. */
constexpr Interval interval(const haus_poll_target_t &p, Clock now) {
    const bool cloud = p.lane == HAUS_LANE_CLOUD;
    if (p.available == 0U && p.consecutive_errors > 0U) {
        const auto shift = std::min<unsigned>(p.consecutive_errors - 1U, 6U);
        return {std::min<std::uint32_t>(5000U << shift, 300000U), HAUS_POLL_UNAVAILABLE};
    }
    if (p.push_healthy != 0U) return {cloud ? 180000U : 90000U, HAUS_POLL_PUSH_RECONCILE};
    if (detail::within(now, p.last_command_ms, 5000U)) return {350U, HAUS_POLL_POST_CMD};
    if (p.safety_critical != 0U) return {2000U, HAUS_POLL_CRITICAL_SAFETY};
    if (detail::within(now, p.last_ui_ms, 30000U)) return {1500U, HAUS_POLL_ACTIVE_UI};
    if (detail::within(now, p.last_change_ms, 180000U))
        return {cloud ? 15000U : 8000U, HAUS_POLL_ACTIVE_DEV};
    return {cloud ? 60000U : 45000U, HAUS_POLL_IDLE_STABLE};
}

/** Empties both tables and restores the default lanes, WAN and degradation state. */
template <State S> constexpr void reset(S &s) {
    if constexpr (std::is_trivially_copyable_v<S>) {
        s = S{}; // the embedded state is one flat block: a single clear
    } else {
        std::ranges::fill(std::span<haus_sched_task_t>(s.tasks), haus_sched_task_t{});
        std::ranges::fill(std::span<haus_poll_target_t>(s.polls), haus_poll_target_t{});
        std::ranges::fill(s.lane_active, std::uint8_t{0});
        s.enqueued = s.executed = s.coalesced = 0U;
        s.shed_backpressure = s.expired_ttl = s.suppressed_wan_polls = 0U;
    }
    std::ranges::copy(kDefaultLaneCaps, std::begin(s.lane_concurrency_cap));
    s.wan_online = 1U;
    s.degrade_level = HAUS_DEGRADE_NORMAL;
}

/**
 * Admits, coalesces or stores one task; false when shed, suppressed or full of critical work.
 * Positional form of enqueue(S&, const Request&, Clock), kept flat for the C ABI.
 */
template <State S>
constexpr bool enqueue(S &s, haus_sched_lane_t lane, std::uint8_t priority, std::uint8_t flags,
                       std::uint32_t endpoint, std::uint32_t arg, std::uint64_t coalesceKey, Clock now,
                       std::uint32_t ttlMs, std::uint32_t deadlineMs, haus_sched_fn_t fn, void *ctx) {
    if (fn == nullptr || lane >= HAUS_LANE_COUNT) return false;
    priority = std::clamp<std::uint8_t>(priority, 1U, 8U);
    const auto laneId = static_cast<std::uint8_t>(lane);
    if (!detail::admitted(s, laneId, priority, flags)) return false;

    if (coalesceKey != 0U && !detail::has(flags, detail::kBarrier)) {
        if (auto *t = detail::coalescible(s.tasks, endpoint, coalesceKey, laneId)) {
            t->arg = arg;
            t->created_ms = now;
            t->ttl_ms = ttlMs;
            t->deadline_ms = detail::deadlineAt(now, deadlineMs);
            t->priority = std::min(t->priority, priority);
            ++s.coalesced;
            return true;
        }
    }

    auto *slot = detail::slotFor(s, priority);
    if (slot == nullptr) return false;
    *slot = haus_sched_task_t{};
    slot->in_use = 1U;
    slot->lane = laneId;
    slot->priority = priority;
    slot->flags = flags;
    slot->endpoint_id = endpoint;
    slot->arg = arg;
    slot->coalesce_key = coalesceKey;
    slot->created_ms = now;
    slot->deadline_ms = detail::deadlineAt(now, deadlineMs);
    slot->ttl_ms = ttlMs;
    slot->fn = fn;
    slot->ctx = ctx;
    ++s.enqueued;
    return true;
}

template <State S> constexpr bool enqueue(S &s, const Request &r, Clock now) {
    return enqueue(s, r.lane, r.priority, r.flags, r.endpoint, r.arg, r.coalesceKey, now, r.ttlMs,
                   r.deadlineMs, r.fn, r.ctx);
}

/** Runs up to `maxSteps` best-scored runnable tasks; expires stale ones on the way. */
template <State S> std::size_t pump(S &s, Clock now, std::size_t maxSteps) {
    std::size_t done = 0U;
    while (done < maxSteps) {
        haus_sched_task_t *best = nullptr;
        std::uint32_t bestScore = UINT32_MAX;
        for (auto &t : std::span<haus_sched_task_t>(s.tasks)) {
            if (t.in_use == 0U) continue;
            if (t.ttl_ms > 0U && !detail::has(t.flags, detail::kStateSync) && now >= t.created_ms &&
                now - t.created_ms > t.ttl_ms) {
                t.in_use = 0U;
                ++s.expired_ttl;
                continue;
            }
            if (detail::cloudSuppressed(s, t.lane, t.priority)) continue;
            if (s.lane_active[t.lane] >= s.lane_concurrency_cap[t.lane]) continue;
            if (const auto value = score(t, now); value < bestScore) {
                bestScore = value;
                best = &t;
            }
        }
        if (best == nullptr) break;
        const haus_sched_task_t task = *best;
        best->in_use = 0U;
        ++s.lane_active[task.lane];
        if (task.fn != nullptr) static_cast<void>(task.fn(task.ctx, task.endpoint_id, task.arg));
        if (s.lane_active[task.lane] > 0U) --s.lane_active[task.lane];
        ++s.executed;
        ++done;
    }
    return done;
}

template <State S>
constexpr bool registerPoll(S &s, std::uint32_t endpoint, haus_sched_lane_t lane, bool critical,
                            bool push, Clock now) {
    if (endpoint == 0U || lane >= HAUS_LANE_COUNT) return false;
    std::span<haus_poll_target_t> polls(s.polls);
    const auto known = std::ranges::find_if(
        polls, [&](const auto &p) { return p.in_use != 0U && p.endpoint_id == endpoint; });
    if (known != polls.end()) {
        known->safety_critical = critical ? 1U : 0U;
        known->push_healthy = push ? 1U : 0U;
        return true;
    }
    const auto free = std::ranges::find_if(polls, [](const auto &p) { return p.in_use == 0U; });
    if (free == polls.end()) return false;
    *free = haus_poll_target_t{};
    free->in_use = 1U;
    free->lane = static_cast<std::uint8_t>(lane);
    free->push_healthy = push ? 1U : 0U;
    free->safety_critical = critical ? 1U : 0U;
    free->available = 1U;
    free->endpoint_id = endpoint;
    free->last_change_ms = now;
    free->next_due_ms = now;
    return true;
}

template <State S> constexpr void notifyCommand(S &s, std::uint32_t endpoint, Clock now) {
    detail::forEndpoint(s, endpoint, [&](haus_poll_target_t &p) {
        p.last_command_ms = now;
        p.next_due_ms = std::min<Clock>(p.next_due_ms, now + 350U);
    });
}

template <State S> constexpr void notifyUi(S &s, std::uint32_t endpoint, Clock now) {
    detail::forEndpoint(s, endpoint, [&](haus_poll_target_t &p) { p.last_ui_ms = now; });
}

template <State S> constexpr void setPushHealth(S &s, std::uint32_t endpoint, bool push) {
    detail::forEndpoint(s, endpoint, [&](haus_poll_target_t &p) { p.push_healthy = push ? 1U : 0U; });
}

/** Records a poll outcome and returns the next interval (kUnknownEndpointMs when unregistered). */
template <State S>
constexpr std::uint32_t recordResult(S &s, std::uint32_t endpoint, Clock now, bool ok, bool changed) {
    for (auto &p : std::span<haus_poll_target_t>(s.polls)) {
        if (p.in_use == 0U || p.endpoint_id != endpoint) continue;
        if (ok) {
            p.available = 1U;
            p.consecutive_errors = 0U;
            if (changed) p.last_change_ms = now;
        } else {
            p.available = 0U;
            if (p.consecutive_errors < 100U) ++p.consecutive_errors;
        }
        const auto next = interval(p, now);
        p.tier = static_cast<std::uint8_t>(next.tier);
        p.next_due_ms = now + next.ms;
        return next.ms;
    }
    return kUnknownEndpointMs;
}

/** Fills `out` with endpoints due at `now` (cloud skipped while the WAN is down). */
template <State S> constexpr std::size_t collectDue(S &s, Clock now, std::span<std::uint32_t> out) {
    std::size_t n = 0U;
    for (const auto &p : std::span<haus_poll_target_t>(s.polls)) {
        if (n == out.size()) break;
        if (p.in_use == 0U || (p.lane == HAUS_LANE_CLOUD && s.wan_online == 0U)) continue;
        if (now >= p.next_due_ms) out[n++] = p.endpoint_id;
    }
    return n;
}

static_assert(State<haus_net_scheduler_t>);

} // namespace haus::scheduler
