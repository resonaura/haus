/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Negative security test suite for embedded Hub authentication, provisioning, route-level
 * authorization, replay protection, rate limiting, and reboot-safe session expiry (Wave 1 §7).
 */

#include "haus/api/router.h"
#include "haus/runtime/hub.h"

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>

namespace {

struct NorFlash {
    std::uint32_t sectorSize = 4096U;
    std::uint32_t sectorCount = 6U;
    std::vector<std::uint8_t> mem;
    bool failWrites = false;
    explicit NorFlash(std::uint32_t ss = 4096U, std::uint32_t sc = 6U)
        : sectorSize(ss), sectorCount(sc), mem(ss * sc, 0xffU) {}
    haus_block_flash_ops_t ops() {
        return {this, sectorSize, sectorCount,
                [](void *c, std::uint32_t off, std::uint8_t *dst, std::size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    std::memcpy(dst, f.mem.data() + off, len);
                    return true;
                },
                [](void *c, std::uint32_t off, const std::uint8_t *src, std::size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (f.failWrites || off + len > f.mem.size()) return false;
                    for (std::size_t i = 0; i < len; ++i) f.mem[off + i] &= src[i];
                    return true;
                },
                [](void *c, std::uint32_t sec) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (f.failWrites || sec >= f.sectorCount) return false;
                    std::memset(f.mem.data() + sec * f.sectorSize, 0xffU, f.sectorSize);
                    return true;
                }};
    }
};

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const char *body = nullptr,
                            const char *bearer = nullptr, bool softap = false, std::uint64_t nowMs = 5000ULL) {
    haus_api_request_t req{};
    req.method = method;
    req.path = path;
    req.bearer_token = bearer;
    req.body = body;
    req.body_len = body != nullptr ? std::strlen(body) : 0U;
    req.from_softap = softap;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, nowMs);
    return res;
}

std::string jsonField(const haus_api_response_t &res, std::string_view key) {
    const std::string_view sv(res.body, res.body_len);
    const std::string pat = "\"" + std::string(key) + "\":\"";
    const std::size_t p = sv.find(pat);
    if (p == std::string_view::npos) return {};
    const std::size_t s = p + pat.size();
    const std::size_t e = sv.find('"', s);
    return e == std::string_view::npos ? std::string{} : std::string(sv.substr(s, e - s));
}

haus_hub_config_t makeCfg(NorFlash &dom, NorFlash &jnl) {
    haus_hub_config_t cfg{};
    cfg.domain_flash = dom.ops();
    cfg.journal_flash = jnl.ops();
    cfg.trust_domain = HAUS_DOMAIN_PROD;
    for (std::size_t i = 0U; i < HAUS_TRUST_KEY_BYTES; ++i) cfg.storage_key[i] = static_cast<std::uint8_t>(0x61U + i);
    cfg.allow_loopback = true;
    return cfg;
}

