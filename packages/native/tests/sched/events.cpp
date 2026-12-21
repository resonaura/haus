/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Focused Wave 2E.1 verification: immediate event-driven automation dispatch via indexed lookup
 * and Wave 2D async scheduler, unchanged/irrelevant suppression, slow-device isolation, bounded
 * 16-entry event queue overflow accounting & reconciliation, stale/duplicate & re-entrancy guards,
 * and preservation of existing scheduled/timer automations.
 */

#include "haus/runtime/hub.h"
#include "haus/sched/runner.hpp"

#include <algorithm>
#include <arpa/inet.h>
#include <atomic>
#include <cassert>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

using Steady = std::chrono::steady_clock;

std::uint64_t monoMs() {
    return static_cast<std::uint64_t>(
        std::chrono::duration_cast<std::chrono::milliseconds>(Steady::now().time_since_epoch()).count());
}

struct MockShelly {
    int listenFd = -1;
    std::uint16_t port = 0U;
    std::atomic<bool> stop{false};
    std::atomic<bool> stateOn{false};
    std::atomic<std::uint32_t> delayMs{0U};
    std::atomic<std::uint32_t> cmdCount{0U};
    std::atomic<std::uint32_t> pollCount{0U};
    std::thread th;

    void start(std::uint32_t delay = 0U, bool initOn = false) {
        delayMs.store(delay);
        stateOn.store(initOn);
        listenFd = ::socket(AF_INET, SOCK_STREAM, 0);
        assert(listenFd >= 0);
        int one = 1;
        ::setsockopt(listenFd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        assert(::bind(listenFd, reinterpret_cast<sockaddr *>(&sin), sizeof sin) == 0);
        socklen_t len = sizeof sin;
        assert(::getsockname(listenFd, reinterpret_cast<sockaddr *>(&sin), &len) == 0);
        port = ntohs(sin.sin_port);
        assert(::listen(listenFd, 32) == 0);
        th = std::thread([this] { serve(); });
    }

    void serve() {
        while (!stop.load(std::memory_order_acquire)) {
            pollfd pfd{listenFd, POLLIN, 0};
            if (::poll(&pfd, 1, 10) <= 0) continue;
            const int c = ::accept(listenFd, nullptr, nullptr);
            if (c < 0) continue;
            char req[1024]{};
            const ssize_t n = ::recv(c, req, sizeof req - 1U, 0);
            if (n > 0) {
                const std::string r(req, static_cast<std::size_t>(n));
                const std::uint32_t d = delayMs.load();
                if (d > 0U) std::this_thread::sleep_for(std::chrono::milliseconds(d));
                if (r.find("turn=on") != std::string::npos) {
                    stateOn.store(true);
                    cmdCount.fetch_add(1U);
                } else if (r.find("turn=off") != std::string::npos) {
                    stateOn.store(false);
                    cmdCount.fetch_add(1U);
                } else {
                    pollCount.fetch_add(1U);
                }
                const std::string body = std::string("{\"ison\":") + (stateOn.load() ? "true" : "false") + "}";
                const std::string rsp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                        std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
                (void)::send(c, rsp.data(), rsp.size(), 0);
            }
            ::close(c);
        }
    }

    void shutdown() {
        stop.store(true, std::memory_order_release);
        if (th.joinable()) th.join();
        if (listenFd >= 0) {
            ::close(listenFd);
            listenFd = -1;
        }
    }
};

struct MockMatterPort {
    std::atomic<bool> on{false};
    std::atomic<std::uint32_t> readCount{0U};
    std::atomic<std::uint32_t> writeCount{0U};

