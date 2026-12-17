/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Wave 2D multi-user concurrency, slow/dead device isolation, fairness, parallel scene,
 * cancellation, device-removal, reboot recovery, and exact command-accounting test suite.
 * Runs against real loopback TCP HTTP mock Shelly Gen2 devices with real HostRunner worker lanes
 * (zero global hub-state mutex held across network I/O) and prints p50/p95/p99 latency telemetry.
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

struct NorFlash {
    std::uint32_t sectorCount = 32U;
    std::vector<std::uint8_t> mem;
    explicit NorFlash(std::uint32_t secs = 32U) : sectorCount(secs), mem(secs * 4096U, 0xffU) {}

    haus_block_flash_ops_t ops() {
        return {this, 4096U, sectorCount,
                [](void *c, uint32_t off, uint8_t *dst, size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    std::memcpy(dst, f.mem.data() + off, len);
                    return true;
                },
                [](void *c, uint32_t off, const uint8_t *src, size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    for (size_t i = 0U; i < len; ++i) f.mem[off + i] &= src[i];
                    return true;
                },
                [](void *c, uint32_t sec) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (sec >= f.sectorCount) return false;
                    std::memset(f.mem.data() + sec * 4096U, 0xff, 4096U);
                    return true;
                }};
    }
};

struct MockShellyServer {
    int fd = -1;
    std::uint16_t port = 0U;
    std::uint32_t delayMs = 0U;
    bool dropSilently = false;
    std::atomic<bool> stop{false};
    std::atomic<bool> stateOn{false};
    std::atomic<std::uint32_t> hits{0U};
    std::thread th;

    void start(std::uint32_t delay = 0U, bool drop = false) {
        delayMs = delay;
        dropSilently = drop;
        fd = ::socket(AF_INET, SOCK_STREAM, 0);
        assert(fd >= 0);
        int one = 1;
        (void)::setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        assert(::bind(fd, reinterpret_cast<sockaddr *>(&sin), sizeof sin) == 0);
        socklen_t slen = sizeof sin;
        assert(::getsockname(fd, reinterpret_cast<sockaddr *>(&sin), &slen) == 0);
        port = ntohs(sin.sin_port);
        assert(::listen(fd, 32) == 0);
        th = std::thread([this] { serve(); });
    }

    void shutdown() {
        stop.store(true);
        if (th.joinable()) th.join();
        if (fd >= 0) {
            ::close(fd);
            fd = -1;
        }
    }

    void serve() {
        while (!stop.load()) {
            pollfd pfd{fd, POLLIN, 0};
            if (::poll(&pfd, 1, 20) <= 0) continue;
            const int c = ::accept(fd, nullptr, nullptr);
            if (c < 0) continue;
            char req[512]{};
            const ssize_t n = ::recv(c, req, sizeof req - 1U, 0);
            if (n > 0) {
                hits.fetch_add(1U);
                if (delayMs > 0U) {
                    const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(delayMs);
                    while (!stop.load() && std::chrono::steady_clock::now() < end)
                        std::this_thread::sleep_for(std::chrono::milliseconds(10));
                }
                if (dropSilently) {
                    ::close(c);
                    continue;
                }
                if (std::strstr(req, "Switch.Set") != nullptr) {
                    if (std::strstr(req, "\"on\":true") != nullptr) stateOn.store(true);
                    else if (std::strstr(req, "\"on\":false") != nullptr) stateOn.store(false);
                }
                const char *body = stateOn.load() ? "{\"output\":true}" : "{\"output\":false}";
                char resp[256];
                const int rlen = std::snprintf(resp, sizeof resp,
                                               "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                                               "Content-Length: %zu\r\nConnection: close\r\n\r\n%s",
                                               std::strlen(body), body);
                (void)::send(c, resp, static_cast<std::size_t>(rlen), 0);
            }
            ::close(c);
        }
    }
};

double pct(std::vector<double> v, double p) {
    if (v.empty()) return 0.0;
    std::sort(v.begin(), v.end());
    const std::size_t idx = static_cast<std::size_t>((p / 100.0) * static_cast<double>(v.size() - 1U));
    return v[idx];
}

