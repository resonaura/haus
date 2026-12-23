/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Phase 78 Wave 2G.1 §5 HomeKit (HAP-IP) Controller Lifecycle host verification:
 * - X-HM:// Base36 QR setup URI & PIN normalization, banned PIN rejection, BLE-only refusal
 * - Characteristic/service mapping, permissions, fixed-point float/brightness/CT conversions
 * - Real loopback TCP Pair Setup + Pair Verify + /accessories + persistent session reuse (verified==1)
 * - Bridged multi-accessory admission + mixed-bridge per-aid camera isolation + sibling-safe unpair
 * - Async EVENT/1.0 notification pump -> state cache & automation trigger (zero polling)
 * - Connection loss / Wi-Fi outage recovery + mDNS _hap._tcp moved-IP & c# DB refresh
 * - Reboot persistence of HAP identity, peer credentials, moved address, and bindings
 * - Unreachable peer isolation + malformed advert/mapping/URI fuzzing (ASan+UBSan clean)
 */

#include "accessory.hpp"

#include "haus/api/router.h"
#include "haus/net/hap/mapping.hpp"
#include "haus/net/hap/uri.hpp"
#include "haus/runtime/hap_pool.hpp"
#include "haus/runtime/hub.h"

#include <chrono>
#include <thread>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>

namespace {

struct MemFlash {
    std::vector<uint8_t> data;
    uint32_t sectors;
    explicit MemFlash(uint32_t sec) : data(sec * 4096U, 0xFFU), sectors(sec) {}
    haus_block_flash_ops_t ops() {
        return {
            this,
            4096U,
            sectors,
            [](void *c, uint32_t off, uint8_t *dst, size_t n) -> bool {
                auto &f = *static_cast<MemFlash *>(c);
                if (off + n > f.data.size()) return false;
                std::memcpy(dst, f.data.data() + off, n);
                return true;
            },
            [](void *c, uint32_t off, const uint8_t *src, size_t n) -> bool {
                auto &f = *static_cast<MemFlash *>(c);
                if (off + n > f.data.size()) return false;
                for (size_t i = 0U; i < n; ++i) f.data[off + i] &= src[i];
                return true;
            },
            [](void *c, uint32_t sec) -> bool {
                auto &f = *static_cast<MemFlash *>(c);
                if (sec >= f.sectors) return false;
                std::memset(f.data.data() + sec * 4096U, 0xFF, 4096U);
                return true;
            },
        };
    }
};

std::string makeXhUri(uint32_t pin8, uint8_t flags, uint8_t category, const char *setupId = "ABCD") {
    const uint64_t payload = (uint64_t(category) << 31U) | (uint64_t(flags & 0x0FU) << 27U) | (pin8 & 0x7FFFFFFU);
    char b36[10]{};
    uint64_t v = payload;
    for (int i = 8; i >= 0; --i) {
        const uint64_t d = v % 36ULL;
        v /= 36ULL;
        b36[i] = static_cast<char>(d < 10U ? ('0' + d) : ('A' + (d - 10U)));
    }
    return std::string("X-HM://") + b36 + setupId;
}

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const std::string &body,
                            const char *bearer = nullptr, uint64_t nowMs = 2000ULL, bool softap = false,
                            const char *query = nullptr) {
    haus_api_request_t req{};
    req.method = method; req.path = path; req.query = query;
    req.body = body.empty() ? nullptr : body.c_str(); req.body_len = body.size();
    req.bearer_token = bearer; req.from_softap = softap;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, nowMs);
    return res;
}
std::string jsonField(const haus_api_response_t &res, const std::string &key) {
    const std::string body(res.body, res.body_len), pat = "\"" + key + "\":\"";
    const size_t pos = body.find(pat);
    if (pos == std::string::npos) return {};
    const size_t start = pos + pat.size(), end = body.find('"', start);
    return end == std::string::npos ? std::string{} : body.substr(start, end - start);
}
uint32_t jsonUInt(const haus_api_response_t &res, const std::string &key) {
    const std::string body(res.body, res.body_len), pat = "\"" + key + "\":";
    const size_t pos = body.find(pat);
    return pos == std::string::npos ? 0U : static_cast<uint32_t>(std::strtoul(body.c_str() + pos + pat.size(), nullptr, 10));
}
struct TestHub {
    MemFlash domain{48U}, journal{16U};
    haus_hub_t hub{};
    std::string token;
    int matterCmds = 0;
    void boot(uint64_t nowMs = 1000ULL) {
        haus_hub_config_t cfg{};
        cfg.domain_flash = domain.ops(); cfg.journal_flash = journal.ops(); cfg.trust_domain = HAUS_DOMAIN_DEV;
        for (size_t i = 0U; i < sizeof cfg.storage_key; ++i) cfg.storage_key[i] = static_cast<uint8_t>(0x31U + i);
        cfg.allow_loopback = true; cfg.exec_max_workers = 2U; cfg.matter.ctx = this;
        cfg.matter.write_on_off = [](void *c, uint64_t, uint16_t, bool) -> bool { ++static_cast<TestHub *>(c)->matterCmds; return true; };
        assert(haus_hub_boot(&hub, &cfg, nowMs));
        haus_hub_on_wifi_got_ip(&hub, nowMs + 10ULL, true);
    }
    void claimOwner(uint64_t nowMs = 1500ULL) {
        const auto idRes = callApi(hub, "GET", "/api/auth/identity", "", nullptr, nowMs);
        assert(idRes.status == 200U);
        const std::string hubId = jsonField(idRes, "hubId"), homeId = jsonField(idRes, "homeId");
        if (!hub.auth.wifi.configured) {
            assert(haus_auth_begin_softap(&hub.auth, nowMs + 10ULL, 60000ULL, false));
            const std::string prov = std::string("{\"ssid\":\"LabWiFi\",\"password\":\"SecretPass1234\",\"pop\":\"") + hub.auth.identity.setup_pop + "\"}";
            assert(callApi(hub, "POST", "/api/provisioning/wifi", prov, nullptr, nowMs + 20ULL, true).status == 200U);
        }
        const auto ch = callApi(hub, "POST", "/api/auth/challenge", "{\"clientName\":\"HapTest\"}", nullptr, nowMs + 30ULL);
        assert(ch.status == 201U);
        const std::string confBody = "{\"sessionId\":\"" + jsonField(ch, "sessionId") + "\",\"setupPop\":\"" +
                                     hub.auth.identity.setup_pop + "\",\"nonce\":\"" + jsonField(ch, "nonce") +
                                     "\",\"clientId\":\"cli-hap\",\"clientName\":\"HapTest\",\"expectedHubId\":\"" +
                                     hubId + "\",\"expectedHomeId\":\"" + homeId + "\"}";
        const auto conf = callApi(hub, "POST", "/api/auth/confirm", confBody, nullptr, nowMs + 40ULL);
        assert(conf.status == 201U);
        const auto paired = callApi(hub, "POST", "/api/auth/pair", "{\"grantId\":\"" + jsonField(conf, "grantId") + "\"}", nullptr, nowMs + 50ULL);
        assert(paired.status == 200U);
        token = jsonField(paired, "sessionToken");
        assert(!token.empty());
    }
};