    haus_matter_port_t port() {
        return {this,
                [](void *) -> bool { return true; },
                nullptr,
                [](void *c, uint64_t, uint16_t, bool v) -> bool {
                    auto &m = *static_cast<MockMatterPort *>(c);
                    m.on.store(v);
                    m.writeCount.fetch_add(1U);
                    return true;
                },
                [](void *c, uint64_t, uint16_t, bool *out) -> bool {
                    auto &m = *static_cast<MockMatterPort *>(c);
                    m.readCount.fetch_add(1U);
                    *out = m.on.load();
                    return true;
                },
                nullptr,
                nullptr,
                nullptr,
                nullptr,
                nullptr,
                nullptr,
                nullptr,
                nullptr,
                nullptr};
    }
};

haus_net_addr_t loopbackAddr(std::uint16_t port) {
    haus_net_addr_t a{};
    a.family = HAUS_ADDR_IPV4;
    a.port = port;
    a.bytes[0] = 127U;
    a.bytes[3] = 1U;
    return a;
}

std::uint32_t addShelly(haus_hub_t &h, const char *name, const char *sid, std::uint16_t port, std::uint64_t nowMs) {
    haus_hub_device_spec_t sp{};
    sp.proto = HAUS_PROTO_SHELLY_GEN1;
    sp.addr = loopbackAddr(port);
    sp.name = name;
    sp.stable_id = sid;
    std::uint32_t id = 0U;
    assert(haus_hub_device_add(&h, &sp, nowMs, &id, nullptr) == HAUS_ADMIT_OK);
    return id;
}

std::uint32_t addMatter(haus_hub_t &h, const char *name, const char *sid, std::uint64_t nodeId, std::uint64_t nowMs) {
    haus_hub_device_spec_t sp{};
    sp.proto = HAUS_PROTO_MATTER_WIFI;
    sp.addr = loopbackAddr(5540U);
    sp.name = name;
    sp.stable_id = sid;
    sp.channel = 1U;
    sp.matter_node_id = nodeId;
    std::uint32_t id = 0U;
    assert(haus_hub_device_add(&h, &sp, nowMs, &id, nullptr) == HAUS_ADMIT_OK);
    return id;
}

haus_rule_t makeStateRule(std::uint32_t ruleId, std::uint32_t trigEp, std::uint16_t prop, std::int32_t toVal,
                          std::uint32_t targetEp, std::int32_t cmdArg) {
    haus_rule_t r{};
    r.rule_id = ruleId;
    r.enabled = 1U;
    r.mode = HAUS_MODE_SINGLE;
    r.trigger_count = 1U;
    r.triggers[0].kind = HAUS_TRIG_STATE;
    r.triggers[0].u.state.endpoint_id = trigEp;
    r.triggers[0].u.state.property_id = prop;
    r.triggers[0].u.state.flags = HAUS_TRIG_FLAG_MATCH_TO;
    r.triggers[0].u.state.to_value = toVal;
    r.step_count = 1U;
    r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    r.steps[0].u.cmd.endpoint_id = targetEp;
    r.steps[0].u.cmd.command_id = HAUS_CMD_SET_ON_OFF;
    r.steps[0].u.cmd.idempotent = 1U;
    r.steps[0].u.cmd.arg_i32 = cmdArg;
    return r;
}

struct LiveHook {
    haus_hub_t *hub = nullptr;
    std::uint32_t reenterDevId = 0U;
    std::uint64_t reenterTs = 0U;
    std::atomic<std::uint32_t> autoRuns{0U};
    std::atomic<bool> reenterOnce{false};
};

void onLiveCb(void *ctx, haus_live_event_kind_t kind, uint32_t entityId, const char *) {
    auto *lh = static_cast<LiveHook *>(ctx);
    if (lh == nullptr) return;
    if (kind == HAUS_LIVE_AUTOMATION_RUN) lh->autoRuns.fetch_add(1U);
    if (kind == HAUS_LIVE_STATE_DELTA && entityId == lh->reenterDevId && lh->reenterOnce.exchange(false)) {
        // Trigger a re-entrant state report inside live callback: must be deferred, NEVER recurse!
        (void)haus_hub_report_state(lh->hub, lh->reenterDevId, HAUS_PROP_LEVEL, 77, 2U, lh->reenterTs, lh->reenterTs);
    }
}

} // namespace