void testAllNineAuthDefects() {
    NorFlash dom(4096U, 6U), jnl(512U, 4U);
    auto cfg = makeCfg(dom, jnl);
    auto *hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    const std::string hubId = hub->auth.identity.hub_id;
    const std::string homeId = hub->auth.identity.home_id;

    // 1 & 2. Unclaimed ownership CANNOT be acquired without setup_pop; challengeCode is NEVER leaked unauthenticated.
    auto ch = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Attacker\"}", nullptr, false, 2000ULL);
    assert(ch.status == 201U);
    assert(jsonField(ch, "challengeCode").empty()); // Defect #2 fixed!
    const std::string sid = jsonField(ch, "sessionId");
    const std::string nonce = jsonField(ch, "nonce");
    assert(!sid.empty() && nonce.size() == 32U);

    // Wrong setup_pop fails (Defect #1 fixed!).
    std::string badPop = "{\"sessionId\":\"" + sid + "\",\"setupPop\":\"00000000\",\"nonce\":\"" + nonce +
                         "\",\"clientId\":\"att-1\",\"expectedHubId\":\"" + hubId + "\",\"expectedHomeId\":\"" +
                         homeId + "\"}";
    assert(callApi(*hub, "POST", "/api/auth/confirm", badPop.c_str(), nullptr, false, 2100ULL).status == 401U);
    // Rate limited immediately after failed PoP!
    assert(callApi(*hub, "POST", "/api/auth/confirm", badPop.c_str(), nullptr, false, 2200ULL).status == 429U);
    // Missing expectedHubId/expectedHomeId fails closed (403).
    std::string noBind = "{\"sessionId\":\"" + sid + "\",\"setupPop\":\"" + hub->auth.identity.setup_pop +
                         "\",\"nonce\":\"" + nonce + "\",\"clientId\":\"owner-1\"}";
    assert(callApi(*hub, "POST", "/api/auth/confirm", noBind.c_str(), nullptr, false, 10000ULL).status == 403U);
    // Wrong nonce fails (401).
    std::string badNonce = "{\"sessionId\":\"" + sid + "\",\"setupPop\":\"" + hub->auth.identity.setup_pop +
                           "\",\"nonce\":\"00000000000000000000000000000000\",\"clientId\":\"owner-1\","
                           "\"expectedHubId\":\"" +
                           hubId + "\",\"expectedHomeId\":\"" + homeId + "\"}";
    assert(callApi(*hub, "POST", "/api/auth/confirm", badNonce.c_str(), nullptr, false, 10000ULL).status == 401U);

    // Legitimate owner claims Hub with valid setup_pop + nonce + hub/home binding.
    std::string okClaim = "{\"sessionId\":\"" + sid + "\",\"setupPop\":\"" + hub->auth.identity.setup_pop +
                          "\",\"nonce\":\"" + nonce + "\",\"clientId\":\"owner-1\",\"expectedHubId\":\"" + hubId +
                          "\",\"expectedHomeId\":\"" + homeId + "\"}";
    auto conf1 = callApi(*hub, "POST", "/api/auth/confirm", okClaim.c_str(), nullptr, false, 10000ULL);
    assert(conf1.status == 201U);
    const std::string grant1 = jsonField(conf1, "grantId");
    // Replay of confirmed sessionId is explicitly rejected (Defect #9).
    assert(callApi(*hub, "POST", "/api/auth/confirm", okClaim.c_str(), nullptr, false, 10100ULL).status == 409U);

    std::string pair1Body = "{\"grantId\":\"" + grant1 + "\"}";
    auto pair1 = callApi(*hub, "POST", "/api/auth/pair", pair1Body.c_str(), nullptr, false, 10200ULL);
    assert(pair1.status == 200U && jsonField(pair1, "role") == "admin");
    const std::string adminSid = jsonField(pair1, "sessionId");
    const std::string adminTok = jsonField(pair1, "sessionToken");
    const std::string adminRef = jsonField(pair1, "refreshToken");
    // Replay of consumed grantId is explicitly rejected (Defect #9).
    assert(callApi(*hub, "POST", "/api/auth/pair", pair1Body.c_str(), nullptr, false, 10300ULL).status == 409U);

    // 3 & 4. Second client CANNOT escalate role and CANNOT confirm before admin approves.
    auto ch2 = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Guest Phone\"}", nullptr, false, 11000ULL);
    assert(ch2.status == 201U && jsonField(ch2, "challengeCode").empty());
    const std::string sid2 = jsonField(ch2, "sessionId");
    const std::string nonce2 = jsonField(ch2, "nonce");
    // Peek code from admin-only GET /api/auth/pairing-requests (unauthenticated rejected!).
    assert(callApi(*hub, "GET", "/api/auth/pairing-requests", nullptr, nullptr, false, 11100ULL).status == 401U);
    auto pending = callApi(*hub, "GET", "/api/auth/pairing-requests", nullptr, adminTok.c_str(), false, 11100ULL);
    assert(pending.status == 200U);
    const std::string code2 = jsonField(pending, "challengeCode");
    assert(code2.size() == 6U);
    // Attempting confirm BEFORE admin approval fails closed (403 approval_required)!
    std::string tryEscalate = "{\"sessionId\":\"" + sid2 + "\",\"challengeCode\":\"" + code2 + "\",\"nonce\":\"" +
                              nonce2 + "\",\"clientId\":\"guest-1\",\"role\":\"admin\",\"expectedHubId\":\"" + hubId +
                              "\",\"expectedHomeId\":\"" + homeId + "\"}";
    assert(callApi(*hub, "POST", "/api/auth/confirm", tryEscalate.c_str(), nullptr, false, 11200ULL).status == 403U);
    // Admin approves with explicit role "guest".
    std::string approveGuest = "{\"sessionId\":\"" + sid2 + "\",\"role\":\"guest\"}";
    auto app2 = callApi(*hub, "POST", "/api/auth/pairing-requests/approve", approveGuest.c_str(), adminTok.c_str(),
                        false, 11300ULL);
    assert(app2.status == 200U && jsonField(app2, "role") == "guest");
    // Client sends `"role":"admin"` in confirm, but server strictly enforces admin-assigned `"guest"` (Defect #3)!
    auto conf2 = callApi(*hub, "POST", "/api/auth/confirm", tryEscalate.c_str(), nullptr, false, 11400ULL);
    assert(conf2.status == 201U);
    auto pair2 = callApi(*hub, "POST", "/api/auth/pair", ("{\"grantId\":\"" + jsonField(conf2, "grantId") + "\"}").c_str(),
                         nullptr, false, 11500ULL);
    assert(pair2.status == 200U && jsonField(pair2, "role") == "guest");
    const std::string guestTok = jsonField(pair2, "sessionToken");

    // Admin opens a member challenge directly -> admin gets code; member receives "member" role.
    auto ch3 = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Family Tablet\",\"role\":\"member\"}",
                       adminTok.c_str(), false, 12000ULL);
    assert(ch3.status == 201U && jsonField(ch3, "challengeCode").size() == 6U);
    std::string conf3Body = "{\"sessionId\":\"" + jsonField(ch3, "sessionId") + "\",\"challengeCode\":\"" +
                            jsonField(ch3, "challengeCode") + "\",\"nonce\":\"" + jsonField(ch3, "nonce") +
                            "\",\"clientId\":\"mem-1\",\"role\":\"admin\",\"expectedHubId\":\"" + hubId +
                            "\",\"expectedHomeId\":\"" + homeId + "\"}";
    auto conf3 = callApi(*hub, "POST", "/api/auth/confirm", conf3Body.c_str(), nullptr, false, 12100ULL);
    assert(conf3.status == 201U);
    auto pair3 = callApi(*hub, "POST", "/api/auth/pair", ("{\"grantId\":\"" + jsonField(conf3, "grantId") + "\"}").c_str(),
                         nullptr, false, 12200ULL);
    assert(pair3.status == 200U && jsonField(pair3, "role") == "member");
    const std::string memberSid = jsonField(pair3, "sessionId");
    const std::string memberTok = jsonField(pair3, "sessionToken");

    // 5. Unauthenticated logout & cross-session logout by non-admin are blocked (Defect #5).
    std::string killAdmin = "{\"sessionId\":\"" + adminSid + "\"}";
    assert(callApi(*hub, "POST", "/api/auth/logout", killAdmin.c_str(), nullptr, false, 13000ULL).status == 401U);
    assert(callApi(*hub, "POST", "/api/auth/logout", killAdmin.c_str(), guestTok.c_str(), false, 13100ULL).status ==
           403U);
    assert(callApi(*hub, "POST", "/api/auth/logout", killAdmin.c_str(), memberTok.c_str(), false, 13200ULL).status ==
           403U);
    // Admin session MUST still be valid!
    assert(callApi(*hub, "GET", "/api/auth/session", nullptr, adminTok.c_str(), false, 13300ULL).status == 200U);

    // 6. Route-level authorization policy matrix (Defect #6).
    assert(callApi(*hub, "GET", "/api/devices", nullptr, guestTok.c_str(), false, 13400ULL).status == 200U);
    assert(callApi(*hub, "POST", "/api/devices", "{\"name\":\"X\",\"protocol\":\"wled\",\"host\":\"127.0.0.1\"}",
                   guestTok.c_str(), false, 13400ULL)
               .status == 403U);
    assert(callApi(*hub, "POST", "/api/devices/1/command", "{\"on\":true}", guestTok.c_str(), false, 13400ULL).status ==
           403U);
    assert(callApi(*hub, "DELETE", "/api/devices/1", nullptr, guestTok.c_str(), false, 13400ULL).status == 403U);
    assert(callApi(*hub, "POST", "/api/automations", "{\"id\":1}", guestTok.c_str(), false, 13400ULL).status == 403U);
    assert(callApi(*hub, "POST", "/api/rooms", "{\"id\":\"r1\",\"name\":\"R\"}", guestTok.c_str(), false, 13400ULL)
               .status == 403U);
    assert(callApi(*hub, "PATCH", "/api/preferences", "{\"a\":1}", guestTok.c_str(), false, 13400ULL).status == 403U);
    assert(callApi(*hub, "GET", "/api/diagnostics", nullptr, guestTok.c_str(), false, 13400ULL).status == 403U);
    assert(callApi(*hub, "POST", "/api/sync/ack", "{\"ackedSeq\":0}", guestTok.c_str(), false, 13400ULL).status == 403U);

    // Member can issue commands (passes authz -> 502 missing device) but CANNOT mutate config or approve pairings.
    assert(callApi(*hub, "POST", "/api/devices/99/command", "{\"on\":true}", memberTok.c_str(), false, 13500ULL)
               .status == 502U);
    assert(callApi(*hub, "POST", "/api/devices", "{\"name\":\"X\",\"protocol\":\"wled\",\"host\":\"127.0.0.1\"}",
                   memberTok.c_str(), false, 13500ULL)
               .status == 403U);
    assert(callApi(*hub, "POST", "/api/automations", "{\"id\":1}", memberTok.c_str(), false, 13500ULL).status == 403U);
    assert(callApi(*hub, "GET", "/api/auth/pairing-requests", nullptr, memberTok.c_str(), false, 13500ULL).status ==
           403U);
    assert(callApi(*hub, "POST", "/api/unknown-admin-route", "{}", memberTok.c_str(), false, 13500ULL).status == 403U);

    // Guest can log out OWN session; admin can revoke member session.
    assert(callApi(*hub, "POST", "/api/auth/logout", nullptr, guestTok.c_str(), false, 13600ULL).status == 200U);
    assert(callApi(*hub, "GET", "/api/devices", nullptr, guestTok.c_str(), false, 13700ULL).status == 401U);
    assert(callApi(*hub, "POST", "/api/auth/logout", ("{\"sessionId\":\"" + memberSid + "\"}").c_str(), adminTok.c_str(),
                   false, 13800ULL)
               .status == 200U);
    assert(callApi(*hub, "GET", "/api/devices", nullptr, memberTok.c_str(), false, 13900ULL).status == 401U);

    // 8. Provisioning interface enforcement & attempt rate limiting / lockout (Defect #8).
    assert(haus_auth_begin_softap(&hub->auth, 20000ULL, 900000ULL, false));
    std::string validProv =
        std::string("{\"ssid\":\"Home\",\"password\":\"pass123456\",\"pop\":\"") + hub->auth.identity.setup_pop + "\"}";
    // STA/non-SoftAP unauthenticated request refused even with valid PoP!
    assert(callApi(*hub, "POST", "/api/provisioning/wifi", validProv.c_str(), nullptr, false, 20100ULL).status == 403U);
    // 5 failed PoP attempts on SoftAP trigger backoff & full provisioning lockout!
    std::uint64_t t = 21000ULL;
    for (int i = 0; i < 4; ++i) {
        auto r = callApi(*hub, "POST", "/api/provisioning/wifi",
                         "{\"ssid\":\"Home\",\"password\":\"pass\",\"pop\":\"11111111\"}", nullptr, true, t);
        assert(r.status == 403U);
        // Immediate retry hits 429 rate_limited.
        assert(callApi(*hub, "POST", "/api/provisioning/wifi",
                       "{\"ssid\":\"Home\",\"password\":\"pass\",\"pop\":\"11111111\"}", nullptr, true, t + 100ULL)
                   .status == 429U);
        t += 70000ULL;
    }
    // 5th bad attempt locks out & closes SoftAP window!
    assert(callApi(*hub, "POST", "/api/provisioning/wifi",
                   "{\"ssid\":\"Home\",\"password\":\"pass\",\"pop\":\"11111111\"}", nullptr, true, t)
               .status == 429U);
    assert(hub->auth.prov_state == HAUS_PROV_UNPROVISIONED);

    // 9. Refresh token replay revokes the entire compromised session!
    std::string ref1Body = "{\"sessionId\":\"" + adminSid + "\",\"refreshToken\":\"" + adminRef + "\"}";
    auto ref1 = callApi(*hub, "POST", "/api/auth/refresh", ref1Body.c_str(), nullptr, false, t + 1000ULL);
    assert(ref1.status == 200U);
    const std::string newAdminTok = jsonField(ref1, "sessionToken");
    assert(callApi(*hub, "GET", "/api/auth/session", nullptr, newAdminTok.c_str(), false, t + 1100ULL).status == 200U);
    // Replaying the old refresh token MUST fail AND revoke the entire session (even newAdminTok dies)!
    assert(callApi(*hub, "POST", "/api/auth/refresh", ref1Body.c_str(), nullptr, false, t + 1200ULL).status == 401U);
    assert(callApi(*hub, "GET", "/api/auth/session", nullptr, newAdminTok.c_str(), false, t + 1300ULL).status == 401U);

    haus_hub_shutdown(hub);
    delete hub;
}