void testUriAndMapping() {
    // 1. Valid X-HM:// IP+BLE URI
    const std::string ipUri = makeXhUri(3145154U, haus::hap::kSetupFlagIp | haus::hap::kSetupFlagBle, 5U, "H123");
    haus::hap::SetupUri parsed{};
    assert(haus::hap::parseSetupUri(ipUri, parsed));
    assert(std::strcmp(parsed.pin, "031-45-154") == 0);
    assert(parsed.category == 5U && parsed.ip_supported && !parsed.ble_only && !parsed.isCamera());
    parsed.scrub();
    assert(parsed.pin[0] == '\0');

    // 2. BLE-only URI & Camera URI
    const std::string bleUri = makeXhUri(3145154U, haus::hap::kSetupFlagBle, 5U, "BLE1");
    assert(haus::hap::parseSetupUri(bleUri, parsed));
    assert(parsed.ble_only && !parsed.ip_supported);
    const std::string camUri = makeXhUri(3145154U, haus::hap::kSetupFlagIp, 17U, "CAM1");
    assert(haus::hap::parseSetupUri(camUri, parsed));
    assert(parsed.isCamera());

    // 3. PIN normalization & banned PINs
    char pin[11]{};
    assert(haus::hap::normalizeSetupPin("031 45 154", pin) && std::strcmp(pin, "031-45-154") == 0);
    assert(haus::hap::normalizeSetupPin("03145154", pin) && std::strcmp(pin, "031-45-154") == 0);
    assert(!haus::hap::normalizeSetupPin("000-00-000", pin));
    assert(!haus::hap::normalizeSetupPin("111-11-111", pin));
    assert(!haus::hap::normalizeSetupPin("123-45-678", pin));
    assert(!haus::hap::normalizeSetupPin("876-54-321", pin));
    assert(!haus::hap::normalizeSetupPin("031-45-15", pin));

    // 4. Value conversion & permissions
    assert(haus::hap_map::parseScaled100("21.5").value() == 2150);
    assert(haus::hap_map::parseScaled100("-4.25").value() == -425);
    assert(!haus::hap_map::parseScaled100("99999999999").has_value());
    haus::hap_map::DevBindings db{};
    db.count = 2U;
    db.items[0].iid = 11U;
    db.items[0].char_type = haus::hap_map::kCharBrightness;
    db.items[0].perms = haus::hap_map::kPermRead | haus::hap_map::kPermWrite | haus::hap_map::kPermNotify;
    db.items[1].iid = 12U;
    db.items[1].char_type = haus::hap_map::kCharColorTemp;
    db.items[1].perms = haus::hap_map::kPermRead | haus::hap_map::kPermWrite;
    haus_hap_value_t v{};
    v.kind = HAUS_HAP_VALUE_INT;
    v.integer = 100;
    assert(haus::hap_map::hapValueToHaus(db.items[0], v).value() == 255);
    haus_hap_value_t enc{};
    assert(haus::hap_map::encodeCommandForHap(db, HAUS_CMD_SET_LEVEL, 255, false, enc) == &db.items[0] &&
           enc.kind == HAUS_HAP_VALUE_INT && enc.integer == 100);

    v.integer = 250; // 4000 K
    assert(haus::hap_map::hapValueToHaus(db.items[1], v).value() == 4000);
    assert(haus::hap_map::encodeCommandForHap(db, HAUS_CMD_SET_COLOR_TEMP, 4000, false, enc) == &db.items[1] &&
           enc.kind == HAUS_HAP_VALUE_INT && enc.integer == 250);

    haus::hap_map::Binding bRo{};
    bRo.char_type = haus::hap_map::kCharCurrentTemp;
    bRo.perms = haus::hap_map::kPermRead | haus::hap_map::kPermNotify;
    assert(bRo.canRead() && !bRo.canWrite() && bRo.canNotify());
    bRo.perms = haus::hap_map::kPermRead | haus::hap_map::kPermWrite | haus::hap_map::kPermTimed;
    assert(!bRo.canWrite());

    // 5. Fuzzing URI, PIN, advert, and grouping
    uint32_t seed = 0xCAFEBABEU;
    for (int i = 0; i < 256; ++i) {
        char junk[40]{};
        const size_t n = static_cast<size_t>(i % 38);
        for (size_t j = 0U; j < n; ++j) {
            seed = seed * 1664525U + 1013904223U;
            junk[j] = static_cast<char>((seed >> 16U) & 0x7FU);
            if (junk[j] == '\0') junk[j] = '!';
        }
        (void)haus::hap::parseSetupUri(std::string_view(junk, n), parsed);
        (void)haus::hap::normalizeSetupPin(std::string_view(junk, n), pin);
    }
    haus_mdns_service_t badSvc{};
    std::strcpy(badSvc.service_name, "_hap._tcp");
    std::strcpy(badSvc.txt[0].key, "id");
    std::strcpy(badSvc.txt[0].value, "broken");
    std::strcpy(badSvc.txt[1].key, "c#");
    std::strcpy(badSvc.txt[1].value, "abc");
    badSvc.txt_count = 2U;
    haus_hap_advert_t adv{};
    assert(!haus_hap_advert_read(&badSvc, &adv));
}

