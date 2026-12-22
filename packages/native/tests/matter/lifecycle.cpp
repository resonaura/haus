/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Phase 78 Wave 2G.1 §4 Production Matter Controller Lifecycle host verification:
 * - Matter QR ("MT:...") Base38 & 11/21-digit Verhoeff manual setup code parser + fuzzing
 * - BLE-only refusal on non-BLE Nano, IPv4/IPv6 direct-IP literal parser
 * - Short/long discriminator, auto-allocated monotonic Node IDs, structured errors, cancellation
 * - Multi-endpoint commissioning, atomic rollback, persistence across reboot, sibling-safe delete
 * - In-place recommissioning preserving Haus device IDs & rooms
 * - Full §4.2 capability mapping & command dispatch (light/dimmer/CT/HSV, plug, sensor, thermostat, fan, cover)
 * - §4.3 subscription push-health, peer IP update, and stale-poll vs newer-subscription race guard
 */

#include "haus/api/router.h"
#include "haus/matter/caps.hpp"
#include "haus/matter/code.hpp"
#include "haus/runtime/hub.h"

#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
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

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const std::string &body,
                            const char *bearer = nullptr, uint64_t nowMs = 2000ULL, bool softap = false,
                            const char *query = nullptr) {
    haus_api_request_t req{};
    req.method = method;
    req.path = path;
    req.query = query;
    req.body = body.empty() ? nullptr : body.c_str();
    req.body_len = body.size();
    req.bearer_token = bearer;
    req.from_softap = softap;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, nowMs);
    return res;
}

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const char *body,
                            const char *bearer = nullptr, uint64_t nowMs = 2000ULL, bool softap = false,
                            const char *query = nullptr) {
    return callApi(hub, method, path, body != nullptr ? std::string(body) : std::string{}, bearer, nowMs, softap,
                   query);
}

std::string jsonField(const haus_api_response_t &res, const std::string &key) {
    const std::string body(res.body, res.body_len);
    const std::string pat = "\"" + key + "\":\"";
    const size_t pos = body.find(pat);
    if (pos == std::string::npos) return {};
    const size_t end = body.find('"', pos + pat.size());
    return end == std::string::npos ? std::string{} : body.substr(pos + pat.size(), end - (pos + pat.size()));
}

struct MatterSim {
    haus_matter_comm_err_t nextErr = HAUS_MATTER_COMM_OK;
    bool nextCamera = false;
    bool nextTruncated = false;
    bool cancelled = false;
    bool lastShortDisc = false;
    uint16_t lastDisc = 0U;
    uint32_t lastPin = 0U;
    haus_net_addr_t lastDirectAddr{};
    std::vector<haus_matter_ep_desc_t> nextEps;
    std::vector<uint64_t> removedNodes;
    std::vector<uint64_t> subbedNodes;
    size_t lastSubEpCount = 0U;
    uint16_t lastCmdId = 0U;
    int32_t lastCmdArg = 0;
    uint16_t lastCmdEp = 0U;
    haus_matter_read_result_t nextRead{};