int main() {
    MockShelly fastDev, slowDev, auxDev;
    fastDev.start(0U, false);
    slowDev.start(260U, false);
    auxDev.start(0U, false);
    MockMatterPort matterPort;

    auto *hub = new haus_hub_t{};
    LiveHook hook{hub, 0U, 0U, 0U, false};
    haus_hub_config_t cfg{};
    cfg.trust_domain = HAUS_DOMAIN_DEV;
    cfg.allow_loopback = true;
    cfg.matter = matterPort.port();
    cfg.on_live = onLiveCb;
    cfg.live_ctx = &hook;
    const std::uint64_t t0 = monoMs();
    assert(haus_hub_boot(hub, &cfg, t0));

    std::mutex mu;
    haus::sched::HostRunner runner(*hub, mu, HAUS_EXEC_DEFAULT_WORKERS);
    runner.start();

    std::uint32_t sensorA = 0U, sensorB = 0U, fastId = 0U, slowId = 0U, auxId = 0U, matterId = 0U;
    {
        std::lock_guard<std::mutex> lk(mu);
        sensorA = addShelly(*hub, "Motion A", "ev-sens-a", auxDev.port, t0);
        sensorB = addShelly(*hub, "Motion B", "ev-sens-b", auxDev.port, t0);
        fastId = addShelly(*hub, "Fast Light", "ev-fast", fastDev.port, t0);
        slowId = addShelly(*hub, "Slow Light", "ev-slow", slowDev.port, t0);
        auxId = addShelly(*hub, "Aux Light", "ev-aux", auxDev.port, t0);
        matterId = addMatter(*hub, "Matter Sensor", "ev-matter", 7701ULL, t0);
        hook.reenterDevId = sensorA;

        // Register FULL 96 rules on WROOM compact profile (1..94 on unrelated ids/props, plus active test rules).
        const auto rFast = makeStateRule(1U, sensorA, HAUS_PROP_ON_OFF, 1, fastId, 1);
        const auto rSlow = makeStateRule(2U, sensorB, HAUS_PROP_ON_OFF, 1, slowId, 1);
        const auto rMatter = makeStateRule(3U, matterId, HAUS_PROP_ON_OFF, 1, auxId, 1);
        assert(haus_hub_rule_upsert(hub, &rFast));
        assert(haus_hub_rule_upsert(hub, &rSlow));
        assert(haus_hub_rule_upsert(hub, &rMatter));

        // Time-triggered rule (rule 4) + delayed rule (rule 5) to verify timer/scheduled behavior is preserved.
        haus_rule_t rTime{};
        rTime.rule_id = 4U;
        rTime.enabled = 1U;
        rTime.mode = HAUS_MODE_SINGLE;
        rTime.trigger_count = 1U;
        rTime.triggers[0].kind = HAUS_TRIG_TIME;
        rTime.triggers[0].u.time.hour = 9U;
        rTime.triggers[0].u.time.minute = 15U;
        rTime.triggers[0].u.time.weekdays_mask = 0x7fU;
        rTime.step_count = 1U;
        rTime.steps[0].kind = HAUS_STEP_DEVICE_CMD;
        rTime.steps[0].u.cmd = {auxId, HAUS_CMD_SET_ON_OFF, 1U, 1};
        assert(haus_hub_rule_upsert(hub, &rTime));

        haus_rule_t rDelay{};
        rDelay.rule_id = 5U;
        rDelay.enabled = 1U;
        rDelay.mode = HAUS_MODE_SINGLE;
        rDelay.trigger_count = 1U;
        rDelay.triggers[0].kind = HAUS_TRIG_STATE;
        rDelay.triggers[0].u.state = {sensorA, HAUS_PROP_LEVEL, HAUS_TRIG_FLAG_MATCH_TO, 0, 50};
        rDelay.step_count = 2U;
        rDelay.steps[0].kind = HAUS_STEP_DELAY;
        rDelay.steps[0].u.delay_ms = 50U;
        rDelay.steps[1].kind = HAUS_STEP_DEVICE_CMD;
        rDelay.steps[1].u.cmd = {auxId, HAUS_CMD_SET_ON_OFF, 1U, 0};
        assert(haus_hub_rule_upsert(hub, &rDelay));

        // Fill remaining up to HAUS_MAX_RULES (96 on WROOM) with unrelated state rules to prove indexed lookup.
        for (std::uint32_t rid = 6U; rid <= HAUS_MAX_RULES; ++rid) {
            const auto r = makeStateRule(rid, 9000U + rid, HAUS_PROP_ON_OFF, 1, auxId, 1);
            assert(haus_hub_rule_upsert(hub, &r));
        }
        assert(haus_auto_active_rule_count(&hub->automations) == HAUS_MAX_RULES);

        // Seed baseline reported state (off) for sensors; baseline setup does not trigger rules.
        assert(haus_hub_report_state(hub, sensorA, HAUS_PROP_ON_OFF, 0, 2U, t0, t0));
        assert(haus_hub_report_state(hub, sensorB, HAUS_PROP_ON_OFF, 0, 2U, t0, t0));
        assert(haus_hub_report_matter_on_off(hub, 7701ULL, 1U, false, t0));
    }

    // 1. Unchanged report & irrelevant property report must NOT trigger any rule (0 rules evaluated!).
    {
        std::lock_guard<std::mutex> lk(mu);
        const std::uint64_t now = monoMs();
        assert(!haus_hub_report_state(hub, sensorA, HAUS_PROP_ON_OFF, 0, 2U, now + 1U, now + 1U));
        haus_event_stats_t st{};
        assert(haus_hub_event_stats(hub, &st));
        assert(st.skipped_unchanged >= 1U && st.triggers_fired == 0U);

        // Irrelevant property change on sensorA (POWER_W has no rules) -> indexed lookup evaluates 0 of 96 rules!
        assert(haus_hub_report_state(hub, sensorA, HAUS_PROP_POWER_W, 12, 2U, now + 2U, now + 2U));
        assert(haus_hub_event_stats(hub, &st));
        assert(st.rules_evaluated == 0U && st.triggers_fired == 0U);
    }

    // 2. Immediate event-driven trigger dispatch WITHOUT calling haus_hub_tick() + measure admission latency.
    std::vector<double> admitUs;
    admitUs.reserve(20U);
    for (int i = 0; i < 20; ++i) {
        const std::uint64_t ts = monoMs() + 10U + static_cast<std::uint64_t>(i * 2);
        {
            std::lock_guard<std::mutex> lk(mu);
            (void)haus_hub_report_state(hub, sensorA, HAUS_PROP_ON_OFF, 0, 2U, ts, ts);
        }
        const auto evStart = Steady::now();
        {
            std::lock_guard<std::mutex> lk(mu);
            const std::uint32_t beforeAdmit = hub->event_stats.actions_admitted;
            assert(haus_hub_report_state(hub, sensorA, HAUS_PROP_ON_OFF, 1, 2U, ts + 1U, ts + 1U));
            assert(hub->event_stats.actions_admitted == beforeAdmit + 1U);
        }
        const double us =
            std::chrono::duration<double, std::micro>(Steady::now() - evStart).count();
        admitUs.push_back(us);
        assert(runner.waitIdle(1000U));
    }
    assert(fastDev.cmdCount.load() == 20U);
    {
        std::lock_guard<std::mutex> lk(mu);
        haus_event_stats_t st{};
        assert(haus_hub_event_stats(hub, &st));
        // Across 20 real transitions + 20 off resets = 40 transitions on (sensorA, ON_OFF): ONLY 1 matching rule/transition!
        assert(st.rules_evaluated <= 40U);
        assert(st.triggers_fired == 20U);
        assert(st.actions_admitted == 20U);
    }

    // 3. Slow-device isolation through Wave 2D async scheduler (NO tick called!).
    {
        const std::uint64_t ts = monoMs() + 100U;
        {
            std::lock_guard<std::mutex> lk(mu);
            (void)haus_hub_report_state(hub, sensorA, HAUS_PROP_ON_OFF, 0, 2U, ts, ts);
            (void)haus_hub_report_state(hub, sensorB, HAUS_PROP_ON_OFF, 0, 2U, ts, ts);
        }
        const std::uint32_t fastBefore = fastDev.cmdCount.load();
        const std::uint32_t slowBefore = slowDev.cmdCount.load();
        // Push slow-device trigger via bounded async event queue, then immediately push fast-device trigger.
        assert(runner.pushStateEvent({HAUS_STATE_EV_DEVICE, 2U, HAUS_PROP_ON_OFF, sensorB, 0U, 1, ts + 1U}));
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        const auto fastT0 = Steady::now();
        assert(runner.pushStateEvent({HAUS_STATE_EV_DEVICE, 2U, HAUS_PROP_ON_OFF, sensorA, 0U, 1, ts + 2U}));
        while (fastDev.cmdCount.load() == fastBefore) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
            const double elapsedMs = std::chrono::duration<double, std::milli>(Steady::now() - fastT0).count();
            assert(elapsedMs < 150.0);
        }
        const double fastMs = std::chrono::duration<double, std::milli>(Steady::now() - fastT0).count();
        assert(fastMs < 120.0); // Fast automation finished well before 260 ms slow device!
        assert(runner.waitIdle(2000U));
        assert(slowDev.cmdCount.load() == slowBefore + 1U);
    }

    // 4. Stale timestamp rejection & re-entrancy deferral guard.
    {
        std::lock_guard<std::mutex> lk(mu);
        const std::uint64_t ts = monoMs() + 200U;
        assert(haus_hub_report_state(hub, sensorA, HAUS_PROP_ON_OFF, 0, 2U, ts, ts));
        const std::uint32_t firedBefore = hub->event_stats.triggers_fired;
        const std::uint32_t staleBefore = hub->event_stats.rejected_stale;
        // Out-of-order stale report (ts - 50 < ts): MUST reject without corrupting last_on_off or triggering rule!
        assert(!haus_hub_report_state(hub, sensorA, HAUS_PROP_ON_OFF, 1, 2U, ts - 50U, ts + 1U));
        assert(hub->event_stats.rejected_stale == staleBefore + 1U);
        assert(hub->event_stats.triggers_fired == firedBefore);

        // Re-entrant state report inside live callback must be deferred iteratively, never recurse.
        hook.reenterTs = ts + 6U;
        hook.reenterOnce.store(true);
        assert(haus_hub_report_state(hub, sensorA, HAUS_PROP_LEVEL, 10, 2U, ts + 5U, ts + 5U));
        assert(hub->event_stats.recursion_deferred >= 1U);
        // Verify deferred level=77 was processed iteratively right after outer applyState returned.
        const auto *slot = haus_state_find_or_alloc(&hub->state, sensorA);
        assert(slot != nullptr && slot->reported[HAUS_PROP_LEVEL] == 77);
    }

    // 5. Bounded 16-entry event queue saturation, explicit overflow accounting & reconciliation recovery.
    runner.stop(); // Pause workers to deterministically saturate the 16-entry ingress queue!
    {
        std::lock_guard<std::mutex> lk(mu);
        const std::uint64_t ts = monoMs() + 400U;
        std::uint32_t acceptedEv = 0U, overflowEv = 0U;
        for (std::uint32_t i = 0U; i < 24U; ++i) {
            const haus_state_event_t ev{HAUS_STATE_EV_DEVICE, 2U, HAUS_PROP_POWER_W, sensorA, 0U,
                                        static_cast<std::int32_t>(100 + i), ts + i};
            if (haus_hub_enqueue_state_event(hub, &ev)) ++acceptedEv;
            else ++overflowEv;
        }
        assert(acceptedEv == HAUS_EVENT_QUEUE_CAP && overflowEv == 8U);
        assert(hub->event_stats.queue_overflows == 8U);
        assert(hub->event_stats.high_water == HAUS_EVENT_QUEUE_CAP);

        const std::uint32_t pollsBefore = hub->event_stats.overflow_reconciles;
        const std::uint32_t drained = haus_hub_drain_events(hub, ts + 30U);
        assert(drained == HAUS_EVENT_QUEUE_CAP);
        assert(hub->event_stats.overflow_reconciles == pollsBefore + 1U);

        // Also verify external Matter FreeRTOS queue overflow accounting + Matter reconcile scheduling.
        matterPort.on.store(true);
        haus_hub_note_event_overflow(hub, 3U, 0U, true, ts + 31U);
        assert(hub->event_stats.queue_overflows == 11U);
        assert(hub->event_stats.overflow_reconciles >= pollsBefore + 2U);

        // Verify HAUS_DIAG_EVENT_OVERFLOW recorded in diagnostics ring.
        bool sawDiag = false;
        for (std::uint32_t i = 0U; i < hub->diag.count; ++i) {
            haus_diag_entry_t de{};
            if (haus_diag_get_oldest(&hub->diag, i, &de) && de.subsystem == HAUS_DIAG_SUBSYS_AUTO &&
                de.code == HAUS_DIAG_EVENT_OVERFLOW) {
                sawDiag = true;
            }
        }
        assert(sawDiag);
    }
    // Restart workers: reconcile polls execute unlocked and converge Matter state (off -> on triggers rule 3!).
    const std::uint32_t auxBeforeReconcile = auxDev.cmdCount.load();
    runner.start();
    assert(runner.waitIdle(2000U));
    assert(matterPort.readCount.load() >= 1U);
    assert(auxDev.cmdCount.load() == auxBeforeReconcile + 1U);

    // 6. Existing scheduled/time-triggered & delayed automation behavior preserved via periodic tick.
    {
        std::lock_guard<std::mutex> lk(mu);
        const std::uint64_t ts = monoMs() + 600U;
        // Set trusted UTC wall clock to 2026-12-16 09:15:00 UTC -> triggers rule 4 on tick!
        const std::int64_t utc0915 = 1797412500LL;
        (void)haus_clock_advance_mono(&hub->clock, ts);
        assert(haus_clock_sync_wall(&hub->clock, utc0915));
        const std::uint32_t runs = haus_hub_tick_enqueue(hub, ts + 10U, 0U);
        assert(runs >= 1U);

        // Trigger delayed rule 5 (level -> 50, delay 50 ms, then auxId off).
        assert(haus_hub_report_state(hub, sensorA, HAUS_PROP_LEVEL, 50, 2U, ts + 20U, ts + 20U));
        assert(haus_hub_tick_enqueue(hub, ts + 80U, 0U) >= 1U);
        assert(haus_exec_verify_accounting(hub->exec));
    }
    assert(runner.waitIdle(2000U));

    std::sort(admitUs.begin(), admitUs.end());
    const double p50Us = admitUs[admitUs.size() / 2U];
    const double p99Us = admitUs[admitUs.size() - 1U];
    std::printf(
        "hub-events PASS (rules=%u admit_p50=%.1fus admit_p99=%.1fus triggers=%u overflows=%u reconciles=%u "
        "deferred=%u accounting_ok=1)\n",
        static_cast<unsigned>(HAUS_MAX_RULES), p50Us, p99Us, static_cast<unsigned>(hub->event_stats.triggers_fired),
        static_cast<unsigned>(hub->event_stats.queue_overflows),
        static_cast<unsigned>(hub->event_stats.overflow_reconciles),
        static_cast<unsigned>(hub->event_stats.recursion_deferred));

    runner.stop();
    haus_hub_shutdown(hub);
    delete hub;
    fastDev.shutdown();
    slowDev.shutdown();
    auxDev.shutdown();
    return 0;
}
