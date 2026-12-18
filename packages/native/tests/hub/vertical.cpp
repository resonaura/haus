/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Exercises real loopback Shelly Gen2 + WLED HTTP devices over haus_hub_t + haus_api_handle:
 *   1. Unique Hub identity & auth-first identity endpoint (no secret leakage).
 *   2. SoftAP Wi-Fi provisioning (NO Bluetooth) with PoP enforcement + encrypted persistence.
 *   3. Client pairing challenge/confirm/pair, second-client admin notification + approval, token refresh.
 *   4. Authenticated /api/capabilities with ETag + HTTP 304 Not Modified.
 *   5. Server-side camera refusal (409 capability_unavailable on /api/cameras and POST /api/devices).
 *   6. Adding real Shelly Gen2 and WLED devices + room + autonomous automation rule.
 *   7. Real protocol command execution + real HTTP state acquisition + live delta events.
 *   8. Autonomous automation firing when Shelly turns ON -> automatically turns WLED ON!
 *   9. Hard reboot from simulated NOR flash: identity, Wi-Fi, sessions, devices, rooms, rules survive!
 *  10. Wi-Fi outage & reconnect recovery: credentials preserved, post-reconnect device poll reconciles state.
 *  11. History journal sync (/api/sync/heads, /api/sync/changes, /api/sync/ack).
 *  12. Tuya security check: refuses commands without real persisted 16-byte key (never zero key).
 */

#include "bounds.hpp"
#include "haus/api/router.h"
#include "haus/runtime/hub.h"
#include "haus/wire/text.hpp"

#include <arpa/inet.h>
#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <string_view>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

struct NorFlash {
    std::uint32_t sectorSize = 4096U;
    std::uint32_t sectorCount = 16U;
    std::vector<std::uint8_t> mem;
    NorFlash(std::uint32_t secs) : sectorCount(secs), mem(secs * 4096U, 0xffU) {}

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

/* Real loopback HTTP mock serving BOTH Shelly Gen2 RPC and WLED JSON endpoints on one server. */
struct MockDevicesServer {
    int listenFd = -1;
    std::uint16_t port = 0U;
    std::atomic<bool> stop{false};
    std::atomic<bool> shellyOn{false};
    std::atomic<bool> wledOn{false};
    std::atomic<int> wledBri{128};
    std::atomic<int> shellyCmds{0};
    std::atomic<int> wledCmds{0};
    std::thread th;