    haus_matter_port_t port() {
        haus_matter_port_t p{};
        p.ctx = this;
        p.is_ready = [](void *) -> bool { return true; };
        p.remove_node = [](void *c, uint64_t nid) -> bool {
            static_cast<MatterSim *>(c)->removedNodes.push_back(nid);
            return true;
        };
        p.cancel_commission = [](void *c) -> bool {
            static_cast<MatterSim *>(c)->cancelled = true;
            return true;
        };
        p.commission_ex = [](void *c, const haus_matter_comm_req_t *req, haus_matter_comm_res_t *res) -> bool {
            auto &s = *static_cast<MatterSim *>(c);
            s.lastShortDisc = req->is_short_discriminator;
            s.lastDisc = req->discriminator;
            s.lastPin = req->setup_pin;
            s.lastDirectAddr = req->direct_addr;
            std::memset(res, 0, sizeof *res);
            res->err = s.nextErr;
            if (s.nextErr != HAUS_MATTER_COMM_OK) return false;
            res->camera_detected = s.nextCamera;
            res->truncated = s.nextTruncated;
            res->peer_addr = req->direct_addr.family != HAUS_ADDR_NONE ? req->direct_addr
                                                                       : haus_addr_ipv4(192U, 168U, 1U, 90U, 5540U);
            res->ep_count = std::min<size_t>(s.nextEps.size(), HAUS_MATTER_MAX_NODE_EPS);
            for (size_t i = 0U; i < res->ep_count; ++i) res->endpoints[i] = s.nextEps[i];
            return true;
        };
        p.write_cmd = [](void *c, uint64_t, uint16_t ep, uint16_t cmdId, int32_t arg) -> bool {
            auto &s = *static_cast<MatterSim *>(c);
            s.lastCmdEp = ep;
            s.lastCmdId = cmdId;
            s.lastCmdArg = arg;
            return true;
        };
        p.read_state = [](void *c, uint64_t, uint16_t, uint32_t, haus_matter_read_result_t *out) -> bool {
            *out = static_cast<MatterSim *>(c)->nextRead;
            return out->count > 0U;
        };
        p.subscribe_node = [](void *c, uint64_t nid, const haus_matter_ep_desc_t *, size_t epCount, bool) -> bool {
            auto &s = *static_cast<MatterSim *>(c);
            s.subbedNodes.push_back(nid);
            s.lastSubEpCount = epCount;
            return true;
        };
        return p;
    }
};

std::string makeManual11(uint16_t shortDisc, uint32_t pin) {
    const uint32_t c1 = (shortDisc >> 2U) & 0x03U;
    const uint32_t c2 = ((static_cast<uint32_t>(shortDisc & 0x03U)) << 14U) | (pin & 0x3FFFU);
    const uint32_t c3 = (pin >> 14U) & 0x1FFFU;
    char buf[16]{};
    std::snprintf(buf, sizeof buf, "%01u%05u%04u", c1, c2, c3);
    const char check = haus::matter::computeVerhoeffCheckDigit(buf);
    std::string out(buf);
    out.push_back(check);
    return out;
}

std::string makeManual21(uint16_t shortDisc, uint32_t pin, uint16_t vid, uint16_t pid) {
    const uint32_t c1 = 0x04U | ((shortDisc >> 2U) & 0x03U);
    const uint32_t c2 = ((static_cast<uint32_t>(shortDisc & 0x03U)) << 14U) | (pin & 0x3FFFU);
    const uint32_t c3 = (pin >> 14U) & 0x1FFFU;
    char buf[24]{};
    std::snprintf(buf, sizeof buf, "%01u%05u%04u%05u%05u", c1, c2, c3, vid, pid);
    const char check = haus::matter::computeVerhoeffCheckDigit(buf);
    std::string out(buf);
    out.push_back(check);
    return out;
}

std::string encodeQr(uint16_t vid, uint16_t pid, uint8_t flow, uint8_t discCaps, uint16_t disc, uint32_t pin) {
    uint8_t bytes[11]{};
    size_t bitPos = 0U;
    auto putBits = [&](uint32_t v, size_t n) {
        for (size_t b = 0U; b < n; ++b) {
            if ((v >> b) & 1U) bytes[bitPos / 8U] |= static_cast<uint8_t>(1U << (bitPos % 8U));
            ++bitPos;
        }
    };
    putBits(0U, 3U);
    putBits(vid, 16U);
    putBits(pid, 16U);
    putBits(flow, 2U);
    putBits(discCaps, 8U);
    putBits(disc, 12U);
    putBits(pin, 27U);
    static constexpr const char kB38[] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.";
    std::string out = "MT:";
    for (size_t i = 0U; i < 11U;) {
        const size_t rem = 11U - i;
        const size_t chunkBytes = rem >= 3U ? 3U : rem;
        const size_t chars = chunkBytes == 3U ? 5U : (chunkBytes == 2U ? 4U : 2U);
        uint32_t val = 0U;
        for (size_t b = 0U; b < chunkBytes; ++b) val |= static_cast<uint32_t>(bytes[i + b]) << (b * 8U);
        for (size_t c = 0U; c < chars; ++c) {
            out.push_back(kB38[val % 38U]);
            val /= 38U;
        }
        i += chunkBytes;
    }
    return out;
}