void testRebootSafeSessionExpiry() {
    // A. Untrusted wall-clock: uptime elapsed before reboot deducts from remaining TTL across reboots.
    NorFlash dom(4096U, 6U), jnl(512U, 4U);
    auto cfg = makeCfg(dom, jnl);
    auto *hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    auto ch = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Owner\"}", nullptr, false, 1000ULL);
    std::string confBody = "{\"sessionId\":\"" + jsonField(ch, "sessionId") + "\",\"setupPop\":\"" +
                           hub->auth.identity.setup_pop + "\",\"nonce\":\"" + jsonField(ch, "nonce") +
                           "\",\"clientId\":\"c1\",\"expectedHubId\":\"" + hub->auth.identity.hub_id +
                           "\",\"expectedHomeId\":\"" + hub->auth.identity.home_id + "\"}";
    auto conf = callApi(*hub, "POST", "/api/auth/confirm", confBody.c_str(), nullptr, false, 1000ULL);
    auto paired = callApi(*hub, "POST", "/api/auth/pair",
                          ("{\"grantId\":\"" + jsonField(conf, "grantId") + "\"}").c_str(), nullptr, false, 1000ULL);
    assert(paired.status == 200U);
    const std::string tok = jsonField(paired, "sessionToken");

    // Advance clock 20 days before clean shutdown -> remaining_ttl_ms persisted as 10 days.
    const std::uint64_t dayMs = 24ULL * 3600ULL * 1000ULL;
    (void)haus_clock_advance_mono(&hub->clock, 1000ULL + 20ULL * dayMs);
    haus_hub_shutdown(hub);
    delete hub;

    // Reboot with mono_ms reset to 1000! Must stay valid at +5 days, expire at +11 days!
    hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    assert(callApi(*hub, "GET", "/api/auth/session", nullptr, tok.c_str(), false, 1000ULL + 5ULL * dayMs).status ==
           200U);
    assert(callApi(*hub, "GET", "/api/auth/session", nullptr, tok.c_str(), false, 1000ULL + 11ULL * dayMs).status ==
           401U);
    // Also expires if boot_count exceeds HAUS_AUTH_MAX_UNTRUSTED_BOOTS without NTP!
    haus_auth_attach_clock(&hub->auth, &hub->clock, HAUS_AUTH_MAX_UNTRUSTED_BOOTS + 5U, 2000ULL);
    assert(callApi(*hub, "GET", "/api/auth/session", nullptr, tok.c_str(), false, 2000ULL).status == 401U);
    haus_hub_shutdown(hub);
    delete hub;

    // B. Trusted wall-clock: expires accurately after 31-day power-off even with mono_ms = 1000!
    NorFlash dom2(4096U, 6U), jnl2(512U, 4U);
    auto cfg2 = makeCfg(dom2, jnl2);
    hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg2, 1000ULL));
    const std::int64_t baseUtc = 1780000000LL;
    assert(haus_clock_sync_wall(&hub->clock, baseUtc));
    auto chW = callApi(*hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Owner\"}", nullptr, false, 1000ULL);
    std::string confWBody = "{\"sessionId\":\"" + jsonField(chW, "sessionId") + "\",\"setupPop\":\"" +
                            hub->auth.identity.setup_pop + "\",\"nonce\":\"" + jsonField(chW, "nonce") +
                            "\",\"clientId\":\"c2\",\"expectedHubId\":\"" + hub->auth.identity.hub_id +
                            "\",\"expectedHomeId\":\"" + hub->auth.identity.home_id + "\"}";
    auto confW = callApi(*hub, "POST", "/api/auth/confirm", confWBody.c_str(), nullptr, false, 1000ULL);
    auto pairW = callApi(*hub, "POST", "/api/auth/pair",
                         ("{\"grantId\":\"" + jsonField(confW, "grantId") + "\"}").c_str(), nullptr, false, 1000ULL);
    assert(pairW.status == 200U);
    const std::string wallTok = jsonField(pairW, "sessionToken");
    haus_hub_shutdown(hub);
    delete hub;

    hub = new haus_hub_t{};
    assert(haus_hub_boot(hub, &cfg2, 1000ULL));
    // NTP syncs 31 days later -> expired IMMEDIATELY even though uptime is only 1s!
    assert(haus_clock_sync_wall(&hub->clock, baseUtc + 31LL * 86400LL));
    assert(callApi(*hub, "GET", "/api/auth/session", nullptr, wallTok.c_str(), false, 1000ULL).status == 401U);
    haus_hub_shutdown(hub);
    delete hub;
}

