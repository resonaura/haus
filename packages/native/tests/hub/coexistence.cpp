/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Phase 78 Wave 2G.1 §7 & §8: Mixed Matter + HomeKit Controller Coexistence, Scheduler/Automation
 * Integration, and Integrated Capacity & Performance Benchmarks (compact WROOM & standard profiles).
 * Uses real HostRunner worker threads (zero hub lock held across I/O), real loopback TCP HAP peers,
 * Matter controller simulator, concurrent HAUS clients, live ML-KEM-768 PQ handshakes, and Wi-Fi recovery.
 */

#include "support.hpp"

#include "haus/crypto/pq.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <sys/resource.h>

namespace {

using namespace coex;

uint64_t pct(std::vector<uint64_t> &v, double p) {
    if (v.empty()) return 0ULL;
    std::sort(v.begin(), v.end());
    const size_t idx = std::min<size_t>(v.size() - 1U, static_cast<size_t>(p * static_cast<double>(v.size() - 1U)));
    return v[idx];
}

void testSection7Integration() {
    CoexHub ch;
    ch.start();
    const std::string tok1 = ch.pairClient("cli-1", "Client 1", true);
    (void)ch.pairClient("cli-2", "Client 2", false);

    hapt::Options hopt{};
    hopt.id = "AA:77:00:00:00:01";
    hopt.code = "031-45-154";
    hopt.bridged = 2U;
    hopt.includeCamera = false;
    hapt::Accessory hapBridge(hopt);
    hapBridge.values[{2U, 10U}] = "false";
    hapBridge.values[{2U, 11U}] = "50";
    hapBridge.start(4);

    uint32_t hap1 = 0U, hap2 = 0U;
    {
        std::lock_guard<std::mutex> g(ch.mu);
        const auto cr = callApi(ch.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(hapBridge.port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":2,\"name\":\"Coex HAP\"}",
                                tok1.c_str(), nowMs());
        assert(cr.status == 201U && jsonUInt(cr, "accessoryCount") == 2U);
        hap1 = jsonUInt(cr, "id");
        hap2 = hap1 + 1U;
    }
    const uint32_t m1 = ch.addMatter(5001ULL, "Matter Lamp 1");
    const uint32_t m2 = ch.addMatter(5002ULL, "Matter Lamp 2");
    assert(m1 != 0U && m2 != 0U);

    // 1. Mixed Matter + HomeKit parallel scene
    haus_scene_t sc{};
    sc.scene_id = 10U;
    sc.action_count = 4U;
    sc.actions[0] = {m1, HAUS_CMD_SET_ON_OFF, 1U, 1};
    sc.actions[1] = {hap1, HAUS_CMD_SET_ON_OFF, 1U, 1};
    sc.actions[2] = {m2, HAUS_CMD_SET_ON_OFF, 1U, 1};
    sc.actions[3] = {hap2, HAUS_CMD_SET_ON_OFF, 1U, 1};
    uint64_t aids[4]{};
    {
        std::lock_guard<std::mutex> g(ch.mu);
        assert(haus_hub_scene_upsert(&ch.hub, &sc));
        assert(haus_hub_scene_enqueue(&ch.hub, 10U, 1U, nowMs(), aids, 4U) == 4U);
    }
    for (uint64_t a : aids) {
        haus_action_t act{};
        assert(ch.waitAction(a, act) && (act.state == HAUS_ACT_ACKNOWLEDGED || act.state == HAUS_ACT_CONFIRMED));
    }
    assert((hapBridge.values[{1U, 10U}] == "true") && (hapBridge.values[{2U, 10U}] == "true"));
    assert(hapBridge.verified == 1);

    // 2. Cross-protocol automations: Matter event -> HAP action AND HAP event -> Matter scene
    {
        std::lock_guard<std::mutex> g(ch.mu);
        haus_rule_t r1{};
        r1.rule_id = 101U;
        r1.enabled = true;
        r1.mode = HAUS_MODE_SINGLE;
        r1.trigger_count = 1U;
        r1.triggers[0].kind = HAUS_TRIG_STATE;
        r1.triggers[0].u.state = {m1, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 0};
        r1.step_count = 1U;
        r1.steps[0].kind = HAUS_STEP_DEVICE_CMD;
        r1.steps[0].u.cmd = {hap1, HAUS_CMD_SET_ON_OFF, 1U, 0};
        assert(haus_hub_rule_upsert(&ch.hub, &r1));

        haus_rule_t r2{};
        r2.rule_id = 102U;
        r2.enabled = true;
        r2.mode = HAUS_MODE_SINGLE;
        r2.trigger_count = 1U;
        r2.triggers[0].kind = HAUS_TRIG_STATE;
        r2.triggers[0].u.state = {hap2, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 1, 0};
        r2.step_count = 1U;
        r2.steps[0].kind = HAUS_STEP_SCENE;
        r2.steps[0].u.scene_id = 10U;
        assert(haus_hub_rule_upsert(&ch.hub, &r2));

        const uint64_t tEv = nowMs();
        (void)haus_hub_report_matter_attr(&ch.hub, 5001ULL, 1U, HAUS_PROP_ON_OFF, 1, tEv + 1ULL, tEv + 1ULL);
        assert(haus_hub_report_matter_attr(&ch.hub, 5001ULL, 1U, HAUS_PROP_ON_OFF, 0, tEv + 2ULL, tEv + 2ULL));
        (void)haus_hub_tick_enqueue(&ch.hub, tEv + 2ULL, 0U);
    }
    const uint64_t waitEnd = nowMs() + 2000ULL;
    while (nowMs() < waitEnd && hapBridge.values[{1U, 10U}] != "false")
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    assert((hapBridge.values[{1U, 10U}] == "false"));

    {
        std::lock_guard<std::mutex> g(ch.mu);
        const uint64_t tEv = nowMs();
        (void)haus_hub_report_state(&ch.hub, hap2, HAUS_PROP_ON_OFF, 1, 2U, tEv + 1ULL, tEv + 1ULL);
        assert(haus_hub_report_state(&ch.hub, hap2, HAUS_PROP_ON_OFF, 0, 2U, tEv + 2ULL, tEv + 2ULL));
        (void)haus_hub_tick_enqueue(&ch.hub, tEv + 2ULL, 0U);
    }
    const uint64_t waitEnd2 = nowMs() + 2000ULL;
    while (nowMs() < waitEnd2 && hapBridge.values[{1U, 10U}] != "true")
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    assert((hapBridge.values[{1U, 10U}] == "true"));

    // 3. Conflicting commands to SAME device preserve FIFO ordering (1 -> 0 -> 1)
    {
        {
            std::lock_guard<std::mutex> gm(ch.matter.mu);
            ch.matter.seqLog[5002ULL].clear();
        }
        uint64_t a1 = 0, a2 = 0, a3 = 0;
        {
            std::lock_guard<std::mutex> g(ch.mu);
            haus_hub_cmd_req_t q{};
            q.device_id = m2;
            q.command_id = HAUS_CMD_SET_ON_OFF;
            q.priority = HAUS_PRIO_INTERACTIVE;
            q.arg_i32 = 1;
            q.actor_id = 10U;
            assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &a1, nullptr) == HAUS_ACT_QUEUED);
            q.arg_i32 = 0;
            q.actor_id = 20U;
            assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &a2, nullptr) == HAUS_ACT_QUEUED);
            q.arg_i32 = 1;
            q.actor_id = 10U;
            assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &a3, nullptr) == HAUS_ACT_QUEUED);
        }
        haus_action_t r{};
        assert(ch.waitAction(a1, r) && ch.waitAction(a2, r) && ch.waitAction(a3, r));
        std::lock_guard<std::mutex> g(ch.matter.mu);
        assert(ch.matter.seqLog[5002ULL].size() == 3U);
        assert(ch.matter.seqLog[5002ULL][0] == 1 && ch.matter.seqLog[5002ULL][1] == 0 &&
               ch.matter.seqLog[5002ULL][2] == 1);
    }

    // 4. Non-idempotent TOGGLE NEVER retried + cancellation + Wi-Fi outage recovery
    {
        ch.matter.failNodeId.store(5002ULL);
        const uint32_t before = ch.matter.writeCount.load();
        uint64_t togId = 0U;
        {
            std::lock_guard<std::mutex> g(ch.mu);
            haus_hub_cmd_req_t q{};
            q.device_id = m2;
            q.command_id = HAUS_CMD_TOGGLE;
            q.max_retries = 3U;
            assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &togId, nullptr) == HAUS_ACT_QUEUED);
        }
        haus_action_t r{};
        assert(ch.waitAction(togId, r));
        assert(r.state == HAUS_ACT_FAILED || r.state == HAUS_ACT_UNKNOWN);
        assert(ch.matter.writeCount.load() - before == 1U);
        ch.matter.failNodeId.store(0ULL);

        ch.matter.slowNodeId.store(5001ULL);
        ch.matter.slowNodeMs.store(80U);
        uint64_t busyId = 0U, cancelId = 0U;
        {
            std::lock_guard<std::mutex> g(ch.mu);
            haus_hub_cmd_req_t q{};
            q.device_id = m1;
            q.command_id = HAUS_CMD_SET_ON_OFF;
            q.arg_i32 = 1;
            assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &busyId, nullptr) == HAUS_ACT_QUEUED);
            q.arg_i32 = 0;
            assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &cancelId, nullptr) == HAUS_ACT_QUEUED);
            assert(haus_exec_cancel(ch.hub.exec, cancelId, nowMs(), nullptr));
        }
        assert(ch.waitAction(busyId, r) && ch.waitAction(cancelId, r));
        assert(r.state == HAUS_ACT_CANCELLED);
        ch.matter.slowNodeId.store(0ULL);

        const uint64_t recStart = nowUs();
        {
            std::lock_guard<std::mutex> g(ch.mu);
            (void)haus_hub_on_wifi_lost(&ch.hub, HAUS_REC_REASON_IP_LOST, nowMs());
            haus_hub_on_wifi_got_ip(&ch.hub, nowMs(), true);
        }
        uint64_t recId = 0U;
        {
            std::lock_guard<std::mutex> g(ch.mu);
            haus_hub_cmd_req_t q{};
            q.device_id = hap1;
            q.command_id = HAUS_CMD_SET_ON_OFF;
            q.arg_i32 = 0;
            assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &recId, nullptr) == HAUS_ACT_QUEUED);
        }
        assert(ch.waitAction(recId, r) && (r.state == HAUS_ACT_ACKNOWLEDGED || r.state == HAUS_ACT_CONFIRMED));
        const uint64_t recUs = nowUs() - recStart;
        std::printf("  section7_integration: PASS (mixed_scene=4/4 cross_auto=both fifo=3/3 toggle_no_retry=1 "
                    "cancel=OK wifi_recover_ms=%.2f)\n",
                    static_cast<double>(recUs) / 1000.0);
    }

    ch.stop();
    hapBridge.join();
}