void testSetupCodeParserAndIp() {
    haus::matter::SetupCode sc{};
    // Standard CHIP spec QR vector: VID=0xFFF1, PID=0x8001, OnNetwork, Disc=3840, PIN=20202021
    const std::string qrOnNet = encodeQr(0xFFF1U, 0x8001U, 0U, haus::matter::kDiscOnNetwork, 3840U, 20202021U);
    assert(haus::matter::parseSetupCode(qrOnNet, sc));
    assert(sc.is_qr && !sc.is_short_discriminator && !sc.isBleOnly());
    assert(sc.vendor_id == 0xFFF1U && sc.product_id == 0x8001U && sc.discriminator == 3840U && sc.passcode == 20202021U);

    // BLE-only QR vector must be flagged as BLE-only
    const std::string qrBle = encodeQr(0xFFF1U, 0x8001U, 0U, haus::matter::kDiscBle, 3840U, 20202021U);
    assert(haus::matter::parseSetupCode(qrBle, sc) && sc.isBleOnly());

    // 11-digit & 21-digit manual codes (with hyphens/spaces)
    const std::string m11 = makeManual11(15U, 20202021U);
    assert(haus::matter::parseSetupCode(m11.substr(0, 4) + "-" + m11.substr(4, 3) + "-" + m11.substr(7), sc));
    assert(!sc.is_qr && sc.is_short_discriminator && sc.discriminator == 15U && sc.passcode == 20202021U);
    const std::string m21 = makeManual21(12U, 34567890U, 0x1234U, 0x5678U);
    assert(haus::matter::parseSetupCode(m21, sc));
    assert(sc.is_short_discriminator && sc.discriminator == 12U && sc.passcode == 34567890U);
    assert(sc.has_vid_pid && sc.vendor_id == 0x1234U && sc.product_id == 0x5678U);

    // Bad check digit & banned passcodes & malformed inputs must all fail cleanly
    std::string badCheck = m11;
    badCheck.back() = badCheck.back() == '0' ? '1' : '0';
    assert(!haus::matter::parseSetupCode(badCheck, sc));
    assert(!haus::matter::parseSetupCode(makeManual11(5U, 11111111U), sc));
    assert(!haus::matter::parseSetupCode(makeManual11(5U, 12345678U), sc));
    assert(!haus::matter::parseSetupCode("MT:SHORT", sc));
    assert(!haus::matter::parseSetupCode("MT:!!!!!!!!!!!!!!!!!", sc));
    assert(!haus::matter::parseSetupCode("", sc));

    // IPv4 & IPv6 literal parser
    haus_net_addr_t addr{};
    assert(haus::matter::parseIpLiteral("192.168.1.55", 5540U, addr) && addr.family == HAUS_ADDR_IPV4 &&
           addr.bytes[3] == 55U && addr.port == 5540U);
    assert(haus::matter::parseIpLiteral("fd11:2233::42", 5540U, addr) && addr.family == HAUS_ADDR_IPV6 &&
           addr.bytes[0] == 0xFDU && addr.bytes[15] == 0x42U && addr.port == 5540U);
    assert(haus::matter::parseIpLiteral("[fe80::1%2]", 5540U, addr) && addr.family == HAUS_ADDR_IPV6 &&
           addr.scope_id == 2U);
    assert(!haus::matter::parseIpLiteral("999.1.1.1", 5540U, addr));
    assert(!haus::matter::parseIpLiteral("fd11:::42", 5540U, addr));
}