void testAuthFlashFailures() {
    NorFlash dom(4096U, 6U), jnl(512U, 4U);
    const auto cfg = makeCfg(dom, jnl);
    auto *hub = new haus_hub_t{};
    const auto restart = [&] {
        haus_hub_shutdown(hub);
        delete hub;
        dom.failWrites = false;
        hub = new haus_hub_t{};
        assert(haus_hub_boot(hub, &cfg, 1000ULL));
    };
    assert(haus_hub_boot(hub, &cfg, 1000ULL));
    assert(haus_auth_begin_softap(&hub->auth, 1000ULL, 60000ULL, false));
    const auto provision = std::string("{\"ssid\":\"Fixture\",\"password\":\"fixture-password\",\"pop\":\"") +
                           hub->auth.identity.setup_pop + "\"}";
    dom.failWrites = true;
    const auto rejected = callApi(*hub, "POST", "/api/provisioning/wifi", provision.c_str(), nullptr, true);
    assert(jsonField(rejected, "error") == "storage_failed");
    assert(!hub->auth.wifi.configured);
    assert(hub->auth.prov_state == HAUS_PROV_SOFTAP_ACTIVE);
    restart();
    assert(!hub->auth.wifi.configured);
    assert(haus_auth_begin_softap(&hub->auth, 1000ULL, 60000ULL, false));
    assert(callApi(*hub, "POST", "/api/provisioning/wifi", provision.c_str(), nullptr, true).status == 200U);
    restart();
    assert(hub->auth.wifi.configured && std::string_view(hub->auth.wifi.ssid) == "Fixture");

    const auto ch = callApi(*hub, "POST", "/api/auth/challenge");
    const auto confirmation = "{\"sessionId\":\"" + jsonField(ch, "sessionId") + "\",\"setupPop\":\"" +
                              hub->auth.identity.setup_pop + "\",\"nonce\":\"" + jsonField(ch, "nonce") +
                              "\",\"clientId\":\"fixture\",\"expectedHubId\":\"" + hub->auth.identity.hub_id +
                              "\",\"expectedHomeId\":\"" + hub->auth.identity.home_id + "\"}";
    const auto grant = callApi(*hub, "POST", "/api/auth/confirm", confirmation.c_str());
    const auto paired = callApi(*hub, "POST", "/api/auth/pair",
                                ("{\"grantId\":\"" + jsonField(grant, "grantId") + "\"}").c_str());
    assert(paired.status == 200U);
    const auto sid = jsonField(paired, "sessionId");
    const auto token = jsonField(paired, "sessionToken");
    const auto refresh = jsonField(paired, "refreshToken");
    const auto refreshBody = "{\"sessionId\":\"" + sid + "\",\"refreshToken\":\"" + refresh + "\"}";
    const auto canAuthenticate = [&](const std::string &bearer) {
        return callApi(*hub, "GET", "/api/auth/session", nullptr, bearer.c_str()).status == 200U;
    };

    dom.failWrites = true;
    assert(callApi(*hub, "POST", "/api/auth/refresh", refreshBody.c_str()).status != 200U);
    assert(canAuthenticate(token));
    assert(callApi(*hub, "POST", "/api/auth/logout", nullptr, token.c_str()).status != 200U);
    assert(canAuthenticate(token));
    restart();
    assert(canAuthenticate(token));
    const auto rotated = callApi(*hub, "POST", "/api/auth/refresh", refreshBody.c_str());
    assert(rotated.status == 200U);
    const auto rotatedToken = jsonField(rotated, "sessionToken");
    assert(!canAuthenticate(token) && canAuthenticate(rotatedToken));

    // Even if the revocation marker fails, replay immediately blocks this session in RAM.
    dom.failWrites = true;
    assert(callApi(*hub, "POST", "/api/auth/refresh", refreshBody.c_str()).status == 401U);
    assert(!canAuthenticate(rotatedToken));
    dom.failWrites = false;
    haus_auth_tick(&hub->auth, 11000ULL);
    assert(haus_domain_get(&hub->store, HAUS_REC_SESSION, sid.c_str(), nullptr, 0U, nullptr, nullptr) ==
           HAUS_STORE_ERR_NOT_FOUND);
    restart();
    assert(!canAuthenticate(rotatedToken));
    haus_hub_shutdown(hub);
    delete hub;
}

} // namespace

int main() {
    testAllNineAuthDefects();
    testRebootSafeSessionExpiry();
    testAuthFlashFailures();
    std::printf("auth security: PASS (Wave 1 invariants, uptime expiry, and flash fault recovery)\n");
    return 0;
}
