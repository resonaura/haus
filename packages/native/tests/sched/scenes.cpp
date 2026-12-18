/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#include "haus/api/scenes.hpp"
#include "haus/runtime/io.hpp"

#include <algorithm>
#include <array>
#include <cassert>
#include <chrono>
#include <cstdio>
#include <memory>
#include <vector>

namespace {
using namespace haus::hub_detail;
using Clock = std::chrono::steady_clock;
using Ms = std::uint64_t;

struct Samples {
    std::vector<double> data;
    void show(const char *name) {
        if (data.empty()) return;
        std::sort(data.begin(), data.end());
        auto q = [&](unsigned p) { return data[(p * data.size() + 999) / 1000 - 1]; };
        std::printf(" %s(n=%zu)=%.2f/%.2f/%.2f", name, data.size(), q(500), q(950), q(990));
        if (data.size() >= 1000) std::printf("/%.2f", q(999));
    }
};

Clock::time_point evaluated, admitted;
bool readCondition(void *, std::uint32_t, std::uint16_t, std::int32_t *v) {
    evaluated = Clock::now();
    *v = 1;
    admitted = {};
    return true;
}
void wake(void *) { if (admitted == Clock::time_point{}) admitted = Clock::now(); }

struct Fixture {
    std::unique_ptr<haus_hub_t> storage = std::make_unique<haus_hub_t>();
    haus_hub_t &h = *storage;
    Fixture() {
        haus_hub_config_t cfg{};
        cfg.allow_loopback = true;
        cfg.on_exec_wake = wake;
        assert(haus_hub_boot(&h, &cfg, 1));
        h.automations.ports.read_state = readCondition;
        for (unsigned i = 1; i <= 12; ++i) {
            char name[16];
            std::snprintf(name, sizeof(name), "sim-%u", i);
            haus_hub_device_spec_t sp{};
            sp.device_id = i;
            sp.name = sp.stable_id = name;
            sp.proto = HAUS_PROTO_WLED_HTTP;
            sp.addr = haus_addr_ipv4(127, 0, 0, 1, 4000 + i);
            assert(haus_hub_device_add(&h, &sp, 1, nullptr, nullptr) == HAUS_ADMIT_OK);
            (void)haus_hub_report_state(&h, i, 0, 0, 1, 1, 1);
        }
    }
    ~Fixture() { assert(haus_exec_verify_accounting(h.exec)); haus_hub_shutdown(&h); }
    void rule(unsigned id, unsigned source, unsigned scene) {
        haus_rule_t r{};
        r.rule_id = id;
        r.enabled = 1;
        r.mode = HAUS_MODE_SINGLE;
        r.trigger_count = r.cond_count = r.step_count = 1;
        r.triggers[0].kind = HAUS_TRIG_STATE;
        r.triggers[0].u.state = {source, 0, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
        r.conditions[0].kind = HAUS_COND_STATE;
        r.conditions[0].u.state = {0, HAUS_OP_EQ, source, 1};
        r.steps[0].kind = HAUS_STEP_SCENE;
        r.steps[0].u.scene_id = scene;
        assert(haus_hub_rule_upsert(&h, &r));
    }
    void scene(unsigned id, unsigned first, unsigned n) {
        haus_scene_t s{};
        s.scene_id = id;
        for (unsigned i = 0; i < n; ++i) s.actions[s.action_count++] = {first + i, HAUS_CMD_SET_ON_OFF, 1, 1};
        assert(haus_hub_scene_upsert(&h, &s));
    }
    haus_exec_dispatch_t claim(Ms now) {
        haus_exec_dispatch_t j{};
        haus_hub_io_target_t t{};
        if (haus_hub_exec_claim(&h, now, &j, &t)) haus_hub_exec_zeroize_target(&t);
        return j;
    }
    void finish(haus_exec_dispatch_t j, Ms now, haus_io_outcome_t out) {
        haus_hub_io_result_t res{};
        res.outcome = out;
        assert(haus_hub_exec_commit(&h, &j, &res, now));
    }
};

void directed() {
    Fixture f;
    auto &h = f.h;
    haus_scene_t s{};
    s.scene_id = 77;
    s.action_count = 4;
    s.actions[0] = {1, HAUS_CMD_SET_ON_OFF, 1, 1};
    s.actions[1] = {99, HAUS_CMD_SET_ON_OFF, 1, 1};
    s.actions[2] = {1, HAUS_CMD_SET_LEVEL, 1, 125};
    s.actions[3] = {2, HAUS_CMD_TOGGLE, 0, 0};
    assert(haus_hub_scene_upsert(&h, &s));
    f.rule(8, 9, 77);
    f.rule(10, 9, 77);
    assert(haus_hub_report_state(&h, 9, 0, 1, 2, 100, 100));
    assert(!haus_hub_report_state(&h, 9, 0, 1, 2, 101, 101));
    assert(!haus_hub_report_state(&h, 9, 0, 0, 2, 90, 102));
    assert(h.event_stats.actions_admitted == 6 && h.event_stats.actions_rejected == 2);
    auto &runs = h.scene_runtime->runs;
    assert(runs[0].rule == 8 && runs[1].rule == 10 && runs[0].cause == runs[1].cause);
    assert(runs[0].id != runs[1].id && runs[0].scene == 77 && runs[0].admitted == 3);
    assert(runs[0].members[1].reason == HAUS_ACT_REASON_DEVICE_NOT_FOUND);
    auto a = f.claim(102), b = f.claim(102);
    assert(a.device_id == 1 && b.device_id == 2 && b.scene_id == 77);
    f.finish(b, 103, HAUS_IO_TIMEOUT_AMBIGUOUS);
    assert(runs[0].members[3].state == HAUS_ACT_UNKNOWN && h.exec->stats.retries == 0);
    f.finish(a, 104, HAUS_IO_ACK);
    (void)haus_hub_report_state(&h, 1, HAUS_PROP_POWER_W, 20, 2, 105, 105);
    assert(runs[0].members[0].state == HAUS_ACT_ACKNOWLEDGED);
    (void)haus_hub_report_state(&h, 1, HAUS_PROP_ON_OFF, 1, 2, 106, 106);
    assert(runs[0].members[0].state == HAUS_ACT_CONFIRMED);
    assert(haus_exec_cancel(h.exec, runs[0].members[2].id, 107, nullptr));
    assert(!runs[0].pending && runs[0].members[2].state == HAUS_ACT_CANCELLED);
    assert(haus_exec_expire_sweep(h.exec, 11000) >= 3 && !runs[1].pending);
    haus_hub_io_result_t late{}; assert(!haus_hub_exec_commit(&h, &b, &late, 11002));
}

void cycles() {
    Fixture f;
    for (unsigned i = 1; i <= 10; ++i) {
        f.scene(i, i + 1, 1);
        f.rule(i, i, i);
    }
    assert(haus_hub_report_state(&f.h, 1, 0, 1, 2, 100, 100));
    for (unsigned i = 1; i <= HAUS_MAX_CASCADE_DEPTH; ++i) {
        auto j = f.claim(100 + i);
        assert(j.scene_id == i);
        f.finish(j, 100 + i, HAUS_IO_ACK);
        assert(haus_hub_report_state(&f.h, i + 1, 0, 1, 2, 100 + i, 100 + i));
    }
    assert(!f.h.exec->stats.outstanding);
    haus_history_record_t rec{};
    assert(haus_auto_history_latest(&f.h.automations, 0, &rec) && rec.status == HAUS_RUN_LOOP_LIMIT);
    Fixture g;
    g.scene(1, 2, 1);
    g.rule(1, 1, 1);
    g.scene(2, 1, 1);
    g.rule(2, 2, 2);
    (void)haus_hub_report_state(&g.h, 1, 0, 1, 2, 10, 10);
    (void)haus_hub_report_state(&g.h, 1, 0, 0, 2, 11, 11);
    g.finish(g.claim(12), 13, HAUS_IO_ACK);
    (void)haus_hub_report_state(&g.h, 2, 0, 1, 2, 14, 14);
    g.finish(g.claim(15), 16, HAUS_IO_ACK);
    (void)haus_hub_report_state(&g.h, 1, 0, 1, 2, 17, 17);
    assert(!g.h.exec->stats.outstanding && g.h.exec->stats.accepted == 2);
}

// Event-driven virtual clock over the actual hub admission, scheduler, polling and commit paths.
// Every activation also injects a manual command and a poll. One in four is device-triggered.
bool simulate(unsigned rate, bool faults) {
    Fixture f;
    auto &h = f.h;
    f.scene(1, 1, 6);
    f.scene(2, 4, 6);
    f.rule(1, 12, 1);
    struct Worker { haus_exec_dispatch_t job{}; Ms end{}; unsigned latency{}; };
    Worker workers[HAUS_EXEC_DEFAULT_WORKERS]{};
    Samples eval, enqueue, first, last, interactive, completion, protocol;
    struct Batch { unsigned expected{}, started{}; };
    constexpr unsigned count = 4096;
    std::vector<Batch> batches(count);
    Ms now = 100, next = now;
    unsigned sent = 0, lost = 0, polls = 0, manual = 0, blocked = 0;
    auto &stats = h.exec->stats;
    auto batch = [&](Ms t) { return static_cast<unsigned>(((t - 100) * rate + 999) / 1000); };
    while (sent < count || stats.outstanding) {
        for (auto &w : workers) if (w.end && w.end <= now) {
            if (w.job.priority == HAUS_PRIO_INTERACTIVE) { ++manual; interactive.data.push_back(now - w.job.created_ms); }
            if (w.job.priority == HAUS_PRIO_POLL) ++polls;
            if (w.job.scene_id) {
                completion.data.push_back(now - w.job.created_ms);
                protocol.data.push_back(w.latency);
            }
            haus_hub_io_result_t res{};
            res.rtt_ms = w.latency;
            res.outcome = faults && w.job.device_id == 4 && w.job.op_kind == HAUS_EXEC_OP_COMMAND
                ? HAUS_IO_FAIL_PERMANENT : HAUS_IO_CONFIRMED;
            assert(haus_hub_exec_commit(&h, &w.job, &res, now));
            w = {};
        }
        if (sent < count && now == next) {
            if (faults && (sent == 100 || sent == 110)) {
                auto resources = h.exec->resources;
                resources.network_healthy = sent == 110;
                haus_exec_update_resources(h.exec, &resources, now);
            }
            if (faults && sent > 110) haus_exec_update_resources(h.exec, &h.exec->resources, now);
            const auto before = stats.accepted;
            if (sent % 4 == 0) {
                (void)haus_hub_report_state(&h, 12, 0, 0, 2, now - 1, now - 1);
                auto t = Clock::now();
                assert(haus_hub_report_state(&h, 12, 0, 1, 2, now, now));
                eval.data.push_back(std::chrono::duration<double, std::micro>(evaluated - t).count());
                if (admitted != Clock::time_point{})
                    enqueue.data.push_back(std::chrono::duration<double, std::micro>(admitted - evaluated).count());
            } else {
                haus_hub_scene_enqueue(&h, 1 + sent % 2, 10 + sent % 4, now, nullptr, 0);
            }
            auto &b = batches[sent];
            b.expected = stats.accepted - before;
            lost += 6 - b.expected;
            haus_hub_cmd_req_t cmd{};
            cmd.device_id = 10;
            cmd.command_id = HAUS_CMD_SET_ON_OFF;
            cmd.actor_id = 20;
            cmd.arg_i32 = sent % 2;
            if (haus_hub_action_submit(&h, &cmd, now, nullptr, nullptr) != HAUS_ACT_QUEUED) ++blocked;
            (void)enqueuePollOp(h, 11, HAUS_PRIO_POLL, HAUS_EXEC_OP_POLL, HAUS_ACTOR_SYSTEM_POLL, now);
            ++sent;
            next = 100 + sent * 1000ULL / rate;
        }
        for (auto &w : workers) if (!w.end) {
            w.job = f.claim(now);
            if (!w.job.action_id) break;
            const auto &j = w.job;
            if (j.scene_id) {
                auto &b = batches.at(batch(j.created_ms));
                if (!b.started++) first.data.push_back(now - j.created_ms);
                if (b.started == b.expected) last.data.push_back(now - j.created_ms);
            }
            for (const auto &other : workers) assert(!other.end || other.job.device_id != j.device_id);
            w.latency = j.device_id == 10 ? 8 : j.device_id == 11 ? 15 :
                        faults && j.device_id == 4 ? 950 : 5 + (j.device_id * 17U) % 58;
            w.end = now + w.latency;
        }
        Ms step = sent < count ? next : now + 10001;
        for (auto &w : workers) if (w.end) step = std::min(step, w.end);
        if (!stats.outstanding && sent == count) break;
        assert(step > now && step < next + 30000);
        now = step;
    }
    assert(!stats.outstanding && haus_exec_verify_accounting(h.exec));
    std::printf("\nworkers=%u rate=%u faults=%d missing=%u/%u rejected=%llu/%llu expired=%llu overflow=%u "
                "peak=%u manual=%u blocked=%u polls=%u drain_ms=%llu",
                HAUS_EXEC_DEFAULT_WORKERS, rate, faults, lost, count * 6, (unsigned long long)stats.rejected,
                (unsigned long long)stats.received, (unsigned long long)stats.expired, h.event_stats.queue_overflows,
                stats.peak_queue_depth, manual, blocked, polls, (unsigned long long)(now - (100 + (count-1)*1000ULL/rate)));
    const bool stable = !lost && polls == count && manual == count && !stats.expired && !stats.rejected;
    if (stable || faults) {
        eval.show("eval_us"); enqueue.show("enqueue_us"); first.show("first_ms"); last.show("last_ms");
        protocol.show("protocol_ms"); completion.show("e2e_ms"); interactive.show("manual_ms");
    }
    now += 20000;
    assert(haus_hub_scene_enqueue(&h, 1, 1, now, nullptr, 0) == 6);
    for (unsigned i = 0; i < 6; ++i) {
        auto job = f.claim(++now);
        assert(job.action_id);
        f.finish(job, now, HAUS_IO_CONFIRMED);
    }
    assert(!stats.outstanding);
    if (faults) assert(lost && manual > count * 9 / 10 && polls > count / 8);
    return stable;
}
} // namespace

int main() {
    directed();
    cycles();
    std::printf("arena=%zu p50/p95/p99/p99.9", sizeof(haus_scene_runtime));
    unsigned max = 0;
    for (unsigned rate = 4; rate <= 22; ++rate) {
        if (!simulate(rate, false)) break;
        max = rate;
    }
    assert(max && max < 22);
    assert(!simulate(12, true));
    std::printf("\nscenes PASS max=%u batches/s\n", max);
}
