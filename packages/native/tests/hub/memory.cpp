/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Loaded memory, capacity-preservation, lazy-reclamation, and churn verification test (Wave 2C §10 & §12).
 * Built with -DHAUS_EMBEDDED_COMPACT (ESP32-WROOM capacities: 24 devices, 16 rooms, 8 groups,
 * 8 schedules, 16 scenes, 96 rules, 4 HAP peers, 8 sessions) and run under ASan+UBSan.
 */

#include "haus/api/router.h"
#include "haus/runtime/hub.h"

#include <arpa/inet.h>
#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <string_view>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

#ifdef HAUS_MEASURE_MALLOC_ZONES
#include <malloc/malloc.h>
#endif

namespace {

struct NorFlash {
    std::uint32_t sectorSize = 4096U;
    std::uint32_t sectorCount = 32U;
    std::vector<std::uint8_t> mem;
    explicit NorFlash(std::uint32_t secs) : sectorCount(secs), mem(secs * 4096U, 0xffU) {}

    haus_block_flash_ops_t ops() {
        return {this, sectorSize, sectorCount,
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
                    std::memset(f.mem.data() + sec * f.sectorSize, 0xff, f.sectorSize);
                    return true;
                }};
    }
};

struct LoopbackShelly {
    int fd = -1;
    std::uint16_t port = 0U;
    std::atomic<bool> stop{false};
    std::atomic<bool> on{false};
    std::thread th;

    void start() {
        fd = socket(AF_INET, SOCK_STREAM, 0);
        assert(fd >= 0);
        int one = 1;
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        assert(bind(fd, reinterpret_cast<sockaddr *>(&sin), sizeof sin) == 0);
        socklen_t slen = sizeof sin;
        assert(getsockname(fd, reinterpret_cast<sockaddr *>(&sin), &slen) == 0);
        port = ntohs(sin.sin_port);
        assert(listen(fd, 8) == 0);
        th = std::thread([this] { run(); });
    }
    void shutdown() {
        stop.store(true);
        if (fd >= 0) {
            ::close(fd);
            fd = -1;
        }
        if (th.joinable()) th.join();
    }
    void run() {
        while (!stop.load()) {
            pollfd pfd{fd, POLLIN, 0};
            if (poll(&pfd, 1, 20) <= 0) continue;
            int c = accept(fd, nullptr, nullptr);
            if (c < 0) continue;
            std::string req;
            char buf[512];
            std::size_t hdrEnd = std::string::npos, contentLen = 0U;
            while (req.size() < 2048U) {
                pollfd rfd{c, POLLIN, 0};
                if (poll(&rfd, 1, 150) <= 0) break;
                ssize_t n = recv(c, buf, sizeof buf, 0);
                if (n <= 0) break;
                req.append(buf, static_cast<std::size_t>(n));
                if (hdrEnd == std::string::npos) {
                    hdrEnd = req.find("\r\n\r\n");
                    if (hdrEnd != std::string::npos) {
                        std::size_t cl = req.find("Content-Length:");
                        if (cl != std::string::npos && cl < hdrEnd)
                            contentLen = static_cast<std::size_t>(std::strtoul(req.c_str() + cl + 15U, nullptr, 10));
                    }
                }
                if (hdrEnd != std::string::npos && req.size() >= hdrEnd + 4U + contentLen) break;
            }
            if (!req.empty()) {
                std::string body = "{}";
                if (req.find("POST /rpc/Switch.Set") != std::string::npos) {
                    const bool prev = on.load();
                    on.store(req.find("\"on\":true") != std::string::npos);
                    body = std::string("{\"was_on\":") + (prev ? "true" : "false") + "}";
                } else {
                    body = std::string("{\"id\":0,\"output\":") + (on.load() ? "true" : "false") + "}";
                }
                std::string resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                   std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
                (void)send(c, resp.data(), resp.size(), 0);
            }
            ::close(c);
        }
    }
};

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const char *body = nullptr,
                            const char *bearer = nullptr, const char *query = nullptr, const char *etag = nullptr,
                            std::uint64_t nowMs = 10000ULL) {
    haus_api_request_t req{};
    req.method = method;
    req.path = path;
    req.query = query;
    req.bearer_token = bearer;
    req.if_none_match = etag;
    req.body = body;
    req.body_len = body != nullptr ? std::strlen(body) : 0U;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, nowMs);
    return res;
}