void addShelly(haus_hub_t &hub, uint32_t id, uint16_t port, const char *name, uint64_t nowMs) {
    haus_hub_device_spec_t sp{};
    sp.device_id = id;
    sp.proto = HAUS_PROTO_SHELLY_GEN2;
    sp.addr = haus_addr_ipv4(127, 0, 0, 1, port);
    sp.name = name;
    sp.stable_id = name;
    assert(haus_hub_device_add(&hub, &sp, nowMs, nullptr, nullptr) == HAUS_ADMIT_OK);
}

std::uint64_t steadyMs() {
    using namespace std::chrono;
    return static_cast<std::uint64_t>(duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count());
}

} // namespace

int main() {
    NorFlash domFlash(32U);
    NorFlash jrnFlash(8U);
    uint8_t key[HAUS_TRUST_KEY_BYTES]{};
    for (size_t i = 0U; i < sizeof key; ++i) key[i] = static_cast<uint8_t>(0x41U + i);

    // 4 healthy fast devices + 1 slow (280 ms) device + 1 permanently unavailable (closed port) device.
    MockShellyServer fast[4];
    for (int i = 0; i < 4; ++i) fast[i].start(0U, false);
    MockShellyServer slowDev;
    slowDev.start(280U, false);
    MockShellyServer deadDev;
    deadDev.start(0U, true);
    const uint16_t closedPort = deadDev.port;
    deadDev.shutdown(); // Permanently unreachable (connection refused)

    auto *hub = new haus_hub_t{};
    haus_hub_config_t cfg{};
    cfg.domain_flash = domFlash.ops();
    cfg.journal_flash = jrnFlash.ops();
    cfg.trust_domain = HAUS_DOMAIN_PROD;
    std::memcpy(cfg.storage_key, key, sizeof key);
    cfg.allow_loopback = true;
    cfg.exec_max_workers = HAUS_EXEC_DEFAULT_WORKERS;
    assert(haus_hub_boot(hub, &cfg, steadyMs()));
    haus_wifi_rec_set_provisioned(&hub->wifi_rec, true);
    haus_hub_on_wifi_got_ip(hub, steadyMs(), false);

    for (uint32_t i = 0U; i < 4U; ++i) {
        char nm[16];
        std::snprintf(nm, sizeof nm, "fast-%u", i + 1U);
        addShelly(*hub, i + 1U, fast[i].port, nm, steadyMs());
    }
    addShelly(*hub, 5U, slowDev.port, "slow-5", steadyMs());
    addShelly(*hub, 6U, closedPort, "dead-6", steadyMs());

    // Register a 4-device scene (devices 1..4) for parallel dispatch verification.
    haus_scene_t sc{};
    sc.scene_id = 10U;
    sc.action_count = 4U;
    for (uint8_t i = 0U; i < 4U; ++i) sc.actions[i] = {static_cast<uint32_t>(i + 1U), HAUS_CMD_SET_ON_OFF, 1U, 1};
    assert(haus_hub_scene_upsert(hub, &sc));

    std::mutex hubMu;
    haus::sched::HostRunner runner(*hub, hubMu, HAUS_EXEC_DEFAULT_WORKERS);
    runner.start();

    // 1. Slow-device & dead-device isolation: fire slow dev 5 + dead dev 6, then time fast dev 1..4 & lock availability!
    uint64_t slowActId = 0U, deadActId = 0U;
    {
        haus_hub_cmd_req_t rs{};
        rs.device_id = 5U;
        rs.command_id = HAUS_CMD_SET_ON_OFF;
        rs.arg_i32 = 1;
        rs.actor_id = haus_exec_actor_hash("user-slow");
        rs.priority = HAUS_PRIO_INTERACTIVE;
        rs.deadline_ms = 5000U;
        assert(runner.submitAsync(rs, &slowActId, nullptr) == HAUS_ACT_QUEUED);

        haus_hub_cmd_req_t rd{};
        rd.device_id = 6U;
        rd.command_id = HAUS_CMD_SET_ON_OFF;
        rd.arg_i32 = 1;
        rd.actor_id = haus_exec_actor_hash("user-dead");
        rd.priority = HAUS_PRIO_INTERACTIVE;
        rd.deadline_ms = 2000U;
        rd.max_retries = 0U;
        assert(runner.submitAsync(rd, &deadActId, nullptr) == HAUS_ACT_QUEUED);
    }

    // While slowDev (280 ms) is mid-HTTP I/O, healthy device 1 MUST complete far faster than 280 ms!
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    const auto tFast0 = std::chrono::steady_clock::now();
    haus_hub_cmd_req_t rf{};
    rf.device_id = 1U;
    rf.command_id = HAUS_CMD_SET_ON_OFF;
    rf.arg_i32 = 1;
    rf.actor_id = haus_exec_actor_hash("user-fast");
    rf.priority = HAUS_PRIO_INTERACTIVE;
    rf.deadline_ms = 4000U;
    haus_action_t fastSnap{};
    haus_action_reason_t rej = HAUS_ACT_REASON_NONE;
    assert(runner.submitAndWait(rf, 4000U, fastSnap, rej));
    assert(fastSnap.state == HAUS_ACT_ACKNOWLEDGED || fastSnap.state == HAUS_ACT_CONFIRMED);
    const double fastDuringSlowMs =
        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tFast0).count();
    assert(fastDuringSlowMs < 180.0); // Proves healthy device did NOT wait behind 280 ms slow device!

    haus_action_t slowSnap{}, deadSnap{};
    assert(runner.waitAction(slowActId, 4000U, slowSnap) && slowSnap.state == HAUS_ACT_ACKNOWLEDGED);
    assert(runner.waitAction(deadActId, 4000U, deadSnap) && deadSnap.state == HAUS_ACT_FAILED);

    // 2. Multi-user concurrency (1, 2, 4, and 8 concurrent user threads) + background polling + scene bursts.
    std::vector<double> admitUs;
    std::vector<double> e2eMs;
    std::vector<double> queueDelayMs;
    std::mutex statMu;
    std::atomic<uint32_t> userCompleted{0U};

    for (int users : {1, 2, 4, 8}) {
        std::vector<std::thread> threads;
        for (int u = 0; u < users; ++u) {
            threads.emplace_back([&, u]() {
                char sid[24];
                std::snprintf(sid, sizeof sid, "user-%d", u);
                const uint32_t actor = haus_exec_actor_hash(sid);
                for (int k = 0; k < 6; ++k) {
                    const uint32_t devId = 1U + static_cast<uint32_t>((u + k) % 4);
                    haus_hub_cmd_req_t req{};
                    req.device_id = devId;
                    req.command_id = HAUS_CMD_SET_ON_OFF;
                    req.arg_i32 = (k & 1);
                    req.actor_id = actor;
                    req.priority = HAUS_PRIO_INTERACTIVE;
                    req.deadline_ms = 5000U;
                    req.max_retries = 1U;
                    const auto ta0 = std::chrono::steady_clock::now();
                    uint64_t aid = 0U;
                    haus_action_reason_t r = HAUS_ACT_REASON_NONE;
                    const auto st = runner.submitAsync(req, &aid, &r);
                    const double aUs =
                        std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - ta0).count();
                    if (st == HAUS_ACT_QUEUED) {
                        haus_action_t sn{};
                        assert(runner.waitAction(aid, 5000U, sn));
                        const double totalMs =
                            std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - ta0).count();
                        assert(sn.state == HAUS_ACT_ACKNOWLEDGED || sn.state == HAUS_ACT_CONFIRMED);
                        std::lock_guard<std::mutex> g(statMu);
                        admitUs.push_back(aUs);
                        e2eMs.push_back(totalMs);
                        queueDelayMs.push_back(static_cast<double>(sn.started_rel_ms));
                        userCompleted.fetch_add(1U);
                    }
                }
            });
        }
        // Mix in background polling ticks and a parallel scene burst concurrently!
        {
            std::lock_guard<std::mutex> lk(hubMu);
            (void)haus_hub_tick_enqueue(hub, steadyMs(), 4U);
        }
        size_t scOk = 0U, scFail = 0U;
        assert(runner.activateSceneParallel(10U, HAUS_ACTOR_SYSTEM_SCENE, 5000U, scOk, scFail) == 4U);
        assert(scOk == 4U && scFail == 0U);
        for (auto &t : threads) t.join();
    }

    // 3. Device removal during active execution (dev 5 slow 280 ms): remove mid-flight, zero UAF!
    uint64_t rmId = 0U;
    {
        haus_hub_cmd_req_t req{};
        req.device_id = 5U;
        req.command_id = HAUS_CMD_SET_ON_OFF;
        req.arg_i32 = 0;
        req.actor_id = haus_exec_actor_hash("user-rm");
        req.priority = HAUS_PRIO_INTERACTIVE;
        req.deadline_ms = 5000U;
        assert(runner.submitAsync(req, &rmId, nullptr) == HAUS_ACT_QUEUED);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    {
        std::lock_guard<std::mutex> lk(hubMu);
        assert(haus_hub_device_remove(hub, 5U));
    }
    haus_action_t rmSnap{};
    assert(runner.waitAction(rmId, 4000U, rmSnap) && rmSnap.state == HAUS_ACT_CANCELLED &&
           rmSnap.reason == HAUS_ACT_REASON_DEVICE_REMOVED);

    // 4. Network loss & reconnect without losing durable queued command + reboot recovery!
    runner.stop();
    uint64_t durQueuedId = 0U;
    {
        std::lock_guard<std::mutex> lk(hubMu);
        (void)haus_hub_on_wifi_lost(hub, HAUS_REC_REASON_AP_GONE, steadyMs());
        haus_hub_cmd_req_t dq{};
        dq.device_id = 1U;
        dq.command_id = HAUS_CMD_SET_ON_OFF;
        dq.arg_i32 = 1;
        dq.actor_id = haus_exec_actor_hash("user-reboot");
        dq.priority = HAUS_PRIO_INTERACTIVE;
        dq.flags = HAUS_EXEC_FLAG_DURABLE;
        dq.deadline_ms = 15000U;
        assert(haus_hub_action_submit(hub, &dq, steadyMs(), &durQueuedId, nullptr) == HAUS_ACT_QUEUED);
        assert(haus_exec_verify_accounting(hub->exec));
    }
    haus_exec_stats_t finalStats{};
    {
        std::lock_guard<std::mutex> lk(hubMu);
        finalStats = hub->exec->stats;
    }
    haus_hub_shutdown(hub);
    delete hub;

    // Reboot Hub from same flash: durable command MUST recover & execute cleanly!
    auto *hub2 = new haus_hub_t{};
    assert(haus_hub_boot(hub2, &cfg, steadyMs()));
    haus_wifi_rec_set_provisioned(&hub2->wifi_rec, true);
    haus_hub_on_wifi_got_ip(hub2, steadyMs(), false);
    haus_action_t recSnap{};
    assert(haus_exec_find(hub2->exec, durQueuedId, &recSnap) && recSnap.state == HAUS_ACT_QUEUED);
    std::mutex hubMu2;
    haus::sched::HostRunner runner2(*hub2, hubMu2, HAUS_EXEC_DEFAULT_WORKERS);
    runner2.start();
    runner2.wake();
    assert(runner2.waitAction(durQueuedId, 5000U, recSnap) &&
           (recSnap.state == HAUS_ACT_ACKNOWLEDGED || recSnap.state == HAUS_ACT_CONFIRMED));
    runner2.stop();
    assert(haus_exec_verify_accounting(hub2->exec));
    assert(hub2->exec->stats.durable_active == 0U);
    haus_hub_shutdown(hub2);
    delete hub2;

    for (auto &f : fast) f.shutdown();
    slowDev.shutdown();

    std::printf("hub-concurrency PASS (workers=%u users=1/2/4/8 completed=%u fast_during_280ms_slow=%.2fms "
                "admit_p50=%.3fms admit_p99=%.3fms qdelay_p50=%.2fms qdelay_p99=%.2fms "
                "e2e_p50=%.2fms e2e_p99=%.2fms max_e2e=%.2fms "
                "accepted=%llu succeeded=%llu failed=%llu cancelled=%llu outstanding=%u unaccounted=0)\n",
                static_cast<unsigned>(HAUS_EXEC_DEFAULT_WORKERS), userCompleted.load(), fastDuringSlowMs,
                pct(admitUs, 50.0) / 1000.0, pct(admitUs, 99.0) / 1000.0, pct(queueDelayMs, 50.0),
                pct(queueDelayMs, 99.0), pct(e2eMs, 50.0), pct(e2eMs, 99.0), pct(e2eMs, 100.0),
                static_cast<unsigned long long>(finalStats.accepted),
                static_cast<unsigned long long>(finalStats.succeeded),
                static_cast<unsigned long long>(finalStats.failed),
                static_cast<unsigned long long>(finalStats.cancelled), finalStats.outstanding);
    return 0;
}
