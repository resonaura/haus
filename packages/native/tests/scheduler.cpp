/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the C++23 network scheduler against the C11 implementation it replaced
 * (tests/reference/scheduler.c, linked under ref_* names). The embedded C ABI build, the host
 * profile (runtime-sized tables, same capacities as the build) and the reference run the same
 * seeded random operation sequences; every return value, callback and state field must match.
 */

#include "haus/host/scheduler.hpp"
#include "haus/scheduler.h"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <iterator>
#include <span>
#include <vector>

extern "C" {
void ref_net_scheduler_init(haus_net_scheduler_t *s);
void ref_net_scheduler_set_wan(haus_net_scheduler_t *s, bool wan_online);
void ref_net_scheduler_set_degrade(haus_net_scheduler_t *s, haus_degrade_level_t level);
bool ref_net_scheduler_enqueue(haus_net_scheduler_t *s, haus_sched_lane_t lane, uint8_t priority,
                               uint8_t flags, uint32_t endpoint_id, uint32_t arg,
                               uint64_t coalesce_key, uint64_t now_ms, uint32_t ttl_ms,
                               uint32_t deadline_ms, haus_sched_fn_t fn, void *ctx);
size_t ref_net_scheduler_pump(haus_net_scheduler_t *s, uint64_t now_ms, size_t max_steps);
bool ref_poll_register(haus_net_scheduler_t *s, uint32_t endpoint_id, haus_sched_lane_t lane,
                       bool safety_critical, bool push_healthy, uint64_t now_ms);
void ref_poll_notify_command(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms);
void ref_poll_notify_ui(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms);
void ref_poll_set_push_health(haus_net_scheduler_t *s, uint32_t endpoint_id, bool push_healthy);
uint32_t ref_poll_record_result(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms,
                                bool ok, bool state_changed);
size_t ref_poll_collect_due(haus_net_scheduler_t *s, uint64_t now_ms, uint32_t *out_endpoints,
                            size_t max_out);
}

namespace {

struct Call {
    int ctx;
    uint32_t endpoint;
    uint32_t arg;
    bool operator==(const Call &) const = default;
};

std::vector<Call> calls[3];

bool record(void *ctx, uint32_t endpoint, uint32_t arg) {
    const int side = *static_cast<int *>(ctx);
    calls[side].push_back({side, endpoint, arg});
    return (arg & 1U) == 0U;
}

int sides[3] = {0, 1, 2};

namespace sched = haus::scheduler;

/** xorshift64*: deterministic and identical on every host. */
struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
};

bool sameTask(const haus_sched_task_t &a, const haus_sched_task_t &b) {
    if (a.in_use != b.in_use) return false;
    if (a.in_use == 0U) return true;
    return a.lane == b.lane && a.priority == b.priority && a.flags == b.flags &&
           a.endpoint_id == b.endpoint_id && a.arg == b.arg && a.coalesce_key == b.coalesce_key &&
           a.created_ms == b.created_ms && a.deadline_ms == b.deadline_ms && a.ttl_ms == b.ttl_ms &&
           a.fn == b.fn;
}

bool samePoll(const haus_poll_target_t &a, const haus_poll_target_t &b) {
    return a.in_use == b.in_use && a.lane == b.lane && a.push_healthy == b.push_healthy &&
           a.safety_critical == b.safety_critical && a.available == b.available &&
           a.tier == b.tier && a.consecutive_errors == b.consecutive_errors &&
           a.endpoint_id == b.endpoint_id && a.last_command_ms == b.last_command_ms &&
           a.last_ui_ms == b.last_ui_ms && a.last_change_ms == b.last_change_ms &&
           a.next_due_ms == b.next_due_ms;
}

template <typename A>
bool sameState(const A &a, const haus_net_scheduler_t &b) {
    if (std::size(a.tasks) != HAUS_SCHED_TASK_CAP || std::size(a.polls) != HAUS_POLL_TARGET_CAP)
        return false;
    for (size_t i = 0; i < HAUS_SCHED_TASK_CAP; ++i)
        if (!sameTask(a.tasks[i], b.tasks[i])) return false;
    for (size_t i = 0; i < HAUS_POLL_TARGET_CAP; ++i)
        if (!samePoll(a.polls[i], b.polls[i])) return false;
    for (size_t i = 0; i < HAUS_LANE_COUNT; ++i)
        if (a.lane_concurrency_cap[i] != b.lane_concurrency_cap[i] ||
            a.lane_active[i] != b.lane_active[i])
            return false;
    return a.wan_online == b.wan_online && a.degrade_level == b.degrade_level &&
           a.enqueued == b.enqueued && a.executed == b.executed && a.coalesced == b.coalesced &&
           a.shed_backpressure == b.shed_backpressure && a.expired_ttl == b.expired_ttl &&
           a.suppressed_wan_polls == b.suppressed_wan_polls;
}