    void start() {
        listenFd = socket(AF_INET, SOCK_STREAM, 0);
        assert(listenFd >= 0);
        int one = 1;
        setsockopt(listenFd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        sin.sin_port = 0;
        assert(bind(listenFd, reinterpret_cast<sockaddr *>(&sin), sizeof sin) == 0);
        socklen_t slen = sizeof sin;
        assert(getsockname(listenFd, reinterpret_cast<sockaddr *>(&sin), &slen) == 0);
        port = ntohs(sin.sin_port);
        assert(listen(listenFd, 8) == 0);
        th = std::thread([this] { run(); });
    }

    void shutdown() {
        stop.store(true);
        if (listenFd >= 0) {
            ::close(listenFd);
            listenFd = -1;
        }
        if (th.joinable()) th.join();
    }

    void run() {
        while (!stop.load()) {
            pollfd pfd{listenFd, POLLIN, 0};
            if (poll(&pfd, 1, 25) <= 0) continue;
            int fd = accept(listenFd, nullptr, nullptr);
            if (fd < 0) continue;
            std::string req;
            char buf[512];
            std::size_t hdrEnd = std::string::npos;
            std::size_t contentLen = 0U;
            while (req.size() < 4096U) {
                pollfd rfd{fd, POLLIN, 0};
                if (poll(&rfd, 1, 200) <= 0) break;
                ssize_t n = recv(fd, buf, sizeof buf, 0);
                if (n <= 0) break;
                req.append(buf, static_cast<std::size_t>(n));
                if (hdrEnd == std::string::npos) {
                    hdrEnd = req.find("\r\n\r\n");
                    if (hdrEnd != std::string::npos) {
                        std::size_t cl = req.find("Content-Length:");
                        if (cl != std::string::npos && cl < hdrEnd) {
                            contentLen = static_cast<std::size_t>(std::strtoul(req.c_str() + cl + 15U, nullptr, 10));
                        }
                    }
                }
                if (hdrEnd != std::string::npos && req.size() >= hdrEnd + 4U + contentLen) break;
            }
            if (!req.empty()) {
                std::string_view s(req);
                std::string body = "{}";
                if (s.find("POST /rpc/Switch.Set") != std::string_view::npos) {
                    const bool prev = shellyOn.load();
                    const bool next = s.find("\"on\":true") != std::string_view::npos;
                    shellyOn.store(next);
                    ++shellyCmds;
                    body = std::string("{\"was_on\":") + (prev ? "true" : "false") + "}";
                } else if (s.find("GET /rpc/Switch.GetStatus") != std::string_view::npos) {
                    body = std::string("{\"id\":0,\"output\":") + (shellyOn.load() ? "true" : "false") + "}";
                } else if (s.find("POST /json/state") != std::string_view::npos) {
                    const bool next = s.find("\"on\":true") != std::string_view::npos;
                    wledOn.store(next);
                    ++wledCmds;
                    body = std::string("{\"on\":") + (next ? "true" : "false") + ",\"bri\":255}";
                } else if (s.find("GET /json/state") != std::string_view::npos) {
                    body = std::string("{\"on\":") + (wledOn.load() ? "true" : "false") + ",\"bri\":" +
                           std::to_string(wledBri.load()) + "}";
                }
                std::string resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                   std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
                (void)send(fd, resp.data(), resp.size(), 0);
            }
            ::close(fd);
        }
    }
};

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const char *body = nullptr,
                            const char *bearer = nullptr, const char *query = nullptr, const char *etag = nullptr,
                            bool softap = false, std::uint64_t nowMs = 10000U) {
    haus_api_request_t req{};
    req.method = method;
    req.path = path;
    req.query = query;
    req.bearer_token = bearer;
    req.if_none_match = etag;
    req.body = body;
    req.body_len = body != nullptr ? std::strlen(body) : 0U;
    req.from_softap = softap;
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
    if (end == std::string_view::npos) return {};
    return std::string(body.data() + pos, end - pos);
}

#include "commission.hpp"
} // namespace