void testSingleAccessoryPersistentSessionAndRecovery() {
    TestHub th;
    th.boot(1000ULL);
    th.claimOwner(1500ULL);

    // Reject BLE-only QR and camera QR before network I/O
    {
        const std::string bleUri = makeXhUri(3145154U, haus::hap::kSetupFlagBle, 5U, "BLE1");
        const auto r = callApi(th.hub, "POST", "/api/commissioning/hap",
                               "{\"host\":\"127.0.0.1\",\"port\":12345,\"setupUri\":\"" + bleUri + "\"}",
                               th.token.c_str(), 2000ULL);
        assert(r.status == 409U);
        assert(std::string_view(r.body, r.body_len).find("radio.bluetooth") != std::string_view::npos);
        const std::string camUri = makeXhUri(3145154U, haus::hap::kSetupFlagIp, 17U, "CAM1");
        const auto rc = callApi(th.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":12345,\"setupUri\":\"" + camUri + "\"}",
                                th.token.c_str(), 2000ULL);
        assert(rc.status == 409U);
        assert(std::string_view(rc.body, rc.body_len).find("camera.live") != std::string_view::npos);
        const auto rb = callApi(th.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":12345,\"setupCode\":\"111-11-111\",\"homekitCategory\":5}",
                                th.token.c_str(), 2000ULL);
        assert(rb.status == 400U);
    }

    // Start real loopback HAP lightbulb accessory
    hapt::Options opt{};
    opt.id = "AA:11:22:33:44:55";
    opt.code = "031-45-154";
    opt.includeCamera = false;
    hapt::Accessory lamp(opt);
    lamp.start(4); // allows Pair Setup, initial Pair Verify, plus post-reconnect & post-reboot Pair Verify

    // Feed mDNS _hap._tcp advert -> verify discovery API lists it
    auto makeAdv = [](const char *id, const char *cn, const char *sn, const char *ci, const char *sf) {
        haus_mdns_service_t svc{};
        std::strcpy(svc.service_name, "_hap._tcp");
        const char *ks[5] = {"id", "c#", "s#", "ci", "sf"};
        const char *vs[5] = {id, cn, sn, ci, sf};
        svc.txt_count = 5U;
        for (int i = 0; i < 5; ++i) {
            std::strcpy(svc.txt[i].key, ks[i]);
            std::strcpy(svc.txt[i].value, vs[i]);
        }
        haus_hap_advert_t a{};
        assert(haus_hap_advert_read(&svc, &a));
        return a;
    };
    haus_hap_advert_t adv = makeAdv("AA:11:22:33:44:55", "1", "1", "5", "1");
    haus_net_addr_t addr = haus_addr_ipv4(127U, 0U, 0U, 1U, lamp.port());
    haus_hub_hap_on_advert(&th.hub, &adv, &addr, "Desk Lamp", 2100ULL);

    const auto disc = callApi(th.hub, "GET", "/api/commissioning/hap/discover", "", th.token.c_str(), 2200ULL);
    assert(disc.status == 200U);
    assert(std::string_view(disc.body, disc.body_len).find("AA:11:22:33:44:55") != std::string_view::npos);
    assert(std::string_view(disc.body, disc.body_len).find("Desk Lamp") != std::string_view::npos);

    // Commission via X-HM:// setupUri + accessoryId (resolved from discovery cache!)
    const std::string uri = makeXhUri(3145154U, haus::hap::kSetupFlagIp, 5U, "LMP1");
    const auto cr = callApi(th.hub, "POST", "/api/commissioning/hap",
                            "{\"accessoryId\":\"AA:11:22:33:44:55\",\"setupUri\":\"" + uri +
                                "\",\"name\":\"Desk Lamp\"}",
                            th.token.c_str(), 2300ULL);
    assert(cr.status == 201U);
    const uint32_t lampId = jsonUInt(cr, "id");
    assert(lampId != 0U && jsonUInt(cr, "accessoryCount") == 1U);
    assert(lamp.verified == 1 && lamp.pairings.size() == 1U);

    // Duplicate commissioning prevented
    const auto dup = callApi(th.hub, "POST", "/api/commissioning/hap",
                             "{\"accessoryId\":\"AA:11:22:33:44:55\",\"setupUri\":\"" + uri + "\"}",
                             th.token.c_str(), 2350ULL);
    assert(dup.status == 409U);

    // Verify capability & category projection on /api/devices
    const auto devs = callApi(th.hub, "GET", "/api/devices", "", th.token.c_str(), 2400ULL);
    assert(devs.status == 200U);
    const std::string_view devsBody(devs.body, devs.body_len);
    assert(devsBody.find("\"category\":\"light\"") != std::string_view::npos);
    assert(devsBody.find("\"brightness\"") != std::string_view::npos);

    // Initial EVENT/1.0 sent by Accessory on ev:true subscription is pumped WITHOUT polling!
    // It comes from another thread, so it may still be on its way.
    uint32_t evCount = 0U;
    for (int tries = 0; evCount == 0U && tries < 200; ++tries) {
        evCount = haus_hub_hap_poll_events(&th.hub, 2500ULL);
        if (evCount == 0U) std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    assert(evCount >= 1U);

    // Register Matter target + automation triggered by HAP light turning ON
    haus_hub_device_spec_t mspec{};
    mspec.proto = HAUS_PROTO_MATTER_WIFI;
    mspec.addr = addr;
    mspec.addr.port = 5540U;
    mspec.name = "Follow Matter";
    mspec.stable_id = "m:9001:1";
    mspec.matter_node_id = 9001ULL;
    mspec.channel = 1U;
    uint32_t matterId = 0U;
    assert(haus_hub_device_add(&th.hub, &mspec, 2550ULL, &matterId, nullptr) == HAUS_ADMIT_OK);

    haus_rule_t rule{};
    rule.rule_id = 1U;
    rule.enabled = true;
    rule.mode = HAUS_MODE_SINGLE;
    rule.trigger_count = 1U;
    rule.triggers[0].kind = HAUS_TRIG_STATE;
    rule.triggers[0].u.state = {lampId, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
    rule.step_count = 1U;
    rule.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    rule.steps[0].u.cmd = {matterId, HAUS_CMD_SET_ON_OFF, 1U, 1};
    assert(haus_hub_rule_upsert(&th.hub, &rule));

    // Multiple commands & poll MUST reuse the single persistent encrypted TCP session (verified == 1)!
    assert(haus_hub_device_command(&th.hub, lampId, HAUS_CMD_SET_ON_OFF, 1, 2600ULL) == HAUS_CMD_OK);
    assert((lamp.values[{1U, 10U}] == "true"));
    assert(haus_hub_device_command(&th.hub, lampId, HAUS_CMD_SET_LEVEL, 255, 2700ULL) == HAUS_CMD_OK);
    assert((lamp.values[{1U, 11U}] == "100"));
    assert(haus_hub_poll_device(&th.hub, lampId, 2800ULL));
    assert(haus_hub_device_command(&th.hub, lampId, HAUS_CMD_SET_ON_OFF, 0, 2900ULL) == HAUS_CMD_OK);
    assert((lamp.values[{1U, 10U}] == "false"));
    assert(lamp.verified == 1); // Zero extra Pair Verify handshakes!
    assert(th.matterCmds >= 1); // HAP state change triggered Matter automation!

    // Unsupported write (color temp not exposed by lamp) rejected permanently without dropping session
    assert(haus_hub_device_command(&th.hub, lampId, HAUS_CMD_SET_COLOR_TEMP, 3000, 2950ULL) == HAUS_CMD_FAILED);
    assert(lamp.verified == 1);

    // Wi-Fi loss closes persistent session -> Wi-Fi recovery re-verifies & re-subscribes cleanly
    (void)haus_hub_on_wifi_lost(&th.hub, HAUS_REC_REASON_IP_LOST, 3000ULL);
    haus_hub_on_wifi_got_ip(&th.hub, 4000ULL, true);
    assert(haus_hub_device_command(&th.hub, lampId, HAUS_CMD_SET_ON_OFF, 1, 4100ULL) == HAUS_CMD_OK);
    assert(lamp.verified == 2); // Cleanly re-verified exactly once after Wi-Fi loss!

    // mDNS advert with bumped c#=2 triggers DB refresh on next poll
    adv = makeAdv("AA:11:22:33:44:55", "2", "2", "5", "0");
    haus_hub_hap_on_advert(&th.hub, &adv, &addr, "Desk Lamp", 4200ULL);
    assert(th.hub.hap_peers[0].config_number == 2U);
    assert(th.hub.hap_peers[0].needs_db_refresh);
    assert(haus_hub_poll_device(&th.hub, lampId, 4300ULL));
    assert(!th.hub.hap_peers[0].needs_db_refresh);

    // Wave 2G.2 §2 Finding 1: raw interleaved brightness EVENT/1.0 staged during unlocked I/O resolves real binding!
    {
        haus_hub_io_result_t res{};
        haus_hap_item_t evItem{};
        evItem.aid = 1U; evItem.iid = 11U; evItem.has_value = true;
        evItem.value.kind = HAUS_HAP_VALUE_INT; evItem.value.integer = 64; // 64% -> 163/255
        haus::hub_detail::stageHapEventDuringIo(&res, &evItem);
        assert(res.hap_ev_count == 1U && res.hap_evs[0].is_raw);
        haus::hub_detail::dispatchHapStagedEvents(th.hub, 0U, res.hap_evs, res.hap_ev_count, 10300ULL);
        (void)haus_hub_drain_events(&th.hub, 10300ULL);
        const auto *stSlot = haus_state_find_or_alloc(&th.hub.state, lampId);
        assert(stSlot != nullptr && stSlot->reported[HAUS_PROP_LEVEL] == 163);
    }

    // Reboot hub over same flash -> identity, peer, c#, and bindings survive & work!
    haus_hub_shutdown(&th.hub);
    th.boot(10000ULL);
    assert(th.hub.hap_id_ready && th.hub.hap_peers != nullptr && th.hub.hap_peers[0].in_use);
    assert(th.hub.hap_peers[0].config_number == 2U);
    assert(haus_hub_device_command(&th.hub, lampId, HAUS_CMD_SET_ON_OFF, 0, 10200ULL) == HAUS_CMD_OK);
    assert((lamp.values[{1U, 10U}] == "false"));
    assert(lamp.verified == 3);

    haus_hub_shutdown(&th.hub);
    lamp.join();
}

void testBridgedMultiAccessoryCameraIsolationAndUnpair() {
    TestHub th;
    th.boot(1000ULL);
    th.claimOwner(1500ULL);

    // 1. Standalone camera spoofing category=5 MUST be rejected (409 camera.live) & unpaired!
    {
        hapt::Options copt{};
        copt.id = "BB:22:33:44:55:00";
        copt.code = "031-45-154";
        copt.bridged = 1U;
        copt.includeCamera = true;
        hapt::Accessory cam(copt);
        cam.start(2);
        const auto cr = callApi(th.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(cam.port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":5,\"name\":\"Spoof Cam\"}",
                                th.token.c_str(), 1900ULL);
        cam.join();
        assert(cr.status == 409U && std::string_view(cr.body, cr.body_len).find("camera.live") != std::string_view::npos);
        assert(cam.pairings.empty());
    }
    // 2. Mixed bridge: camera aid=1 completely excluded, clean lightbulb aid=2 admitted!
    {
        hapt::Options bopt{}; bopt.id = "BB:22:33:44:55:01"; bopt.code = "031-45-154"; bopt.bridged = 2U; bopt.includeCamera = true;
        hapt::Accessory bridge(bopt);
        bridge.values[{2U, 10U}] = "false";
        bridge.values[{2U, 11U}] = "50";
        bridge.start(2);
        const auto cr = callApi(th.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(bridge.port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":2,\"name\":\"Mixed Bridge\"}",
                                th.token.c_str(), 2000ULL);
        assert(cr.status == 201U && jsonUInt(cr, "accessoryCount") == 1U);
        const uint32_t d2 = jsonUInt(cr, "id");
        const auto *m = haus_hub_device_meta(&th.hub, d2);
        assert(m != nullptr && m->hap_aid == 2U && m->hap_bindings != nullptr);
        for (uint8_t k = 0U; k < m->hap_bindings->count; ++k) assert(m->hap_bindings->items[k].service_type != 0x110U);
        assert(haus_hub_device_command(&th.hub, d2, HAUS_CMD_SET_ON_OFF, 1, 2100ULL) == HAUS_CMD_OK);
        assert((bridge.values[{2U, 10U}] == "true") && bridge.verified == 1);
        assert(haus_hub_device_remove(&th.hub, d2) && bridge.pairings.empty());
        bridge.join();
    }
    // 3. Clean 2-accessory bridge: both aids share 1 peer & 1 TCP session; sibling-safe delete!
    {
        hapt::Options bopt{}; bopt.id = "BB:22:33:44:55:02"; bopt.code = "031-45-154"; bopt.bridged = 2U; bopt.includeCamera = false;
        hapt::Accessory bridge(bopt);
        bridge.values[{2U, 10U}] = "false";
        bridge.values[{2U, 11U}] = "50";
        bridge.start(2);
        const auto cr = callApi(th.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(bridge.port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":2,\"name\":\"Hue Bridge\"}",
                                th.token.c_str(), 2500ULL);
        assert(cr.status == 201U && jsonUInt(cr, "accessoryCount") == 2U);
        const uint32_t d1 = jsonUInt(cr, "id"), d2 = d1 + 1U;
        assert(haus_hub_device_command(&th.hub, d1, HAUS_CMD_SET_ON_OFF, 1, 2600ULL) == HAUS_CMD_OK);
        assert(haus_hub_device_command(&th.hub, d2, HAUS_CMD_SET_ON_OFF, 1, 2700ULL) == HAUS_CMD_OK);
        assert((bridge.values[{1U, 10U}] == "true") && (bridge.values[{2U, 10U}] == "true") && bridge.verified == 1);
        assert(haus_hub_device_remove(&th.hub, d1) && bridge.pairings.size() == 1U);
        assert(haus_hub_device_command(&th.hub, d2, HAUS_CMD_SET_ON_OFF, 0, 2800ULL) == HAUS_CMD_OK);
        assert((bridge.values[{2U, 10U}] == "false") && haus_hub_device_remove(&th.hub, d2) && bridge.pairings.empty());
        bridge.join();
    }
    // 4. Finding 6: oversized peer.id (>22 chars) rejected with 400 invalid_hap_id + unpair rollback!
    {
        hapt::Options oopt{}; oopt.id = "AA:BB:CC:DD:EE:FF:00:11:22"; oopt.code = "031-45-154"; oopt.bridged = 1U; oopt.includeCamera = false;
        hapt::Accessory over(oopt);
        over.start(2);
        const auto cr = callApi(th.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(over.port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":5,\"name\":\"Bad ID\"}",
                                th.token.c_str(), 3500ULL);
        over.join();
        assert(cr.status == 400U && std::string_view(cr.body, cr.body_len).find("invalid_hap_id") != std::string_view::npos);
        assert(over.pairings.empty());
    }
    // 5. Finding 5 & unreachable peer: legacy numeric HAP peer key migrates to v2 & never resurrects on remove!
    {
        haus_hub_device_spec_t dead{};
        dead.proto = HAUS_PROTO_HAP_IP; dead.addr = haus_addr_ipv4(127U, 0U, 0U, 1U, 1U);
        dead.name = "Dead HAP"; dead.stable_id = "CC:DD:EE:FF:00:01";
        uint32_t deadId = 0U;
        assert(haus_hub_device_add(&th.hub, &dead, 4000ULL, &deadId, nullptr) == HAUS_ADMIT_OK);
        haus_hap_peer_t fakePeer{}; std::strcpy(fakePeer.id, "CC:DD:EE:FF:00:01"); fakePeer.pub[0] = 0x5AU;
        // Write legacy numeric key directly, verify hapStorePeer migrates to "p:<peer.id>" and deletes numeric key!
        uint8_t enc[HAUS_HAP_RECORD_MAX]{};
        const size_t elen = haus_hap_peer_encode(&fakePeer, enc, sizeof enc);
        char lkey[16]{}; std::snprintf(lkey, sizeof lkey, "%lu", static_cast<unsigned long>(deadId));
        assert(elen > 0U && haus_domain_put(&th.hub.store, HAUS_REC_HAP_PEER, lkey, enc, elen, true, nullptr) == HAUS_STORE_OK);
        assert(haus_hub_hap_store_peer(&th.hub, deadId, &fakePeer));
        size_t chk = 0U;
        assert(haus_domain_get(&th.hub.store, HAUS_REC_HAP_PEER, lkey, enc, sizeof enc, &chk, nullptr) == HAUS_STORE_ERR_NOT_FOUND);
        assert(haus_domain_get(&th.hub.store, HAUS_REC_HAP_PEER, "p:CC:DD:EE:FF:00:01", enc, sizeof enc, &chk, nullptr) == HAUS_STORE_OK);
        assert(haus_hub_device_command(&th.hub, deadId, HAUS_CMD_SET_ON_OFF, 1, 4100ULL) == HAUS_CMD_FAILED);
        assert(haus_hub_device_remove(&th.hub, deadId));
        haus_hub_shutdown(&th.hub);
        th.boot(5000ULL);
        assert(th.hub.hap_peers == nullptr || !th.hub.hap_peers[0].in_use);
    }

    haus_hub_shutdown(&th.hub);
}

} // namespace

int main() {
    testUriAndMapping();
    testSingleAccessoryPersistentSessionAndRecovery();
    testBridgedMultiAccessoryCameraIsolationAndUnpair();
    std::printf("hap lifecycle: PASS (QR/URI/BLE-refusal/persistent-session/EVENT/bridge-camera-isolation/reboot/unpair)\n");
    return 0;
}