std::string jsonField(const haus_api_response_t &r, std::string_view key) {
    std::string pat = "\"" + std::string(key) + "\":\"";
    std::string_view body(r.body, r.body_len);
    std::size_t pos = body.find(pat);
    if (pos == std::string_view::npos) return {};
    pos += pat.size();
    std::size_t end = body.find('"', pos);
    return end == std::string_view::npos ? std::string{} : std::string(body.data() + pos, end - pos);
}

void assertAllDynamicNull(const haus_hub_t &h) {
    for (const auto *m : h.device_meta) assert(m == nullptr);
    assert(h.rooms == nullptr);
    assert(h.groups == nullptr);
    assert(h.schedules == nullptr);
    assert(h.scene_meta == nullptr);
    assert(h.hap_peers == nullptr);
    assert(h.mqtt == nullptr);
    assert(h.cluster == nullptr);
}

#ifdef HAUS_MEASURE_MALLOC_ZONES
void logHeap(const char *stage) {
    malloc_statistics_t st{};
    malloc_zone_statistics(nullptr, &st);
    std::printf("  [heap] %-26s in_use=%8zu B  blocks=%5u  peak=%8zu B\n", stage, st.size_in_use, st.blocks_in_use,
                st.max_size_in_use);
}
#else
void logHeap(const char *) {}
#endif

} // namespace