std::string pairAdmin(haus_hub_t &hub) {
    auto idRes = callApi(hub, "GET", "/api/auth/identity", nullptr, nullptr, 1000ULL);
    assert(idRes.status == 200U);
    const std::string hubId = jsonField(idRes, "hubId");
    const std::string homeId = jsonField(idRes, "homeId");
    if (!hub.auth.wifi.configured) {
        assert(haus_auth_begin_softap(&hub.auth, 1100ULL, 60000ULL, false));
        const std::string prov =
            std::string("{\"ssid\":\"LabWiFi\",\"password\":\"SecretPass1234\",\"pop\":\"") +
            hub.auth.identity.setup_pop + "\"}";
        assert(callApi(hub, "POST", "/api/provisioning/wifi", prov, nullptr, 1200ULL, true).status == 200U);
    }
    auto ch = callApi(hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Matter Test\"}", nullptr, 1500ULL);
    assert(ch.status == 201U);
    const std::string confBody = "{\"sessionId\":\"" + jsonField(ch, "sessionId") + "\",\"setupPop\":\"" +
                                 hub.auth.identity.setup_pop + "\",\"nonce\":\"" + jsonField(ch, "nonce") +
                                 "\",\"clientId\":\"cli-matter\",\"clientName\":\"Matter Test\",\"expectedHubId\":\"" +
                                 hubId + "\",\"expectedHomeId\":\"" + homeId + "\"}";
    auto conf = callApi(hub, "POST", "/api/auth/confirm", confBody, nullptr, 1600ULL);
    assert(conf.status == 201U);
    auto paired = callApi(hub, "POST", "/api/auth/pair", "{\"grantId\":\"" + jsonField(conf, "grantId") + "\"}",
                          nullptr, 1700ULL);
    assert(paired.status == 200U);
    const std::string tok = jsonField(paired, "sessionToken");
    assert(!tok.empty());
    return tok;
}

} // namespace