[[noreturn]] void fail(uint64_t seed, int step, const char *what) {
    std::fprintf(stderr, "scheduler differential FAILED: seed=%llu step=%d %s\n",
                 static_cast<unsigned long long>(seed), step, what);
    std::exit(1);
}

void run(uint64_t seed, int steps) {
    static haus_net_scheduler_t impl;
    static haus_net_scheduler_t ref;
    haus_net_scheduler_init(&impl);
    ref_net_scheduler_init(&ref);
    sched::Host host;
    for (auto &side : calls) side.clear();
    Random rng{seed | 1U};
    uint64_t now = 1;
    for (int step = 0; step < steps; ++step) {
        now += rng.below(3) == 0 ? rng.below(20000) : rng.below(400);
        const uint32_t endpoint = rng.below(40);
        const auto lane = static_cast<haus_sched_lane_t>(rng.below(8));
        switch (rng.below(12)) {
        case 0:
        case 1:
        case 2: {
            const auto priority = static_cast<uint8_t>(rng.below(10));
            const auto flags = static_cast<uint8_t>(rng.below(8));
            const uint32_t arg = rng.below(1000);
            const uint64_t key = rng.below(4) == 0 ? 0 : rng.below(6);
            const uint32_t ttl = rng.below(3) == 0 ? 0 : rng.below(8000);
            const uint32_t deadline = rng.below(2) == 0 ? 0 : rng.below(60000);
            const bool withFn = rng.below(20) != 0;
            const bool a = haus_net_scheduler_enqueue(&impl, lane, priority, flags, endpoint, arg, key,
                                                      now, ttl, deadline, withFn ? record : nullptr,
                                                      &sides[0]);
            const bool b = ref_net_scheduler_enqueue(&ref, lane, priority, flags, endpoint, arg, key,
                                                     now, ttl, deadline, withFn ? record : nullptr,
                                                     &sides[1]);
            sched::Request request;
            request.lane = lane;
            request.priority = priority;
            request.flags = flags;
            request.endpoint = endpoint;
            request.arg = arg;
            request.coalesceKey = key;
            request.ttlMs = ttl;
            request.deadlineMs = deadline;
            request.fn = withFn ? record : nullptr;
            request.ctx = &sides[2];
            const bool c = sched::enqueue(host, request, now);
            if (a != b || c != b) fail(seed, step, "enqueue result");
            break;
        }
        case 3: {
            const size_t max = rng.below(6);
            const size_t expected = ref_net_scheduler_pump(&ref, now, max);
            if (haus_net_scheduler_pump(&impl, now, max) != expected ||
                sched::pump(host, now, max) != expected)
                fail(seed, step, "pump result");
            break;
        }
        case 4: {
            const bool wan = rng.below(2) == 0;
            haus_net_scheduler_set_wan(&impl, wan);
            ref_net_scheduler_set_wan(&ref, wan);
            host.wan_online = wan ? 1U : 0U;
            break;
        }
        case 5: {
            const auto level = static_cast<haus_degrade_level_t>(rng.below(3));
            haus_net_scheduler_set_degrade(&impl, level);
            ref_net_scheduler_set_degrade(&ref, level);
            host.degrade_level = level;
            break;
        }
        case 6: {
            const bool critical = rng.below(4) == 0;
            const bool push = rng.below(3) == 0;
            const bool expected = ref_poll_register(&ref, endpoint, lane, critical, push, now);
            if (haus_poll_register(&impl, endpoint, lane, critical, push, now) != expected ||
                sched::registerPoll(host, endpoint, lane, critical, push, now) != expected)
                fail(seed, step, "poll register");
            break;
        }
        case 7:
            haus_poll_notify_command(&impl, endpoint, now);
            ref_poll_notify_command(&ref, endpoint, now);
            sched::notifyCommand(host, endpoint, now);
            break;
        case 8:
            haus_poll_notify_ui(&impl, endpoint, now);
            ref_poll_notify_ui(&ref, endpoint, now);
            sched::notifyUi(host, endpoint, now);
            break;
        case 9: {
            const bool push = rng.below(2) == 0;
            haus_poll_set_push_health(&impl, endpoint, push);
            ref_poll_set_push_health(&ref, endpoint, push);
            sched::setPushHealth(host, endpoint, push);
            break;
        }
        case 10: {
            const bool ok = rng.below(3) != 0;
            const bool changed = rng.below(2) == 0;
            const uint32_t expected = ref_poll_record_result(&ref, endpoint, now, ok, changed);
            if (haus_poll_record_result(&impl, endpoint, now, ok, changed) != expected ||
                sched::recordResult(host, endpoint, now, ok, changed) != expected)
                fail(seed, step, "poll result");
            break;
        }
        default: {
            std::array<uint32_t, HAUS_POLL_TARGET_CAP> a{};
            std::array<uint32_t, HAUS_POLL_TARGET_CAP> b{};
            std::array<uint32_t, HAUS_POLL_TARGET_CAP> c{};
            const size_t max = rng.below(HAUS_POLL_TARGET_CAP + 1);
            const size_t n = haus_poll_collect_due(&impl, now, a.data(), max);
            const size_t m = sched::collectDue(host, now, std::span<uint32_t>(c.data(), max));
            if (n != ref_poll_collect_due(&ref, now, b.data(), max) || m != n || a != b || c != b)
                fail(seed, step, "collect due");
        }
        }
        if (!sameState(impl, ref)) fail(seed, step, "state");
        if (!sameState(host, ref)) fail(seed, step, "host profile state");
        for (const int side : {0, 2}) {
            if (calls[side].size() != calls[1].size()) fail(seed, step, "callback count");
            for (size_t i = 0; i < calls[1].size(); ++i)
                if (calls[side][i].endpoint != calls[1][i].endpoint || calls[side][i].arg != calls[1][i].arg)
                    fail(seed, step, "callback order");
        }
    }
}

} // namespace