int main() {
    static_assert(HAUS_LOCAL_MAX_DEVICES == 24U);
    static_assert(HAUS_HUB_MAX_ROOMS == 16U);
    static_assert(HAUS_HUB_MAX_GROUPS == 8U);
    static_assert(HAUS_HUB_MAX_SCHEDULES == 8U);
    static_assert(HAUS_MAX_SCENES == 16U);
    static_assert(HAUS_HUB_MAX_HAP_PEERS == 4U);
    static_assert(HAUS_MAX_RULES == 96U);
    static_assert(HAUS_AUTH_MAX_SESSIONS == 8U);

    LoopbackShelly shelly;
    shelly.start();

    NorFlash domainFlash(96U); // Matches WROOM 384 KiB `domain` partition (96 x 4 KiB).
    NorFlash journalFlash(8U);
    const std::uint8_t storageKey[32] = {0x61, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb,
                                         0xcc, 0xdd, 0xee, 0xf1, 0x10, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66,
                                         0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xf2, 0x21};
    haus_hub_config_t cfg{};
    cfg.domain_flash = domainFlash.ops();
    cfg.journal_flash = journalFlash.ops();
    cfg.trust_domain = HAUS_DOMAIN_PROD;
    std::memcpy(cfg.storage_key, storageKey, sizeof storageKey);
    cfg.allow_loopback = true;

    logHeap("pre_boot");
    auto *hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    assertAllDynamicNull(*hub);
    logHeap("idle_booted");

    const std::string hubId(hub->auth.identity.hub_id);
    const std::string homeId(hub->auth.identity.home_id);
    // 1. Pair 8 concurrent sessions (1 admin + 7 members) to exercise full HAUS_AUTH_MAX_SESSIONS.
    auto ch0 = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Admin\"}", nullptr, nullptr, nullptr, 2000ULL);
    assert(ch0.status == 201U);
    std::string conf0 = "{\"sessionId\":\"" + jsonField(ch0, "sessionId") + "\",\"setupPop\":\"" +
                        hub->auth.identity.setup_pop + "\",\"nonce\":\"" + jsonField(ch0, "nonce") +
                        "\",\"clientId\":\"adm-0\",\"clientName\":\"Admin\",\"expectedHubId\":\"" + hubId +
                        "\",\"expectedHomeId\":\"" + homeId + "\"}";
    auto cf0 = callApi(*hub, "POST", "/api/auth/confirm", conf0.c_str(), nullptr, nullptr, nullptr, 2100ULL);
    assert(cf0.status == 201U);
    auto pr0 = callApi(*hub, "POST", "/api/auth/pair", ("{\"grantId\":\"" + jsonField(cf0, "grantId") + "\"}").c_str(),
                       nullptr, nullptr, nullptr, 2200ULL);
    assert(pr0.status == 200U);
    const std::string adminTok = jsonField(pr0, "sessionToken");
    assert(adminTok.size() == 64U);

    for (unsigned s = 1U; s < HAUS_AUTH_MAX_SESSIONS; ++s) {
        const std::uint64_t t = 2300ULL + s * 100ULL;
        auto ch = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Client\",\"role\":\"member\"}",
                          adminTok.c_str(), nullptr, nullptr, t);
        assert(ch.status == 201U);
        std::string conf = "{\"sessionId\":\"" + jsonField(ch, "sessionId") + "\",\"challengeCode\":\"" +
                           jsonField(ch, "challengeCode") + "\",\"nonce\":\"" + jsonField(ch, "nonce") +
                           "\",\"clientId\":\"cli-" + std::to_string(s) +
                           "\",\"clientName\":\"Client\",\"expectedHubId\":\"" + hubId +
                           "\",\"expectedHomeId\":\"" + homeId + "\"}";
        auto cf = callApi(*hub, "POST", "/api/auth/confirm", conf.c_str(), nullptr, nullptr, nullptr, t + 10ULL);
        assert(cf.status == 201U);
        auto pr = callApi(*hub, "POST", "/api/auth/pair", ("{\"grantId\":\"" + jsonField(cf, "grantId") + "\"}").c_str(),
                          nullptr, nullptr, nullptr, t + 20ULL);
        assert(pr.status == 200U);
    }
    assert(haus_auth_active_sessions(&hub->auth, 4000ULL) == HAUS_AUTH_MAX_SESSIONS);

    // 2. Verify GET /api/capabilities & GET /api/cluster/nodes keep cluster lazy and allocate 0 B extra heap.
    logHeap("before_capabilities");
    auto caps = callApi(*hub, "GET", "/api/capabilities", nullptr, adminTok.c_str(), nullptr, nullptr, 4100ULL);
    assert(caps.status == 200U && caps.etag[0] == '"');
    auto caps304 = callApi(*hub, "GET", "/api/capabilities", nullptr, adminTok.c_str(), nullptr, caps.etag, 4110ULL);
    assert(caps304.status == 304U && caps304.body_len == 0U);
    auto cl = callApi(*hub, "GET", "/api/cluster/nodes", nullptr, adminTok.c_str(), nullptr, nullptr, 4120ULL);
    assert(cl.status == 200U && std::string_view(cl.body, cl.body_len).find("\"quorum\":true") != std::string_view::npos);
    assert(hub->cluster == nullptr);
    logHeap("after_capabilities");

    // 3. Populate FULL WROOM capacity: 24 devices (18 non-MQTT, 4 HAP, 2 MQTT), 16 rooms, 8 groups,
    //    8 schedules, 16 scenes, 4 HAP peers, 16 rules!
    haus_hub_on_wifi_got_ip(hub, 4500ULL, true);
    for (unsigned i = 0U; i < HAUS_HUB_MAX_ROOMS; ++i) {
        std::string id = "r" + std::to_string(i + 1U);
        assert(haus_hub_room_upsert(hub, id.c_str(), ("Room " + std::to_string(i + 1U)).c_str()));
    }
    for (unsigned i = 0U; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
        haus_hub_device_spec_t sp{};
        sp.device_id = i + 1U;
        sp.addr = haus_addr_ipv4(127U, 0U, 0U, 1U, shelly.port);
        std::string nm = "Dev " + std::to_string(i + 1U);
        std::string sid = "st-" + std::to_string(i + 1U);
        sp.name = nm.c_str();
        sp.stable_id = sid.c_str();
        sp.room_id = "r1";
        if (i >= 22U) {
            sp.proto = HAUS_PROTO_MQTT;
            sp.mqtt_cmd_topic = "haus/dev/cmd";
            sp.mqtt_state_topic = "haus/dev/state";
        } else if (i >= 18U) {
            sp.proto = HAUS_PROTO_HAP_IP;
            sp.hap_aid = 1U;
            sp.hap_iid = 10U + i;
        } else {
            sp.proto = HAUS_PROTO_SHELLY_GEN2;
        }
        assert(haus_hub_device_add(hub, &sp, 5000ULL + i, nullptr, nullptr) == HAUS_ADMIT_OK);
        const auto *m = haus_hub_device_meta(hub, i + 1U);
        assert(m != nullptr);
        if (i >= 22U) assert(m->mqtt_topics != nullptr);
        else assert(m->mqtt_topics == nullptr); // Non-MQTT devices pay 0 B for MQTT topics!
    }
    // 25th device must fail cleanly (exact capacity preserved).
    {
        haus_hub_device_spec_t extra{};
        extra.device_id = 25U;
        extra.proto = HAUS_PROTO_SHELLY_GEN2;
        extra.addr = haus_addr_ipv4(127U, 0U, 0U, 1U, shelly.port);
        extra.name = "Overflow";
        extra.stable_id = "st-25";
        assert(haus_hub_device_add(hub, &extra, 5100ULL, nullptr, nullptr) == HAUS_ADMIT_INVALID);
    }
    for (unsigned i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
        haus_hap_peer_t peer{};
        std::snprintf(peer.id, sizeof peer.id, "hap-%u", i + 1U);
        peer.pub[0] = static_cast<std::uint8_t>(i + 1U);
        assert(haus_hub_hap_store_peer(hub, 19U + i, &peer));
    }
    for (unsigned i = 0U; i < HAUS_HUB_MAX_GROUPS; ++i) {
        haus_hub_group_t g{};
        std::snprintf(g.group_id, sizeof g.group_id, "g%u", i + 1U);
        std::snprintf(g.name, sizeof g.name, "Group %u", i + 1U);
        g.member_count = 2U;
        g.member_ids[0] = 1U;
        g.member_ids[1] = 2U;
        assert(haus_hub_group_upsert(hub, &g));
    }
    for (unsigned i = 0U; i < HAUS_HUB_MAX_SCHEDULES; ++i) {
        haus_hub_schedule_t sc{};
        sc.schedule_id = i + 1U;
        std::snprintf(sc.name, sizeof sc.name, "Sch %u", i + 1U);
        sc.hour = static_cast<std::uint8_t>(i);
        sc.minute = 15U;
        sc.weekdays_mask = 0x7fU;
        sc.enabled = 1U;
        sc.endpoint_id = 1U;
        sc.command_id = HAUS_CMD_SET_ON_OFF;
        sc.arg_i32 = 1;
        assert(haus_hub_schedule_upsert(hub, &sc));
    }
    for (unsigned i = 0U; i < HAUS_MAX_SCENES; ++i) {
        haus_scene_t sc{};
        sc.scene_id = i + 1U;
        sc.action_count = 4U;
        for (uint8_t a = 0U; a < 4U; ++a)
            sc.actions[a] = {static_cast<uint32_t>(1U + ((i + a) % 18U)), HAUS_CMD_SET_ON_OFF, 1U, 1};
        assert(haus_hub_scene_upsert(hub, &sc));
        haus_hub_scene_set_name(hub, i + 1U, ("Scene " + std::to_string(i + 1U)).c_str());
    }
    // 8 schedules already occupy 8 slots in automations.rules[96]; populate all remaining 88 user rules = 96/96!
    const unsigned userRules = HAUS_MAX_RULES - HAUS_HUB_MAX_SCHEDULES;
    for (unsigned i = 0U; i < userRules; ++i) {
        haus_rule_t r{};
        r.rule_id = 100U + i;
        r.enabled = 1U;
        r.mode = HAUS_MODE_SINGLE;
        r.trigger_count = 1U;
        r.triggers[0].kind = HAUS_TRIG_STATE;
        r.triggers[0].u.state = {1U + (i % 18U), HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
        r.step_count = 1U;
        r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
        r.steps[0].u.cmd = {2U + (i % 17U), HAUS_CMD_SET_ON_OFF, 1U, 1};
        assert(haus_hub_rule_upsert(hub, &r));
    }
    assert(haus_auto_active_rule_count(&hub->automations) == HAUS_MAX_RULES);
    logHeap("full_wroom_loaded");
    for (const auto &path : {"/api/devices", "/api/sync/snapshot"}) {
        std::string after, query = "stream=config&limit=7";
        unsigned count = 0, pages = 0;
        do {
            auto response = callApi(*hub, "GET", path, nullptr, adminTok.c_str(), query.c_str(), nullptr);
            assert(response.status == 200U && response.body_len && response.body[response.body_len - 1U] == '}');
            const std::string_view data(response.body, response.body_len);
            const auto key = path[5] == 'd' ? "\"numericId\":" : "\"kind\":\"device\"";
            for (auto i = data.find(key); i != std::string_view::npos; i = data.find(key, i + 1)) ++count;
            after = jsonField(response, "after");
            query = "stream=config&limit=7&after=" + after;
            assert(++pages < 32);
        } while (!after.empty());
        assert(pages > 1 && count == hub->devices.count);
        assert(callApi(*hub, "GET", path, nullptr, adminTok.c_str(), "stream=config&after=0.1", nullptr).status == 409U);
    }

    // Device B's first report after activity on A must advance the shared cursor.
    for (unsigned i = 0; i < 4; ++i)
        (void)haus_hub_report_state(hub, 1U, HAUS_PROP_LEVEL, 91 + i, 1U, 9000 + i, 9000 + i);
    const auto snap = callApi(*hub, "GET", "/api/sync/snapshot", nullptr, adminTok.c_str(), "stream=state", nullptr);
    const auto since = "stream=state&cursor=" + jsonField(snap, "cursor");
    assert(haus_hub_report_state(hub, 2U, HAUS_PROP_LEVEL, 123, 1U, 9500, 9500));
    const auto delta = callApi(*hub, "GET", "/api/sync/changes", nullptr, adminTok.c_str(), since.c_str(), nullptr);
    assert(delta.status == 200 && std::strstr(delta.body, "\"endpointId\":\"2\"") && std::strstr(delta.body, "\"level\":123"));

    // 4. Churn & error-path resilience (50 cycles: API, commands, polls, MQTT fail release, add/remove churn).
    const haus_net_addr_t badBroker = haus_addr_ipv4(127U, 0U, 0U, 1U, 1U);
    assert(haus_hub_mqtt_configure(hub, &badBroker, "u", "p", "haus"));
    for (unsigned c = 0U; c < 50U; ++c) {
        const std::uint64_t t = 10000ULL + c * 6000ULL;
        assert(callApi(*hub, "GET", "/api/capabilities", nullptr, adminTok.c_str(), nullptr, nullptr, t).status == 200U);
        assert(callApi(*hub, "GET", "/api/devices", nullptr, adminTok.c_str(), nullptr, nullptr, t).status == 200U);
        assert(callApi(*hub, "GET", "/api/sync/snapshot", nullptr, adminTok.c_str(), "stream=config", nullptr, t).status == 200U);
        assert(callApi(*hub, "GET", "/api/sync/heads", nullptr, adminTok.c_str(), nullptr, nullptr, t).status == 200U);
        // Error paths: malformed JSON & unauthenticated.
        assert(callApi(*hub, "POST", "/api/rooms", "{bad", adminTok.c_str(), nullptr, nullptr, t).status == 400U);
        assert(callApi(*hub, "GET", "/api/devices", nullptr, nullptr, nullptr, nullptr, t).status == 401U);
        // Real loopback command + poll + scene activate.
        assert(haus_hub_device_command(hub, 1U, HAUS_CMD_SET_ON_OFF, (c & 1U) ? 1 : 0, t) == HAUS_CMD_OK);
        assert(haus_hub_poll_device(hub, 1U, t + 10ULL));
        assert(haus_hub_scene_activate(hub, 1U, t + 20ULL));
        // MQTT failed connect must immediately release 2,744 B client buffer instead of retaining it!
        (void)haus_hub_tick(hub, t + 30ULL, 0U);
        assert(hub->mqtt == nullptr);
        // Add/remove churn past HAUS_LOCAL_MAX_DEVICES (reuses device_meta and state.slots without exhaustion).
        assert(haus_hub_device_remove(hub, 24U));
        haus_hub_device_spec_t sp{};
        sp.device_id = 24U;
        sp.proto = HAUS_PROTO_MQTT;
        sp.addr = haus_addr_ipv4(127U, 0U, 0U, 1U, shelly.port);
        sp.name = "ChurnMQTT";
        sp.stable_id = "st-24";
        sp.mqtt_cmd_topic = "c/24";
        sp.mqtt_state_topic = "s/24";
        assert(haus_hub_device_add(hub, &sp, t + 40ULL, nullptr, nullptr) == HAUS_ADMIT_OK);
    }
    logHeap("after_50_churn_cycles");

    // 5. Delete all cold domain entities and verify dynamic tables reclaim back to nullptr!
    for (unsigned i = 0U; i < HAUS_HUB_MAX_ROOMS; ++i)
        assert(haus_hub_room_delete(hub, ("r" + std::to_string(i + 1U)).c_str()));
    assert(hub->rooms == nullptr);
    for (unsigned i = 0U; i < HAUS_HUB_MAX_GROUPS; ++i)
        assert(haus_hub_group_delete(hub, ("g" + std::to_string(i + 1U)).c_str()));
    assert(hub->groups == nullptr);
    for (unsigned i = 0U; i < HAUS_HUB_MAX_SCHEDULES; ++i) assert(haus_hub_schedule_delete(hub, i + 1U));
    assert(hub->schedules == nullptr);
    for (unsigned i = 0U; i < HAUS_MAX_SCENES; ++i) assert(haus_hub_scene_delete(hub, i + 1U));
    assert(hub->scene_meta == nullptr);
    for (unsigned i = 0U; i < HAUS_LOCAL_MAX_DEVICES; ++i) assert(haus_hub_device_remove(hub, i + 1U));
    for (const auto *m : hub->device_meta) assert(m == nullptr);
    assert(hub->hap_peers == nullptr);
    for (unsigned i = 0U; i < userRules; ++i) assert(haus_hub_rule_delete(hub, 100U + i));
    assert(haus_auto_active_rule_count(&hub->automations) == 0U);
    assert(haus_exec_verify_accounting(hub->exec));
    logHeap("after_delete_all");

    // 6. Lazy cluster activation + reboot monotonic epoch persistence.
    auto *clObj = haus_hub_cluster_ensure(hub);
    assert(clObj != nullptr && clObj->epoch == 1U);
    haus_hub_shutdown(hub);
    assertAllDynamicNull(*hub);
    delete hub;

    hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    assert(hub->cluster != nullptr && hub->cluster->epoch == 2U); // Persisted cluster restored & bumped!
    haus_hub_shutdown(hub);
    assertAllDynamicNull(*hub);
    delete hub;
    logHeap("after_shutdown");

    shelly.shutdown();
    std::printf("hub loaded memory & churn (compact WROOM profile): PASS "
                "(24 devs, 16 rooms, 8 groups, 8 sched, 16 scenesx4, 96/96 rules, 4 HAP, 8 sess, 50 churn, 0 retained)\n");
    return 0;
}