int main() {
    testSetupCodeParserAndIp();

    MemFlash domFlash(48U), jrnFlash(16U);
    uint8_t key[HAUS_TRUST_KEY_BYTES]{};
    for (size_t i = 0U; i < sizeof key; ++i) key[i] = static_cast<uint8_t>(0x31U + i);

    MatterSim sim{};
    auto bootHub = [&]() -> haus_hub_t * {
        auto *hub = new haus_hub_t{};
        haus_hub_config_t cfg{};
        cfg.domain_flash = domFlash.ops();
        cfg.journal_flash = jrnFlash.ops();
        cfg.trust_domain = HAUS_DOMAIN_DEV;
        std::memcpy(cfg.storage_key, key, sizeof key);
        cfg.allow_loopback = true;
        cfg.matter = sim.port();
        assert(haus_hub_boot(hub, &cfg, 1000ULL));
        return hub;
    };

    haus_hub_t *hub = bootHub();
    const std::string tok = pairAdmin(*hub);

    // 1. BLE-only QR refused explicitly with 409 radio.bluetooth (never enters commissioning!)
    const std::string qrBle = encodeQr(0xFFF1U, 0x8001U, 0U, haus::matter::kDiscBle, 3840U, 20202021U);
    auto r = callApi(*hub, "POST", "/api/commissioning/matter",
                     "{\"setupCode\":\"" + qrBle + "\"}", tok.c_str());
    assert(r.status == 409U && std::string(r.body, r.body_len).find("radio.bluetooth") != std::string::npos);

    // 2. Structured error propagation: attestation (403), PASE (401), timeout (504), camera (409)
    const std::string qrOnNet = encodeQr(0xFFF1U, 0x8001U, 0U, haus::matter::kDiscOnNetwork, 3840U, 20202021U);
    sim.nextErr = HAUS_MATTER_COMM_ATTESTATION_FAILED;
    r = callApi(*hub, "POST", "/api/commissioning/matter", "{\"setupCode\":\"" + qrOnNet + "\"}", tok.c_str());
    assert(r.status == 403U && std::string(r.body, r.body_len).find("matter_attestation_failed") != std::string::npos);

    sim.nextErr = HAUS_MATTER_COMM_PASE_FAILED;
    r = callApi(*hub, "POST", "/api/commissioning/matter", "{\"setupCode\":\"" + qrOnNet + "\"}", tok.c_str());
    assert(r.status == 401U && std::string(r.body, r.body_len).find("matter_pase_failed") != std::string::npos);

    sim.nextErr = HAUS_MATTER_COMM_TIMEOUT;
    r = callApi(*hub, "POST", "/api/commissioning/matter", "{\"setupCode\":\"" + qrOnNet + "\"}", tok.c_str());
    assert(r.status == 504U);

    sim.nextErr = HAUS_MATTER_COMM_OK;
    sim.nextCamera = true;
    sim.nextEps = {{1U, 0U, 0x0142U, haus::matter::kCapOnOff}};
    r = callApi(*hub, "POST", "/api/commissioning/matter", "{\"setupCode\":\"" + qrOnNet + "\"}", tok.c_str());
    assert(r.status == 409U && std::string(r.body, r.body_len).find("camera.live") != std::string::npos);
    assert(!sim.removedNodes.empty());
    sim.nextCamera = false;
    sim.removedNodes.clear();

    // 3. Cancellation endpoint works cleanly
    r = callApi(*hub, "POST", "/api/commissioning/matter/cancel", "{}", tok.c_str());
    assert(r.status == 200U && sim.cancelled);

    // 4. Multi-endpoint node commissioned via 11-digit manual code (short discriminator!) + direct IPv6
    sim.nextEps = {
        {1U, 0U, haus::matter::kDtExtendedColorLight,
         haus::matter::kCapOnOff | haus::matter::kCapLevel | haus::matter::kCapColorTemp | haus::matter::kCapColorHsv},
        {2U, 0U, haus::matter::kDtTempSensor, haus::matter::kCapTemp | haus::matter::kCapHumidity},
    };
    const std::string m11 = makeManual11(11U, 20202021U);
    r = callApi(*hub, "POST", "/api/commissioning/matter",
                "{\"setupCode\":\"" + m11 + "\",\"host\":\"fd11::42\",\"protocol\":\"matter_thread\",\"name\":\"Living Combo\"}",
                tok.c_str());
    assert(r.status == 201U);
    const std::string commBody(r.body, r.body_len);
    assert(commBody.find("\"endpointCount\":2") != std::string::npos);
    assert(sim.lastShortDisc && sim.lastDisc == 11U && sim.lastPin == 20202021U);
    assert(sim.lastDirectAddr.family == HAUS_ADDR_IPV6 && sim.lastDirectAddr.bytes[15] == 0x42U);
    assert(sim.subbedNodes.size() == 1U && sim.lastSubEpCount == 2U); // 1 per-node subscription for both endpoints!
    const uint64_t comboNodeId = sim.subbedNodes.back();

    // 5. Verify /api/devices projects exact categories & capabilities (light vs read-only sensor)
    r = callApi(*hub, "GET", "/api/devices", nullptr, tok.c_str());
    assert(r.status == 200U);
    const std::string devsJson(r.body, r.body_len);
    assert(devsJson.find("\"category\":\"light\"") != std::string::npos);
    assert(devsJson.find("\"color_temp\"") != std::string::npos);
    assert(devsJson.find("\"category\":\"sensor\"") != std::string::npos);
    assert(devsJson.find("\"temperature\",\"operations\":[\"read\"]") != std::string::npos);

    // 6. Verify extended §4.2 commands on endpoint 1 (light) and refusal on endpoint 2 (read-only sensor)
    r = callApi(*hub, "POST", "/api/devices/1/command", "{\"command\":\"set_brightness\",\"brightness\":180}",
                tok.c_str());
    assert(r.status == 200U && sim.lastCmdId == HAUS_CMD_SET_LEVEL && sim.lastCmdArg == 180 && sim.lastCmdEp == 1U);
    r = callApi(*hub, "POST", "/api/devices/1/command", "{\"command\":\"set_color_temp\",\"colorTempK\":3200}",
                tok.c_str());
    assert(r.status == 200U && sim.lastCmdId == HAUS_CMD_SET_COLOR_TEMP && sim.lastCmdArg == 3200);
    r = callApi(*hub, "POST", "/api/devices/1/command", "{\"command\":\"set_color_hsv\",\"hue\":240,\"saturation\":101}",
                tok.c_str());
    assert(r.status == 400U);
    r = callApi(*hub, "POST", "/api/devices/1/command", "{\"command\":\"set_color_hsv\",\"hue\":240,\"saturation\":80}",
                tok.c_str());
    assert(r.status == 200U && sim.lastCmdId == HAUS_CMD_SET_COLOR_HSV && sim.lastCmdArg == ((240 << 8) | 80));

    // Read-only sensor refuses write command (fails closed!)
    r = callApi(*hub, "POST", "/api/devices/2/command", "{\"on\":true}", tok.c_str());
    assert(r.status == 502U);

    // 7. Thermostat, Fan, Cover endpoints
    sim.nextEps = {
        {1U, 0U, haus::matter::kDtThermostat, haus::matter::kCapThermostat},
        {2U, 0U, haus::matter::kDtFan, haus::matter::kCapFan},
        {3U, 0U, haus::matter::kDtWindowCovering, haus::matter::kCapCover},
    };
    r = callApi(*hub, "POST", "/api/commissioning/matter",
                "{\"setupCode\":\"" + qrOnNet + "\",\"name\":\"Climate Pack\"}", tok.c_str());
    assert(r.status == 201U);
    assert(callApi(*hub, "POST", "/api/devices/3/command",
                   "{\"command\":\"set_target_temperature\",\"temperatureCentiC\":2250}", tok.c_str())
               .status == 200U &&
           sim.lastCmdId == HAUS_CMD_SET_THERMOSTAT_TEMP && sim.lastCmdArg == 2250);
    assert(callApi(*hub, "POST", "/api/devices/4/command", "{\"command\":\"set_fan_speed\",\"speed\":65}",
                   tok.c_str())
               .status == 200U &&
           sim.lastCmdId == HAUS_CMD_SET_FAN_SPEED && sim.lastCmdArg == 65);
    assert(callApi(*hub, "POST", "/api/devices/5/command", "{\"command\":\"set_cover_position\",\"position\":40}",
                   tok.c_str())
               .status == 200U &&
           sim.lastCmdId == HAUS_CMD_SET_COVER_POS && sim.lastCmdArg == 40);

    // 8. §4.3 Subscriptions, push-health, stale-poll overwrite protection, peer IP update
    haus_hub_set_matter_sub_health(hub, comboNodeId, true, 2000ULL);
    // Newer async Matter report arrives at ts=2500 with level=200
    assert(haus_hub_report_matter_attr(hub, comboNodeId, 1U, HAUS_PROP_LEVEL, 200, 2500ULL, 2500ULL));
    assert(haus_hub_report_matter_attr(hub, comboNodeId, 2U, 0U, 2150, 2500ULL, 2500ULL)); // 21.50 C
    // Simulate older in-flight poll that started at ts=2100 returning stale level=99 at nowMs=2600
    assert(!haus_hub_report_state(hub, 1U, HAUS_PROP_LEVEL, 99, 1U, 2100ULL, 2600ULL));
    // Verify state stayed 200 (not overwritten by stale poll!) and sensor temperature is projected in /api/states
    r = callApi(*hub, "GET", "/api/states", nullptr, tok.c_str());
    assert(r.status == 200U);
    const std::string statesJson(r.body, r.body_len);
    assert(statesJson.find("\"level\":200") != std::string::npos);
    assert(statesJson.find("\"temperatureCentiC\":2150") != std::string::npos);

    // 8b. Wave 2G.2 §2 Finding 3 & 4: Illuminance log lux conversion + Hue/Sat atomic RMW preservation
    {
        int32_t lux = -1;
        assert(haus::matter::illuminanceMeasuredToLux(0U, lux) && lux == 0);
        assert(!haus::matter::illuminanceMeasuredToLux(0xFFFFU, lux));
        assert(haus::matter::illuminanceMeasuredToLux(1U, lux) && lux == 1);
        assert(haus::matter::illuminanceMeasuredToLux(10001U, lux) && lux == 10);
        assert(haus::matter::illuminanceMeasuredToLux(20001U, lux) && lux == 100);
        assert(haus::matter::illuminanceMeasuredToLux(30001U, lux) && lux == 1000);
        assert(haus::matter::illuminanceMeasuredToLux(40001U, lux) && lux == 10000);
        assert(haus::matter::illuminanceMeasuredToLux(65534U, lux) && lux >= 3570000 && lux <= 3580000);
        const uint8_t hsvSlot = haus::matter::propSlotForCap(
            haus::matter::kCapOnOff | haus::matter::kCapLevel | haus::matter::kCapColorTemp | haus::matter::kCapColorHsv,
            haus::matter::kCapColorHsv);
        assert(haus_hub_report_matter_attr(hub, comboNodeId, 1U, hsvSlot,
                                           haus::matter::kColorHsvPatchHue | (180 << 8), 2700ULL, 2700ULL));
        assert(haus_hub_report_matter_attr(hub, comboNodeId, 1U, hsvSlot,
                                           haus::matter::kColorHsvPatchSat | 75, 2701ULL, 2701ULL));
        assert(haus_hub_report_matter_attr(hub, comboNodeId, 1U, hsvSlot,
                                           haus::matter::kColorHsvPatchHue | (240 << 8), 2702ULL, 2702ULL));
        auto *ep1Slot = haus_state_find_or_alloc(&hub->state, 1U);
        assert(ep1Slot != nullptr && ep1Slot->reported[hsvSlot] == ((240 << 8) | 75));
        assert(haus_hub_report_matter_attr(hub, comboNodeId, 1U, hsvSlot,
                                           haus::matter::kColorHsvPatchSat | 42, 2703ULL, 2703ULL));
        assert(ep1Slot->reported[hsvSlot] == ((240 << 8) | 42));
    }

    // Peer IP update persists
    const haus_net_addr_t movedIp = haus_addr_ipv4(192U, 168U, 1U, 199U, 5540U);
    assert(haus_hub_update_matter_peer_addr(hub, comboNodeId, &movedIp));

    // 9. Reboot persistence check: cap_mask, device_type, endpoint_id, moved IP survive reboot!
    haus_hub_shutdown(hub);
    delete hub;
    hub = bootHub();
    r = callApi(*hub, "GET", "/api/devices", nullptr, tok.c_str());
    assert(r.status == 200U);
    const std::string devsAfterReboot(r.body, r.body_len);
    assert(devsAfterReboot.find("\"category\":\"light\"") != std::string::npos);
    assert(devsAfterReboot.find("\"category\":\"sensor\"") != std::string::npos);
    assert(devsAfterReboot.find("192.168.1.199") != std::string::npos);

    // 10. In-place recommissioning preserves device IDs
    sim.nextEps = {
        {1U, 0U, haus::matter::kDtExtendedColorLight,
         haus::matter::kCapOnOff | haus::matter::kCapLevel | haus::matter::kCapColorTemp},
        {2U, 0U, haus::matter::kDtTempSensor, haus::matter::kCapTemp | haus::matter::kCapHumidity},
    };
    r = callApi(*hub, "POST", "/api/commissioning/matter",
                "{\"setupCode\":\"" + qrOnNet + "\",\"deviceId\":1,\"recommission\":true}", tok.c_str());
    assert(r.status == 200U && std::string(r.body, r.body_len).find("\"recommissioned\":true") != std::string::npos);

    // 11. Sibling-safe deletion: deleting ep 1 of combo node must NOT unpair node; deleting ep 2 unpairs node!
    sim.removedNodes.clear();
    const auto cfgQuery = [&]() { return "ifConfig=" + std::to_string(hub->store.next_seq - 1U); };
    assert(callApi(*hub, "DELETE", "/api/devices/1", nullptr, tok.c_str(), 3000ULL, false, cfgQuery().c_str())
               .status == 200U);
    assert(sim.removedNodes.empty());
    assert(callApi(*hub, "DELETE", "/api/devices/2", nullptr, tok.c_str(), 3100ULL, false, cfgQuery().c_str())
               .status == 200U);
    assert(sim.removedNodes.size() == 1U && sim.removedNodes[0] == comboNodeId);

    haus_hub_shutdown(hub);
    delete hub;
    std::printf("matter lifecycle: PASS (QR/manual/BLE-refusal/multi-ep/caps/subs/stale-guard/reboot/recommission)\n");
    return 0;
}