void runPopulationSweep(const char *mode, size_t targetPop, bool withHap, bool withMatter, bool withPqAndClients) {
    CoexHub ch;
    ch.start();
    const std::string t1 = ch.pairClient("c1", "Client 1", true);
    const std::string t2 = ch.pairClient("c2", "Client 2", false);
    const std::string t3 = ch.pairClient("c3", "Client 3", false);

    std::vector<std::unique_ptr<hapt::Accessory>> hapPeers;
    std::vector<uint32_t> hapIds, matterIds;
    const size_t maxHapDevs = static_cast<size_t>(HAUS_HUB_MAX_HAP_PEERS) * 8U;
    const size_t desiredHap = withHap ? std::min<size_t>(withMatter ? targetPop / 2U : targetPop, maxHapDevs) : 0U;
    const size_t desiredMatter = withMatter ? (targetPop > desiredHap ? targetPop - desiredHap : 0U) : 0U;

    size_t hapRem = desiredHap, peerIdx = 0U;
    while (hapRem > 0U && peerIdx < HAUS_HUB_MAX_HAP_PEERS) {
        const size_t chunk = std::min<size_t>(hapRem, 8U);
        hapt::Options ho{};
        char mac[24]{};
        std::snprintf(mac, sizeof mac, "AA:88:00:00:00:%02u", static_cast<unsigned>(peerIdx + 1U));
        ho.id = mac;
        ho.code = "031-45-154";
        ho.bridged = chunk;
        ho.includeCamera = false;
        auto acc = std::make_unique<hapt::Accessory>(ho);
        for (size_t a = 1U; a <= chunk; ++a) {
            acc->values[{a, 10U}] = "false";
            acc->values[{a, 11U}] = "50";
        }
        acc->start(2);
        std::lock_guard<std::mutex> g(ch.mu);
        const auto cr = callApi(ch.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(acc->port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":2,\"name\":\"Bridge\"}",
                                t1.c_str(), nowMs());
        if (cr.status == 201U) {
            const uint32_t first = jsonUInt(cr, "id");
            const uint32_t cnt = jsonUInt(cr, "accessoryCount");
            for (uint32_t k = 0U; k < cnt; ++k) hapIds.push_back(first + k);
        }
        hapPeers.push_back(std::move(acc));
        hapRem = hapRem > chunk ? hapRem - chunk : 0U;
        ++peerIdx;
    }

    size_t admittedMatter = 0U, refusedMatter = 0U;
    for (size_t i = 0U; i < desiredMatter; ++i) {
        const uint32_t id = ch.addMatter(7000ULL + i, "Matter Node");
        if (id != 0U) {
            matterIds.push_back(id);
            ++admittedMatter;
        } else {
            ++refusedMatter;
        }
    }
    const size_t totalReg = hapIds.size() + matterIds.size();

    if (!matterIds.empty()) {
        std::lock_guard<std::mutex> g(ch.mu);
        haus_rule_t r{};
        r.rule_id = 1U;
        r.enabled = true;
        r.mode = HAUS_MODE_PARALLEL;
        r.trigger_count = 1U;
        r.triggers[0].kind = HAUS_TRIG_STATE;
        r.triggers[0].u.state = {matterIds[0], HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
        r.step_count = 1U;
        r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
        r.steps[0].u.cmd = {matterIds.back(), HAUS_CMD_SET_ON_OFF, 1U, 1};
        (void)haus_hub_rule_upsert(&ch.hub, &r);
    }

    std::vector<uint64_t> evLatUs;
    evLatUs.reserve(1000U);
    const uint64_t evBenchStart = nowUs();
    for (int i = 0; i < 1000; ++i) {
        const uint64_t t0 = nowUs();
        {
            std::lock_guard<std::mutex> g(ch.mu);
            if (!matterIds.empty())
                (void)haus_hub_report_matter_attr(&ch.hub, 7000ULL, 1U, HAUS_PROP_ON_OFF, (i & 1), nowMs(), nowMs());
            else if (!hapIds.empty())
                (void)haus_hub_report_state(&ch.hub, hapIds[0], HAUS_PROP_ON_OFF, (i & 1), 2U, nowMs(), nowMs());
        }
        evLatUs.push_back(nowUs() - t0);
    }
    const double evRate = 1000.0 * 1e6 / std::max<double>(1.0, static_cast<double>(nowUs() - evBenchStart));

    std::atomic<bool> stopBg{false};
    std::atomic<uint32_t> clientReads{0U}, pqDone{0U};
    std::thread bgThread;
    if (withPqAndClients) {
        bgThread = std::thread([&] {
            const char *toks[3] = {t1.c_str(), t2.c_str(), t3.c_str()};
            int iter = 0;
            while (!stopBg.load(std::memory_order_relaxed)) {
                {
                    std::lock_guard<std::mutex> g(ch.mu);
                    const auto res = callApi(ch.hub, "GET", "/api/devices", "", toks[iter % 3], nowMs());
                    if (res.status == 200U) clientReads.fetch_add(1U, std::memory_order_relaxed);
                }
                if ((iter % 16) == 0) {
                    uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES]{}, sk[HAUS_PQ_MLKEM768_SK_BYTES]{},
                        ct[HAUS_PQ_MLKEM768_CT_BYTES]{}, ss1[32]{}, ss2[32]{}, coins[64]{};
                    for (size_t k = 0U; k < 64U; ++k) coins[k] = static_cast<uint8_t>(k + iter);
                    if (haus_pq_mlkem768_keypair_derand(pk, sk, coins) && haus_pq_mlkem768_encaps(ct, ss1, pk) &&
                        haus_pq_mlkem768_decaps(ss2, ct, sk) && std::memcmp(ss1, ss2, 32U) == 0)
                        pqDone.fetch_add(1U, std::memory_order_relaxed);
                }
                ++iter;
                // A client waits for its answer to travel. Without a pause this thread takes the lock
                // again at once, and on Linux it can keep the workers from it for seconds.
                std::this_thread::sleep_for(std::chrono::microseconds(200));
            }
        });
    }

    std::vector<uint32_t> allIds;
    allIds.insert(allIds.end(), matterIds.begin(), matterIds.end());
    allIds.insert(allIds.end(), hapIds.begin(), hapIds.end());
    std::vector<uint64_t> cmdLatUs;
    const size_t cmdCount = withHap ? 120U : 1000U;
    cmdLatUs.reserve(cmdCount);
    uint32_t maxQueue = 0U;
    const uint64_t cmdStart = nowUs();
    for (size_t i = 0U; i < cmdCount && !allIds.empty(); ++i) {
        const uint32_t devId = allIds[i % allIds.size()];
        const uint64_t t0 = nowUs();
        uint64_t aid = 0U;
        {
            std::lock_guard<std::mutex> g(ch.mu);
            haus_hub_cmd_req_t q{};
            q.device_id = devId;
            q.command_id = HAUS_CMD_SET_ON_OFF;
            q.arg_i32 = static_cast<int32_t>(i & 1U);
            if (haus_hub_action_submit(&ch.hub, &q, nowMs(), &aid, nullptr) != HAUS_ACT_QUEUED) continue;
            if (ch.hub.exec->stats.peak_queue_depth > maxQueue) maxQueue = ch.hub.exec->stats.peak_queue_depth;
        }
        haus_action_t act{};
        if (!ch.waitAction(aid, act)) {
            std::fprintf(stderr, "%s target=%zu: command %zu for device %u did not settle in %llu us (state=%u reason=%u)\n",
                         mode, targetPop, i, devId, static_cast<unsigned long long>(nowUs() - t0),
                         static_cast<unsigned>(act.state), static_cast<unsigned>(act.reason));
            std::abort();
        }
        cmdLatUs.push_back(nowUs() - t0);
    }
    const double cmdRate =
        static_cast<double>(cmdLatUs.size()) * 1e6 / std::max<double>(1.0, static_cast<double>(nowUs() - cmdStart));

    stopBg.store(true);
    if (bgThread.joinable()) bgThread.join();

    rusage ru{};
    (void)getrusage(RUSAGE_SELF, &ru);
    std::printf("  bench[%s target=%zu]: reg=%zu (matter=%zu hap=%zu refused=%zu) hap_tcp_peers=%zu "
                "ev_rate=%.0f/s ev_p50=%lluus ev_p95=%lluus ev_p99=%lluus ev_p999=%lluus "
                "cmd_rate=%.0f/s cmd_p50=%lluus cmd_p95=%lluus cmd_p99=%lluus q_max=%u cli_reads=%u pq=%u rss=%ldKB\n",
                mode, targetPop, totalReg, admittedMatter, hapIds.size(), refusedMatter, hapPeers.size(), evRate,
                static_cast<unsigned long long>(pct(evLatUs, 0.50)),
                static_cast<unsigned long long>(pct(evLatUs, 0.95)),
                static_cast<unsigned long long>(pct(evLatUs, 0.99)),
                static_cast<unsigned long long>(pct(evLatUs, 0.999)), cmdRate,
                static_cast<unsigned long long>(pct(cmdLatUs, 0.50)),
                static_cast<unsigned long long>(pct(cmdLatUs, 0.95)),
                static_cast<unsigned long long>(pct(cmdLatUs, 0.99)), maxQueue, clientReads.load(), pqDone.load(),
                ru.ru_maxrss / 1024L);

    ch.stop();
    for (auto &a : hapPeers) a->join();
}

} // namespace

int main() {
    testSection7Integration();
#ifdef HAUS_EMBEDDED_COMPACT
    const size_t pops[] = {8U, 16U, 24U, 32U};
#else
    const size_t pops[] = {8U, 16U, 24U, 32U, 64U, 128U};
#endif
    runPopulationSweep("matter-only", 24U, false, true, false);
    runPopulationSweep("hap-only", 16U, true, false, false);
    for (const size_t p : pops) runPopulationSweep("mixed+3cli+pq", p, true, true, true);
    std::printf("hub coexistence: PASS (profile=%s max_devs=%u max_hap_peers=%u)\n",
#ifdef HAUS_EMBEDDED_COMPACT
                "compact-wroom",
#else
                "standard",
#endif
                HAUS_LOCAL_MAX_DEVICES, HAUS_HUB_MAX_HAP_PEERS);
    return 0;
}