int main() {
    // Null and boundary inputs keep the C behaviour.
    haus_net_scheduler_init(nullptr);
    if (haus_net_scheduler_pump(nullptr, 0, 1) != 0 || haus_poll_record_result(nullptr, 1, 0, true, false) != 30000U ||
        haus_poll_collect_due(nullptr, 0, nullptr, 1) != 0)
        fail(0, -1, "null handling");
    unsigned long long total = 0;
    for (uint64_t seed = 1; seed <= 400; ++seed) {
        run(seed * 0x9E3779B97F4A7C15ULL, 2000);
        total += 2000;
    }
    // Host profile at a capacity no embedded build has: bounded, never grows, still schedules.
    sched::Host large(sched::Capacity{.tasks = 4096, .polls = 2048});
    uint32_t admitted = 0;
    uint32_t registered = 0;
    for (uint32_t i = 0; i < 5000; ++i) {
        sched::Request request;
        request.endpoint = i;
        request.priority = static_cast<uint8_t>(1 + i % 8);
        request.fn = record;
        request.ctx = &sides[2];
        admitted += sched::enqueue(large, request, 1) ? 1U : 0U;
        registered += sched::registerPoll(large, i + 1, HAUS_LANE_LAN, false, false, 1) ? 1U : 0U;
    }
    std::vector<uint32_t> due(4096);
    // Every attempt on a full table is shed or evicts; evictions keep the table full.
    if (large.tasks.size() != 4096 || large.polls.size() != 2048 || large.enqueued != admitted ||
        admitted <= 4096 || large.shed_backpressure != 5000 - 4096 || registered != 2048 ||
        sched::collectDue(large, 1, due) != 2048 || sched::pump(large, 2, 100000) != 4096 ||
        large.executed != 4096)
        fail(0, -2, "host profile capacity");
    std::printf("scheduler differential passed: %llu operations, 400 seeds, C++23 ABI == host profile == C11 "
                "(tasks=%u polls=%u)\n",
                total, static_cast<unsigned>(HAUS_SCHED_TASK_CAP), static_cast<unsigned>(HAUS_POLL_TARGET_CAP));
    return 0;
}