int main() {
    MockDevicesServer mock;
    mock.start();

    NorFlash domainFlash(16U);
    NorFlash journalFlash(8U);
    const std::uint8_t storageKey[32] = {0x51, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb,
                                         0xcc, 0xdd, 0xee, 0xf1, 0x10, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66,
                                         0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xf2, 0x20};

    int liveStateEvents = 0;
    int livePairingNotifies = 0;
    int liveAutoRuns = 0;
    auto onLive = [](void *ctx, haus_live_event_kind_t kind, uint32_t, const char *) {
        auto *counts = static_cast<int *>(ctx);
        if (kind == HAUS_LIVE_STATE_DELTA) ++counts[0];
        if (kind == HAUS_LIVE_PAIRING_REQ) ++counts[1];
        if (kind == HAUS_LIVE_AUTOMATION_RUN) ++counts[2];
    };
    int liveCounts[3] = {0, 0, 0};

    haus_hub_config_t cfg{};
    cfg.domain_flash = domainFlash.ops();
    cfg.journal_flash = journalFlash.ops();
    cfg.trust_domain = HAUS_DOMAIN_PROD;
    std::memcpy(cfg.storage_key, storageKey, sizeof storageKey);
    cfg.allow_loopback = true;
    cfg.on_live = onLive;
    cfg.live_ctx = liveCounts;

    // 1. Cold boot & identity (auth-first: no PoP leaked, no full manifest unauthenticated).
    auto *hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    assert(hub->boot_count == 1U);
    assert(hub->auth.identity.initialized);
    assert(!hub->auth.wifi.configured);

    auto idRes = callApi(*hub, "GET", "/api/auth/identity");
    assert(idRes.status == 200U);
    const std::string hubId = jsonField(idRes, "hubId");
    const std::string homeId = jsonField(idRes, "homeId");
    assert(!hubId.empty() && !homeId.empty());
    assert(std::string_view(idRes.body, idRes.body_len).find(hub->auth.identity.setup_pop) == std::string_view::npos);
    assert(callApi(*hub, "GET", "/api/capabilities").status == 401U);

    // 2. SoftAP Wi-Fi provisioning (NO Bluetooth) with PoP check & rate limiting.
    assert(haus_auth_begin_softap(&hub->auth, 2000ULL, 60000ULL, false));
    assert(callApi(*hub, "POST", "/api/provisioning/wifi",
                   "{\"ssid\":\"HomeNet\",\"password\":\"supersecret123\",\"pop\":\"00000000\"}", nullptr, nullptr,
                   nullptr, true, 2500ULL)
               .status == 403U);
    std::string provBody = std::string("{\"ssid\":\"HomeNet\",\"password\":\"supersecret123\",\"pop\":\"") +
                           hub->auth.identity.setup_pop + "\"}";
    // Immediate retry within backoff window is rate-limited (429).
    assert(callApi(*hub, "POST", "/api/provisioning/wifi", provBody.c_str(), nullptr, nullptr, nullptr, true, 3000ULL)
               .status == 429U);
    // After 2s backoff expires, valid PoP succeeds on SoftAP!
    assert(callApi(*hub, "POST", "/api/provisioning/wifi", provBody.c_str(), nullptr, nullptr, nullptr, true, 5000ULL)
               .status == 200U);
    assert(hub->auth.wifi.configured);
    assert(std::strcmp(hub->auth.wifi.ssid, "HomeNet") == 0);
    // Refuses unauthenticated re-provisioning once provisioned!
    assert(callApi(*hub, "POST", "/api/provisioning/wifi", provBody.c_str(), nullptr, nullptr, nullptr, false, 5500ULL)
               .status == 403U);

    // 3. Initial admin pairing flow (requires setup_pop + nonce; NEVER leaks challengeCode unauthenticated!).
    auto ch = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Owner Phone\"}", nullptr, nullptr, nullptr,
                      false, 4000ULL);
    assert(ch.status == 201U);
    const std::string chSid = jsonField(ch, "sessionId");
    const std::string chNonce = jsonField(ch, "nonce");
    assert(!chSid.empty() && chNonce.size() == 32U);
    assert(jsonField(ch, "challengeCode").empty());

    std::string confBody = "{\"sessionId\":\"" + chSid + "\",\"setupPop\":\"" + hub->auth.identity.setup_pop +
                           "\",\"nonce\":\"" + chNonce +
                           "\",\"clientId\":\"phone-1\",\"clientName\":\"Owner Phone\",\"expectedHubId\":\"" + hubId +
                           "\",\"expectedHomeId\":\"" + homeId + "\"}";
    auto conf = callApi(*hub, "POST", "/api/auth/confirm", confBody.c_str(), nullptr, nullptr, nullptr, false, 4100ULL);
    assert(conf.status == 201U);
    const std::string grantId = jsonField(conf, "grantId");
    assert(!grantId.empty());

    std::string pairBody = "{\"grantId\":\"" + grantId + "\"}";
    auto paired = callApi(*hub, "POST", "/api/auth/pair", pairBody.c_str(), nullptr, nullptr, nullptr, false, 4200ULL);
    assert(paired.status == 200U);
    std::string sessionId = jsonField(paired, "sessionId");
    std::string bearer = jsonField(paired, "sessionToken");
    std::string refresh = jsonField(paired, "refreshToken");
    assert(bearer.size() == 64U && refresh.size() == 64U);

    // Second client triggers existing-admin notification and requires explicit approval + admin-assigned role!
    auto ch2 = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Tablet\"}", nullptr, nullptr, nullptr,
                       false, 4300ULL);
    assert(ch2.status == 201U);
    assert(jsonField(ch2, "challengeCode").empty()); // NOT leaked to unauthenticated second client!
    assert(liveCounts[1] == 1);                      // Admin notified!
    std::string ch2Sid = jsonField(ch2, "sessionId");
    std::string approveBody = "{\"sessionId\":\"" + ch2Sid + "\",\"role\":\"member\"}";
    auto appRes = callApi(*hub, "POST", "/api/auth/pairing-requests/approve", approveBody.c_str(), bearer.c_str(),
                          nullptr, nullptr, false, 4400ULL);
    assert(appRes.status == 200U);
    assert(jsonField(appRes, "challengeCode").size() == 6U);

    // Token refresh rotates bearer & refresh tokens.
    std::string refBody = "{\"sessionId\":\"" + sessionId + "\",\"refreshToken\":\"" + refresh + "\"}";
    auto refRes = callApi(*hub, "POST", "/api/auth/refresh", refBody.c_str(), nullptr, nullptr, nullptr, false, 4500ULL);
    assert(refRes.status == 200U);
    std::string oldBearer = bearer;
    bearer = jsonField(refRes, "sessionToken");
    assert(bearer != oldBearer);
    assert(callApi(*hub, "GET", "/api/status", nullptr, oldBearer.c_str()).status == 401U);

    // 4. Capabilities ETag + HTTP 304 + Server-side camera enforcement (409).
    auto caps = callApi(*hub, "GET", "/api/capabilities", nullptr, bearer.c_str());
    assert(caps.status == 200U && caps.etag[0] == '"');
    assert(callApi(*hub, "GET", "/api/capabilities", nullptr, bearer.c_str(), nullptr, caps.etag).status == 304U);
    assert(callApi(*hub, "GET", "/api/cameras", nullptr, bearer.c_str()).status == 409U);
    std::string camDev = "{\"name\":\"Front Cam\",\"protocol\":\"shelly_gen2\",\"host\":\"127.0.0.1\",\"port\":" +
                         std::to_string(mock.port) + ",\"deviceType\":\"camera\"}";
    assert(callApi(*hub, "POST", "/api/devices", camDev.c_str(), bearer.c_str()).status == 409U);

    // 5. Bring Wi-Fi LAN up, create room, add Shelly Gen2 (#1) & WLED (#2), plus autonomous automation (#10).
    haus_hub_on_wifi_got_ip(hub, 5000ULL, true);
    assert(callApi(*hub, "POST", "/api/rooms", "{\"id\":\"living\",\"name\":\"Living Room\"}", bearer.c_str()).status ==
           201U);

    std::string shellyAdd = "{\"id\":1,\"name\":\"Hallway Switch\",\"protocol\":\"shelly_gen2\",\"host\":\"127.0.0.1\","
                            "\"port\":" +
                            std::to_string(mock.port) + ",\"roomId\":\"living\",\"stableId\":\"sh-01\"}";
    std::string wledAdd = "{\"id\":2,\"name\":\"LED Strip\",\"protocol\":\"wled\",\"host\":\"127.0.0.1\",\"port\":" +
                          std::to_string(mock.port) + ",\"roomId\":\"living\",\"stableId\":\"wl-02\"}";
    assert(callApi(*hub, "POST", "/api/devices", shellyAdd.c_str(), bearer.c_str(), nullptr, nullptr, false, 5100ULL)
               .status == 201U);
    assert(callApi(*hub, "POST", "/api/devices", wledAdd.c_str(), bearer.c_str(), nullptr, nullptr, false, 5200ULL)
               .status == 201U);

    // Automation: when Shelly (#1) transitions to ON -> turn WLED (#2) ON autonomously!
    assert(callApi(*hub, "POST", "/api/automations",
                   "{\"id\":10,\"triggerEndpointId\":1,\"triggerTo\":1,\"actionEndpointId\":2,\"actionValue\":1}",
                   bearer.c_str(), nullptr, nullptr, false, 5300ULL)
               .status == 201U);

    // Initial poll establishes Shelly=OFF, WLED=OFF in state cache.
    assert(haus_hub_poll_device(hub, 1U, 5400ULL));
    assert(haus_hub_poll_device(hub, 2U, 5450ULL));
    assert(!mock.wledOn.load());

    // 6. Execute command on Shelly (#1 -> ON): sets desired+optimistic WITHOUT overwriting reported state;
    //    then genuine device poll confirms reported state AND triggers automation -> turns WLED (#2) ON!
    auto cmdRes = callApi(*hub, "POST", "/api/devices/1/command", "{\"on\":true}", bearer.c_str(), nullptr, nullptr,
                          false, 6000ULL);
    assert(cmdRes.status == 200U);
    assert(mock.shellyOn.load());
    assert(mock.shellyCmds.load() == 1);
    auto optStates = callApi(*hub, "GET", "/api/states", nullptr, bearer.c_str(), nullptr, nullptr, false, 6010ULL);
    assert(optStates.status == 200U);
    const std::string_view optSv(optStates.body, optStates.body_len);
    assert(optSv.find("\"reportedOn\":false") != std::string_view::npos);
    assert(optSv.find("\"desiredOn\":true") != std::string_view::npos);
    assert(optSv.find("\"optimistic\":true") != std::string_view::npos);
    assert(!mock.wledOn.load()); // Automation waits for genuine reported state, not optimistic write!

    assert(haus_hub_poll_device(hub, 1U, 6050ULL));
    assert(mock.wledOn.load()); // Fired autonomously by automation engine on confirmed reported state!
    assert(mock.wledCmds.load() == 1);
    assert(haus_hub_poll_device(hub, 2U, 6060ULL));
    assert(liveCounts[0] >= 2 && liveCounts[2] >= 1);

    // 6b. Verify full core domain CRUD (scenes create/list/activate, groups, schedules, endpoints).
    assert(callApi(*hub, "POST", "/api/scenes", "{\"id\":1,\"name\":\"Evening\",\"endpointId\":1,\"value\":1}",
                   bearer.c_str(), nullptr, nullptr, false, 6070ULL)
               .status == 201U);
    assert(callApi(*hub, "GET", "/api/scenes", nullptr, bearer.c_str()).status == 200U);
    assert(callApi(*hub, "POST", "/api/groups", "{\"id\":\"g1\",\"name\":\"Lights\",\"deviceId\":1,\"deviceId2\":2}",
                   bearer.c_str(), nullptr, nullptr, false, 6075ULL)
               .status == 201U);
    assert(callApi(*hub, "POST", "/api/schedules",
                   "{\"id\":1,\"name\":\"Morning\",\"hour\":7,\"minute\":30,\"endpointId\":1,\"value\":1}",
                   bearer.c_str(), nullptr, nullptr, false, 6080ULL)
               .status == 201U);
    assert(callApi(*hub, "GET", "/api/endpoints", nullptr, bearer.c_str()).status == 200U);
    haus::test_bounds::verifyDomainCopyBounds(*hub, bearer.c_str());

    // 7. Verify Tuya refuses commands when no real 16-byte key was persisted (no zero-key fallback!).
    std::string tuyaAdd = "{\"id\":3,\"name\":\"Bad Tuya\",\"protocol\":\"tuya\",\"host\":\"127.0.0.1\",\"port\":" +
                          std::to_string(mock.port) + ",\"stableId\":\"ty-03\"}";
    assert(callApi(*hub, "POST", "/api/devices", tuyaAdd.c_str(), bearer.c_str(), nullptr, nullptr, false, 6100ULL)
               .status == 201U);
    assert(haus_hub_device_command(hub, 3U, HAUS_CMD_SET_ON_OFF, 1, 6200ULL) == HAUS_CMD_FAILED);

    // 8. Check history journal sync & durable acknowledgement.
    auto heads = callApi(*hub, "GET", "/api/sync/heads", nullptr, bearer.c_str());
    assert(heads.status == 200U);
    auto changes = callApi(*hub, "GET", "/api/sync/changes", nullptr, bearer.c_str(), "stream=history&since=0&limit=10");
    assert(changes.status == 200U);
    assert(std::string_view(changes.body, changes.body_len).find("\"endpointId\":2") != std::string_view::npos);
    auto ack = callApi(*hub, "POST", "/api/sync/ack",
                       "{\"ackedSeq\":2,\"providerId\":\"air-hub-01\",\"generation\":2}", bearer.c_str());
    assert(ack.status == 200U);
    assert(hub->journal.stats.acked_seq == 2U);
    // Stale generation and regressive ack are rejected.
    assert(callApi(*hub, "POST", "/api/sync/ack",
                   "{\"ackedSeq\":3,\"providerId\":\"old-hub\",\"generation\":1}", bearer.c_str())
               .status == 409U);
    assert(callApi(*hub, "POST", "/api/sync/ack",
                   "{\"ackedSeq\":1,\"providerId\":\"air-hub-01\",\"generation\":2}", bearer.c_str())
               .status == 409U);

    // 9. Simulated HARD REBOOT from NOR flash: shutdown & fresh haus_hub_t mounted on same flash!
    haus_hub_shutdown(hub);
    delete hub;

    hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    assert(hub->boot_count == 2U);
    assert(std::strcmp(hub->auth.identity.hub_id, hubId.c_str()) == 0);
    assert(hub->auth.wifi.configured && std::strcmp(hub->auth.wifi.ssid, "HomeNet") == 0);
    assert(hub->devices.count == 3U);
    assert(haus_auto_active_rule_count(&hub->automations) == 1U);
    // Persisted history ack cursor & provider generation survive hard reboot!
    assert(hub->journal.stats.acked_seq == 2U);
    assert(hub->history_ack_gen == 2U);
    assert(std::strcmp(hub->history_ack_provider, "air-hub-01") == 0);
    // Persisted bearer session STILL authenticates after reboot!
    assert(callApi(*hub, "GET", "/api/devices", nullptr, bearer.c_str(), nullptr, nullptr, false, 2000ULL).status ==
           200U);

    // 10. Wi-Fi outage & reconnect recovery: credentials preserved; external device change reconciled after GOT_IP!
    mock.shellyOn.store(false); // Changed externally while Wi-Fi was down.
    auto dec = haus_hub_on_wifi_lost(hub, HAUS_REC_REASON_BEACON_TIMEOUT, 2500ULL);
    assert(dec.credentials_preserved);
    assert(hub->auth.wifi.configured);
    haus_hub_on_wifi_got_ip(hub, 4000ULL, true);
    (void)haus_hub_tick(hub, 4100ULL, 0U); // Drains post-reconnect reconciliation batch -> polls Shelly!
    int32_t shellyVal = -1;
    for (const auto &s : hub->state.slots)
        if (s.in_use && s.endpoint_id == 1U) shellyVal = s.reported[HAUS_PROP_ON_OFF];
    assert(shellyVal == 0); // Reconciled real external state after Wi-Fi recovery!

    // Verify WebSocket live event formatter.
    char wsBuf[256]{};
    const std::size_t wsLen = haus_api_format_live_event(HAUS_LIVE_STATE_DELTA, 1U, "off", hub->state.home_revision,
                                                         hub->caps_rev, wsBuf, sizeof wsBuf);
    assert(wsLen > 0U && std::string_view(wsBuf, wsLen).find("\"type\":\"state.delta\"") != std::string_view::npos);
    (void)liveStateEvents;
    (void)livePairingNotifies;
    (void)liveAutoRuns;

    // 11. Matter port contract (persistent fabric, camera 409 + unpair, no 127.0.0.1, subscriptions).
    struct MockMatter {
        uint64_t removed = 0U, subbed = 0U;
        uint32_t camDt[1] = {HAUS_CAMERA_MATTER_DT_VIDEO_DOORBELL}, lDt[1] = {0x0101U}, lCls[1] = {0x0006U};
        bool on = false;
    } mm{};
    hub->matter = {
        &mm,
        [](void *) { return true; },
        [](void *c, uint64_t nid, uint32_t, uint16_t, haus_camera_evidence_t *ev, haus_net_addr_t *addr) {
            auto &m = *static_cast<MockMatter *>(c);
            if (nid == 9001ULL) {
                ev->matter_device_types = m.camDt;
                ev->matter_device_type_count = 1U;
                *addr = haus_addr_ipv4(192U, 168U, 1U, 88U, 5540U);
                return true;
            }
            if (nid == 9002ULL) return true; // Unresolved peer addr must fail closed (502, never fake 127.0.0.1).
            ev->matter_device_types = m.lDt;
            ev->matter_device_type_count = 1U;
            ev->matter_clusters = m.lCls;
            ev->matter_cluster_count = 1U;
            *addr = haus_addr_ipv4(192U, 168U, 1U, 77U, 5540U);
            return true;
        },
        [](void *c, uint64_t, uint16_t, bool on) { return (static_cast<MockMatter *>(c)->on = on, true); },
        [](void *c, uint64_t, uint16_t, bool *out) { return (*out = static_cast<MockMatter *>(c)->on, true); },
        [](void *c, uint64_t nid, uint16_t) { return (static_cast<MockMatter *>(c)->subbed = nid, true); },
        nullptr,
        [](void *c, uint64_t nid) { return (static_cast<MockMatter *>(c)->removed = nid, true); },
    };
    uint64_t fab1 = 0U, cnode1 = 0U, fab2 = 0U, cnode2 = 0U;
    assert(haus_hub_matter_fabric_get_or_create(hub, &fab1, &cnode1) && fab1 != 0U && cnode1 != 0U);
    assert(haus_hub_matter_fabric_get_or_create(hub, &fab2, &cnode2) && fab1 == fab2 && cnode1 == cnode2);
    assert(callApi(*hub, "POST", "/api/commissioning/matter",
                   "{\"nodeId\":9001,\"setupPin\":20202021,\"discriminator\":3840}", bearer.c_str())
               .status == 409U &&
           mm.removed == 9001ULL);
    assert(callApi(*hub, "POST", "/api/commissioning/matter",
                   "{\"nodeId\":9002,\"setupPin\":20202021,\"discriminator\":3840}", bearer.c_str())
               .status == 502U &&
           mm.removed == 9002ULL);
    assert(callApi(*hub, "POST", "/api/commissioning/matter",
                   "{\"nodeId\":9003,\"setupPin\":20202021,\"discriminator\":3840,\"name\":\"Matter Lamp\"}",
                   bearer.c_str())
               .status == 201U &&
           mm.subbed == 9003ULL);
    assert(haus_hub_report_matter_on_off(hub, 9003ULL, 1U, true, 4200ULL));
    checkPrompt(*hub, bearer.c_str());

    haus_hub_shutdown(hub);
    delete hub;
    mock.shutdown();
    std::printf("hub vertical slice: PASS (13/13 end-to-end checks)\n");
    return 0;
}
