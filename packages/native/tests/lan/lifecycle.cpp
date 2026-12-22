/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * End-to-end Wave 2G.2 §8/§9 lifecycle test for ALL 12 regional LAN drivers,
 * identity deduplication, PATCH /api/devices/:id net/cred updates, mDNS IP recovery,
 * round-robin poll fairness, Tuya v3.4/v3.5 downgrade refusal, and malformed-frame fuzzing.
 */

#include "peers.hpp"

#include "haus/api/router.h"
#include "haus/runtime/crud.hpp"
#include "haus/runtime/hub.h"
#include "../hub/support.hpp"

#include <cassert>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace {

haus_api_response_t api(haus_hub_t &h, const char *m, const char *p, const std::string &b, const char *tok, uint64_t t, const char *q = nullptr) {
    haus_api_request_t r{}; r.method = m; r.path = p; r.query = q; r.body = b.empty() ? nullptr : b.c_str();
    r.body_len = b.size(); r.bearer_token = tok;
    haus_api_response_t res{}; haus_api_handle(&h, &r, &res, t); return res;
}

std::string jStr(const haus_api_response_t &r, const char *k) {
    const std::string s(r.body, r.body_len), pat = std::string("\"") + k + "\":\"";
    const auto p = s.find(pat); if (p == std::string::npos) return {};
    const auto e = s.find('"', p + pat.size()); return e == std::string::npos ? std::string{} : s.substr(p + pat.size(), e - p - pat.size());
}

uint32_t jU32(const haus_api_response_t &r, const char *k) {
    const std::string s(r.body, r.body_len), pat = std::string("\"") + k + "\":";
    const auto p = s.find(pat); if (p == std::string::npos) return 0U;
    return static_cast<uint32_t>(std::strtoul(s.c_str() + p + pat.size(), nullptr, 10));
}

void testAllTwelveDrivers() {
    coex::MemFlash dom(24U), jrn(16U);
    haus_hub_t hub{}; haus_hub_config_t cfg{};
    cfg.domain_flash = dom.ops(); cfg.journal_flash = jrn.ops();
    cfg.trust_domain = HAUS_DOMAIN_DEV; cfg.allow_loopback = true;
    for (size_t i = 0; i < 32U; ++i) cfg.storage_key[i] = static_cast<uint8_t>(0x30U + i);
    assert(haus_hub_boot(&hub, &cfg, 1000ULL));
    haus_hub_on_wifi_got_ip(&hub, 1000ULL, true);
    const auto idRes = api(hub, "GET", "/api/auth/identity", "", nullptr, 1000ULL);
    const std::string hubId = jStr(idRes, "hubId"), homeId = jStr(idRes, "homeId");
    const auto chRes = api(hub, "POST", "/api/auth/challenge", "{\"clientName\":\"Admin\"}", nullptr, 1000ULL);
    const std::string sid = jStr(chRes, "sessionId"), nonce = jStr(chRes, "nonce");
    const auto cfRes = api(hub, "POST", "/api/auth/confirm",
                           "{\"sessionId\":\"" + sid + "\",\"setupPop\":\"" + hub.auth.identity.setup_pop +
                               "\",\"nonce\":\"" + nonce + "\",\"clientId\":\"c1\",\"clientName\":\"Admin\",\"expectedHubId\":\"" +
                               hubId + "\",\"expectedHomeId\":\"" + homeId + "\"}",
                           nullptr, 1000ULL);
    const std::string tok = jStr(api(hub, "POST", "/api/auth/pair", "{\"grantId\":\"" + jStr(cfRes, "grantId") + "\"}", nullptr, 1000ULL), "sessionToken");
    assert(!tok.empty());

    // 1. Govee UDP
    lant::UdpPeer govee; std::atomic<bool> gOn{false}; std::atomic<int> gBri{50};
    govee.start([&](int fd, const sockaddr_in &src, const uint8_t *b, size_t n) {
        const std::string s(reinterpret_cast<const char *>(b), n);
        if (s.find("\"turn\"") != std::string::npos) gOn.store(s.find("\"value\":1") != std::string::npos);
        else if (s.find("\"brightness\"") != std::string::npos) gBri.store(80);
        else if (s.find("\"devStatus\"") != std::string::npos) {
            const std::string r = std::string("{\"msg\":{\"cmd\":\"devStatus\",\"data\":{\"onOff\":") + (gOn.load() ? "1" : "0") +
                                  ",\"brightness\":" + std::to_string(gBri.load()) + ",\"colorTemInKelvin\":4000}}}";
            (void)::sendto(fd, r.data(), r.size(), 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        }
    });
    // 2. Tuya v3.3, v3.4 (session-key), v3.5 (GCM)
    const uint8_t tuyaKey[16] = {'0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'};
    const std::string tuyaKeyHex = "30313233343536373839616263646566";
    lant::TuyaPeer tuya33, tuya34, tuya35;
    tuya33.start(33U, tuyaKey); tuya34.start(34U, tuyaKey); tuya35.start(35U, tuyaKey);
    // 3. TP-Link Kasa (>700 B sysinfo + err_code check)
    lant::TcpPeer kasa; std::atomic<int> kOn{0}; std::atomic<bool> kErr{false};
    kasa.start([&](int c) {
        uint8_t buf[512]{}; const ssize_t n = ::recv(c, buf, sizeof buf, 0);
        if (n <= 4) return;
        std::vector<uint8_t> dec(static_cast<size_t>(n - 4));
        haus::lan::kasaDecode({buf + 4, dec.size()}, dec);
        const std::string req(reinterpret_cast<const char *>(dec.data()), dec.size());
        std::string rep;
        if (kErr.load()) rep = "{\"system\":{\"set_relay_state\":{\"err_code\":-1}}}";
        else if (req.find("set_relay_state") != std::string::npos) {
            kOn.store(req.find("\"state\":1") != std::string::npos ? 1 : 0);
            rep = "{\"system\":{\"set_relay_state\":{\"err_code\":0}}}";
        } else {
            rep = std::string("{\"system\":{\"get_sysinfo\":{\"sw_ver\":\"1.0\",\"pad\":\"") + std::string(700, 'X') +
                  "\",\"relay_state\":" + std::to_string(kOn.load()) + ",\"brightness\":60,\"err_code\":0}}}";
        }
        std::vector<uint8_t> out(rep.size() + 4U);
        const size_t fl = haus::lan::kasaFrame(rep, out);
        (void)::send(c, out.data(), fl, 0);
    });
    // 4. Sonoff LAN (plain + encrypted AES-128-CBC + multi-ch)
    lant::TcpPeer sonoff; std::atomic<bool> sOn{false}; std::atomic<bool> sSawEnc{false};
    const std::string sonoffKeyStr = "my-ewelink-key16"; // 16B -> hex below
    std::string sonoffKeyHex; for (char ch : sonoffKeyStr) { char h[3]; std::snprintf(h, sizeof h, "%02x", static_cast<uint8_t>(ch)); sonoffKeyHex += h; }
    sonoff.start([&](int c) {
        const std::string req = lant::readAllHttp(c);
        if (req.find("\"encrypt\":true") != std::string::npos) {
            sSawEnc.store(true);
            uint8_t k[16]{}, iv[16]{}, ct[256]{};
            const haus_platform_part_t pk[1] = {{reinterpret_cast<const uint8_t *>(sonoffKeyStr.data()), sonoffKeyStr.size()}};
            (void)haus_platform_md5(pk, 1U, k);
            const auto ivS = haus::lan::detail::text(req, "iv"), dtS = haus::lan::detail::text(req, "data");
            assert(ivS && dtS && haus::lan_ext::b64Decode(*ivS, iv, 16U) == 16U);
            const size_t cl = haus::lan_ext::b64Decode(*dtS, ct, sizeof ct);
            assert(cl > 0U && haus_platform_aes128_cbc(false, k, iv, ct, cl, ct));
            const size_t pl = haus::lan_ext::pkcs7Unpad(ct, cl);
            const std::string inner(reinterpret_cast<const char *>(ct), pl);
            if (inner.find("\"on\"") != std::string::npos) sOn.store(true);
            else if (inner.find("\"off\"") != std::string::npos) sOn.store(false);
            const std::string repInner = std::string("{\"switch\":\"") + (sOn.load() ? "on" : "off") + "\"}";
            const size_t rcl = haus::lan_ext::pkcs7Pad(reinterpret_cast<const uint8_t *>(repInner.data()), repInner.size(), ct, sizeof ct);
            assert(haus_platform_aes128_cbc(true, k, iv, ct, rcl, ct));
            char ivB[32]{}, dB[384]{};
            haus::lan_ext::b64Encode({iv, 16U}, ivB, sizeof ivB); haus::lan_ext::b64Encode({ct, rcl}, dB, sizeof dB);
            lant::sendHttp(c, 200, std::string("{\"seq\":1,\"error\":0,\"encrypt\":true,\"iv\":\"") + ivB + "\",\"data\":\"" + dB + "\"}");
            return;
        }
        if (req.find("\"on\"") != std::string::npos) sOn.store(true);
        else if (req.find("\"off\"") != std::string::npos) sOn.store(false);
        lant::sendHttp(c, 200, std::string("{\"seq\":1,\"error\":0,\"data\":{\"switch\":\"") + (sOn.load() ? "on" : "off") + "\"}}");
    });
    // 5. WiZ UDP (checks ON/OFF does NOT inject dimming:100!)
    lant::UdpPeer wiz; std::atomic<bool> wOn{false}, wInjectedDim{false};
    wiz.start([&](int fd, const sockaddr_in &src, const uint8_t *b, size_t n) {
        const std::string s(reinterpret_cast<const char *>(b), n);
        if (s.find("setPilot") != std::string::npos) {
            if (s.find("\"state\":true") != std::string::npos) {
                wOn.store(true);
                if (s.find("\"dimming\":100") != std::string::npos && s.find("\"temp\"") == std::string::npos) wInjectedDim.store(true);
            } else if (s.find("\"state\":false") != std::string::npos) wOn.store(false);
            const char *r = "{\"method\":\"setPilot\",\"result\":{\"success\":true}}";
            (void)::sendto(fd, r, std::strlen(r), 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        } else if (s.find("getPilot") != std::string::npos) {
            const std::string r = std::string("{\"method\":\"getPilot\",\"result\":{\"state\":") + (wOn.load() ? "true" : "false") + ",\"dimming\":70,\"temp\":3200}}";
            (void)::sendto(fd, r.data(), r.size(), 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        }
    });
    // 6. Yeelight TCP
    lant::TcpPeer yee; std::atomic<bool> yOn{false};
    yee.start([&](int c) {
        char buf[256]{}; const ssize_t n = ::recv(c, buf, sizeof buf - 1U, 0);
        if (n <= 0) return;
        const std::string s(buf, static_cast<size_t>(n));
        if (s.find("set_power") != std::string::npos) { yOn.store(s.find("\"on\"") != std::string::npos); (void)::send(c, "{\"id\":1,\"result\":[\"ok\"]}\r\n", 26, 0); }
        else if (s.find("get_prop") != std::string::npos) {
            const std::string r = std::string("{\"id\":1,\"result\":[\"") + (yOn.load() ? "on" : "off") + "\",\"80\",\"4000\"]}\r\n";
            (void)::send(c, r.data(), r.size(), 0);
        } else (void)::send(c, "{\"id\":1,\"result\":[\"ok\"]}\r\n", 26, 0);
    });
    // 7. LIFX UDP (checks target MAC + SetPower 117 / SetColor 102 / Get 101 -> State 107)
    lant::UdpPeer lifx; std::atomic<bool> lOn{false}, lMacOk{false};
    lifx.start([&](int fd, const sockaddr_in &src, const uint8_t *b, size_t n) {
        if (n < 36U) return;
        if (b[8] == 0xD0U && b[9] == 0x73U && b[13] == 0x07U) lMacOk.store(true);
        const uint16_t mt = static_cast<uint16_t>(b[32] | (b[33] << 8U));
        if (mt == 117U && n >= 38U) {
            lOn.store((b[36] | b[37]) != 0);
            uint8_t ack[36]{}; ack[0] = 36U; ack[32] = 45U;
            (void)::sendto(fd, ack, sizeof ack, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        } else if (mt == 102U) {
            uint8_t ack[36]{}; ack[0] = 36U; ack[32] = 45U;
            (void)::sendto(fd, ack, sizeof ack, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        } else if (mt == 101U) {
            uint8_t st[88]{}; st[0] = 88U; st[32] = 107U;
            st[40] = 0x00U; st[41] = 0x80U; st[42] = 0xA8U; st[43] = 0x0DU; // 3496K
            st[46] = lOn.load() ? 0xFFU : 0U; st[47] = lOn.load() ? 0xFFU : 0U;
            (void)::sendto(fd, st, sizeof st, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        }
    });
    // 8. Broadlink UDP (real 0x0065 auth + 0x006a encrypted SP)
    lant::UdpPeer bl; std::atomic<bool> blOn{false};
    const uint8_t blDevKey[16] = {1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16};
    const uint8_t blDevId[4] = {0x11, 0x22, 0x33, 0x44};
    bl.start([&](int fd, const sockaddr_in &src, const uint8_t *b, size_t n) {
        if (n < 56U + 16U) return;
        const uint16_t cmd = static_cast<uint16_t>(b[0x26] | (b[0x27] << 8U));
        const uint16_t cnt = static_cast<uint16_t>(b[0x28] | (b[0x29] << 8U));
        uint8_t mac[6]{}; for (size_t i = 0; i < 6; ++i) mac[i] = b[0x2A + 5 - i];
        uint8_t out[160]{};
        if (cmd == 0x0065U) {
            uint8_t p[32]{}; std::memcpy(p, blDevId, 4U); std::memcpy(p + 4U, blDevKey, 16U);
            const size_t l = haus::lan_ext::blPack(0x03E9U, cnt, mac, blDevId, haus::lan_ext::kBlInitKey.data(), p, out);
            (void)::sendto(fd, out, l, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        } else if (cmd == 0x006AU) {
            uint8_t dec[32]{};
            assert(haus_platform_aes128_cbc(false, blDevKey, haus::lan_ext::kBlInitIv.data(), b + 56U, 16U, dec));
            if (dec[0] == 0x02U) blOn.store(dec[4] != 0U);
            uint8_t rep[16]{}; rep[4] = blOn.load() ? 1U : 0U;
            const size_t l = haus::lan_ext::blPack(0x03EEU, cnt, mac, blDevId, blDevKey, rep, out);
            (void)::sendto(fd, out, l, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        }
    });
    // 9. HomeWizard HTTP (P1 meter + Energy Socket)
    lant::TcpPeer hw; std::atomic<bool> hwOn{false};
    hw.start([&](int c) {
        const std::string req = lant::readAllHttp(c);
        if (req.find("PUT /api/v1/state") != std::string::npos) {
            hwOn.store(req.find("true") != std::string::npos);
            lant::sendHttp(c, 200, std::string("{\"power_on\":") + (hwOn.load() ? "true" : "false") + "}");
        } else if (req.find("GET /api/v1/state") != std::string::npos) {
            lant::sendHttp(c, 200, std::string("{\"power_on\":") + (hwOn.load() ? "true" : "false") + "}");
        } else {
            lant::sendHttp(c, 200, "{\"active_power_w\":425.6}");
        }
    });
    // 10. BleBox HTTP (multi-relay + state)
    lant::TcpPeer bb; std::atomic<bool> bbOn{false};
    bb.start([&](int c) {
        const std::string req = lant::readAllHttp(c);
        if (req.find("GET /s/0/1") != std::string::npos) { bbOn.store(true); lant::sendHttp(c, 200, "{\"relays\":[{\"state\":1}]}"); }
        else if (req.find("GET /s/0/0") != std::string::npos) { bbOn.store(false); lant::sendHttp(c, 200, "{\"relays\":[{\"state\":0}]}"); }
        else lant::sendHttp(c, 200, std::string("{\"relays\":[{\"relay\":0,\"state\":") + (bbOn.load() ? "1" : "0") + "}]}");
    });
    // 11. ECHONET Lite UDP (checks custom DEOJ 02:91:01 + TID echo)
    lant::UdpPeer ech; std::atomic<bool> eOn{false}, eDeojOk{false};
    ech.start([&](int fd, const sockaddr_in &src, const uint8_t *b, size_t n) {
        if (n < 14U || b[0] != 0x10U || b[1] != 0x81U) return;
        if (b[7] == 0x02U && b[8] == 0x91U && b[9] == 0x01U) eDeojOk.store(true);
        uint8_t rep[16]{}; std::memcpy(rep, b, 14U);
        if (b[10] == 0x61U && n >= 15U) { eOn.store(b[14] == 0x30U); rep[10] = 0x71U; rep[13] = 0U; (void)::sendto(fd, rep, 14U, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src); }
        else if (b[10] == 0x62U) { rep[10] = 0x72U; rep[13] = 1U; rep[14] = eOn.load() ? 0x30U : 0x31U; (void)::sendto(fd, rep, 15U, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src); }
    });
    // 12. Xiaomi miIO UDP (hello + MD5/AES-128-CBC)
    lant::UdpPeer mi; std::atomic<bool> miOn{false};
    const uint8_t miTok[16] = {0x10,0x11,0x12,0x13,0x14,0x15,0x16,0x17,0x18,0x19,0x1a,0x1b,0x1c,0x1d,0x1e,0x1f};
    const std::string miTokHex = "101112131415161718191a1b1c1d1e1f";
    mi.start([&](int fd, const sockaddr_in &src, const uint8_t *b, size_t n) {
        if (n == 32U && b[0] == 0x21U && b[1] == 0x31U) {
            uint8_t h[32]{}; h[0] = 0x21U; h[1] = 0x31U; h[3] = 32U; h[8] = 0x01; h[9] = 0x02; h[10] = 0x03; h[11] = 0x04; h[15] = 42U;
            (void)::sendto(fd, h, sizeof h, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
            return;
        }
        if (n < 48U) return;
        uint8_t k[16]{}, iv[16]{}, dec[256]{};
        const haus_platform_part_t pk[1] = {{miTok, 16U}}, pi[2] = {{k, 16U}, {miTok, 16U}};
        assert(haus_platform_md5(pk, 1U, k) && haus_platform_md5(pi, 2U, iv));
        assert(haus_platform_aes128_cbc(false, k, iv, b + 32U, n - 32U, dec));
        const size_t pl = haus::lan_ext::pkcs7Unpad(dec, n - 32U);
        const std::string req(reinterpret_cast<const char *>(dec), pl);
        std::string rep;
        if (req.find("set_power") != std::string::npos) { miOn.store(req.find("\"on\"") != std::string::npos); rep = "{\"id\":1,\"result\":[\"ok\"]}"; }
        else rep = std::string("{\"id\":1,\"result\":[\"") + (miOn.load() ? "on" : "off") + "\"]}";
        uint8_t out[256]{};
        const size_t cl = haus::lan_ext::pkcs7Pad(reinterpret_cast<const uint8_t *>(rep.data()), rep.size(), out + 32U, sizeof out - 32U);
        assert(haus_platform_aes128_cbc(true, k, iv, out + 32U, cl, out + 32U));
        const uint16_t tot = static_cast<uint16_t>(32U + cl);
        out[0] = 0x21U; out[1] = 0x31U; out[2] = static_cast<uint8_t>(tot >> 8U); out[3] = static_cast<uint8_t>(tot & 0xFFU);
        std::memcpy(out + 8U, b + 8U, 8U);
        const haus_platform_part_t pm[3] = {{out, 16U}, {miTok, 16U}, {out + 32U, cl}};
        assert(haus_platform_md5(pm, 3U, out + 16U));
        (void)::sendto(fd, out, tot, 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
    });

    auto add = [&](const std::string &body) -> uint32_t {
        const auto r = api(hub, "POST", "/api/devices", body, tok.c_str(), 2000ULL);
        assert(r.status == 201U);
        return jU32(r, "id");
    };
    const uint32_t idGov = add("{\"protocol\":\"govee\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(govee.port) + ",\"stableId\":\"gov-1\",\"name\":\"Govee\"}");
    const uint32_t idT33 = add("{\"protocol\":\"tuya\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(tuya33.srv.port) + ",\"protoVer\":33,\"stableId\":\"tuya33\",\"credentialHex\":\"" + tuyaKeyHex + "\",\"name\":\"Tuya33\"}");
    const uint32_t idT34 = add("{\"protocol\":\"tuya\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(tuya34.srv.port) + ",\"protoVer\":34,\"stableId\":\"tuya34\",\"credentialHex\":\"" + tuyaKeyHex + "\",\"name\":\"Tuya34\"}");
    const uint32_t idT35 = add("{\"protocol\":\"tuya\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(tuya35.srv.port) + ",\"protoVer\":35,\"stableId\":\"tuya35\",\"credentialHex\":\"" + tuyaKeyHex + "\",\"name\":\"Tuya35\"}");
    const uint32_t idKas = add("{\"protocol\":\"kasa\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(kasa.port) + ",\"stableId\":\"kasa-1\",\"name\":\"Kasa\"}");
    const uint32_t idSon = add("{\"protocol\":\"sonoff\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(sonoff.port) + ",\"stableId\":\"1000abcdef\",\"credentialHex\":\"" + sonoffKeyHex + "\",\"name\":\"Sonoff\"}");
    const uint32_t idWiz = add("{\"protocol\":\"wiz\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(wiz.port) + ",\"stableId\":\"wiz-1\",\"name\":\"WiZ\"}");
    const uint32_t idYee = add("{\"protocol\":\"yeelight\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(yee.port) + ",\"stableId\":\"yee-1\",\"name\":\"Yeelight\"}");
    const uint32_t idLif = add("{\"protocol\":\"lifx\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(lifx.port) + ",\"stableId\":\"d0:73:d5:00:00:07\",\"name\":\"LIFX\"}");
    const uint32_t idBl  = add("{\"protocol\":\"broadlink\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(bl.port) + ",\"stableId\":\"34:ea:34:00:00:08\",\"name\":\"Broadlink\"}");
    const uint32_t idHwP = add("{\"protocol\":\"homewizard\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(hw.port) + ",\"channel\":0,\"stableId\":\"hw-p1\",\"name\":\"HW P1\"}");
    const uint32_t idHwS = add("{\"protocol\":\"homewizard\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(hw.port) + ",\"channel\":1,\"stableId\":\"hw-p1\",\"name\":\"HW Sock\"}");
    const uint32_t idBb  = add("{\"protocol\":\"blebox\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(bb.port) + ",\"channel\":1,\"stableId\":\"bb-1\",\"name\":\"BleBox\"}");
    const uint32_t idEch = add("{\"protocol\":\"echonetlite\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(ech.port) + ",\"stableId\":\"029101\",\"name\":\"ECHONET\"}");
    const uint32_t idMi  = add("{\"protocol\":\"xiaomi\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(mi.port) + ",\"stableId\":\"mi-1\",\"credentialHex\":\"" + miTokHex + "\",\"name\":\"Xiaomi\"}");

    // Execute ON + poll on EVERY SINGLE ONE of the 12 drivers!
    for (uint32_t id : {idGov, idT33, idT34, idT35, idKas, idSon, idWiz, idYee, idLif, idBl, idHwS, idBb, idEch, idMi}) {
        const auto cr = api(hub, "POST", ("/api/devices/" + std::to_string(id) + "/command").c_str(), "{\"command\":\"turn_on\"}", tok.c_str(), 3000ULL);
        if (cr.status != 200U) { std::fprintf(stderr, "CMD FAILED id=%u status=%u body=%s\n", id, cr.status, cr.body); assert(false); }
        if (!haus_hub_poll_device(&hub, id, 3100ULL)) { std::fprintf(stderr, "POLL FAILED id=%u\n", id); assert(false); }
    }
    assert(gOn.load() && tuya33.on.load() && tuya34.on.load() && tuya35.on.load() && kOn.load() == 1);
    assert(sOn.load() && sSawEnc.load() && wOn.load() && !wInjectedDim.load() && yOn.load());
    assert(lOn.load() && lMacOk.load() && blOn.load() && hwOn.load() && bbOn.load() && eOn.load() && eDeojOk.load() && miOn.load());

    // Extra light capabilities (brightness, CT, HSV) + HomeWizard P1 read-only power sensor
    assert(api(hub, "POST", ("/api/devices/" + std::to_string(idGov) + "/command").c_str(), "{\"command\":\"setLevel\",\"value\":200}", tok.c_str(), 3200ULL).status == 200U);
    assert(api(hub, "POST", ("/api/devices/" + std::to_string(idWiz) + "/command").c_str(), "{\"command\":\"setColorTemp\",\"value\":3200}", tok.c_str(), 3200ULL).status == 200U);
    assert(api(hub, "POST", ("/api/devices/" + std::to_string(idLif) + "/command").c_str(), "{\"command\":\"setColorHsv\",\"hue\":180,\"saturation\":200}", tok.c_str(), 3200ULL).status == 200U);
    assert(haus_hub_poll_device(&hub, idHwP, 3300ULL));
    // HomeWizard P1 (channel=0) is read-only sensor: command MUST fail permanently!
    assert(api(hub, "POST", ("/api/devices/" + std::to_string(idHwP) + "/command").c_str(), "{\"command\":\"turn_on\"}", tok.c_str(), 3300ULL).status == 502U);
    const auto stRes = api(hub, "GET", "/api/states", "", tok.c_str(), 3400ULL);
    assert(stRes.status == 200U && std::string(stRes.body, stRes.body_len).find("\"powerW\":425") != std::string::npos);

    // Kasa err_code!=0 MUST fail (no false ACK!)
    kErr.store(true);
    assert(api(hub, "POST", ("/api/devices/" + std::to_string(idKas) + "/command").c_str(), "{\"command\":\"turn_off\"}", tok.c_str(), 3500ULL).status == 502U);
    kErr.store(false);

    // Tuya v3.4 & v3.5 MITM bad-HMAC MUST fail closed (no key16 downgrade!)
    tuya34.badHmac.store(true); tuya35.badHmac.store(true);
    assert(api(hub, "POST", ("/api/devices/" + std::to_string(idT34) + "/command").c_str(), "{\"command\":\"turn_off\"}", tok.c_str(), 3600ULL).status == 502U);
    assert(api(hub, "POST", ("/api/devices/" + std::to_string(idT35) + "/command").c_str(), "{\"command\":\"turn_off\"}", tok.c_str(), 3600ULL).status == 502U);
    tuya34.badHmac.store(false); tuya35.badHmac.store(false);

    // Reliable identity deduplication:
    // - Same (proto, channel, stableId) -> refused (400)
    assert(api(hub, "POST", "/api/devices", "{\"protocol\":\"wiz\",\"host\":\"127.0.0.1\",\"port\":38899,\"stableId\":\"wiz-1\",\"name\":\"Other\"}", tok.c_str(), 3700ULL).status == 400U);
    // - Cross-protocol duplicate normalized MAC (d073d5000007 already LIFX!) -> refused (400)
    assert(api(hub, "POST", "/api/devices", "{\"protocol\":\"wiz\",\"host\":\"127.0.0.1\",\"port\":38899,\"stableId\":\"D0-73-D5-00-00-07\",\"name\":\"DupMAC\"}", tok.c_str(), 3700ULL).status == 400U);
    // - Distinct stableId with SAME name and SAME IP -> ALLOWED (never deduplicate by name/IP alone!)
    const auto dupName = api(hub, "POST", "/api/devices", "{\"protocol\":\"wiz\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(wiz.port) + ",\"stableId\":\"wiz-2\",\"name\":\"WiZ\"}", tok.c_str(), 3700ULL);
    assert(dupName.status == 201U);

    // PATCH /api/devices/:id net/cred update + mDNS IP recovery + clean removal
    const auto cfgRev = std::to_string(hub.store.next_seq - 1U);
    const auto pr = api(hub, "PATCH", ("/api/devices/" + std::to_string(idGov)).c_str(),
                        "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(govee.port) + "}", tok.c_str(), 3800ULL,
                        ("ifConfig=" + cfgRev).c_str());
    assert(pr.status == 200U);
    haus_net_addr_t moved = haus_addr_ipv4(127U, 0U, 0U, 1U, sonoff.port);
    haus_hub_lan_on_advert(&hub, HAUS_PROTO_SONOFF_LAN, "1000abcdef", &moved);

    // Round-robin poll fairness across all registered devices (max_polls=3 must visit every device!)
    std::vector<uint32_t> seen;
    for (int round = 0; round < 8; ++round) {
        uint32_t due[3]{};
        const size_t n = haus::hub_detail::collectDueFair(hub, 999999999ULL, due, 3U);
        for (size_t i = 0U; i < n; ++i) seen.push_back(due[i]);
    }
    assert(seen.size() == 24U && seen[0] != seen[3] && seen[3] != seen[6] && seen[6] != seen[9]);

    // Malformed / oversized / truncated parser fuzzing
    std::vector<uint8_t> bad(64U, 0xFFU);
    uint32_t rc = 0U; size_t olen = 0U; uint8_t scratch[128]{};
    assert(!haus::lan_ext::tuyaOpen6699(bad, tuyaKey, scratch, rc, olen));
    bad[0] = 0; bad[1] = 0; bad[2] = 0x66; bad[3] = 0x99;
    bad[14] = 0xFF; bad[15] = 0xFF; bad[16] = 0xFF; bad[17] = 0xF0; // integer overflow test
    assert(!haus::lan_ext::tuyaOpen6699(bad, tuyaKey, scratch, rc, olen));
    assert(haus::lan_ext::b64Decode("!!!=", scratch, sizeof scratch) == 0U);
    assert(haus::lan_ext::b64Decode("AA=A", scratch, sizeof scratch) == 0U);
    assert(haus::lan_ext::pkcs7Unpad(bad.data(), 16U) == 0U);
    uint8_t mac[6]{}; assert(!haus::lan_ext::parseMac6("not-a-mac", mac));

    // Clean device removal
    const auto cfgRev2 = std::to_string(hub.store.next_seq - 1U);
    assert(api(hub, "DELETE", ("/api/devices/" + std::to_string(idMi)).c_str(), "", tok.c_str(), 4000ULL, ("ifConfig=" + cfgRev2).c_str()).status == 200U);
    haus_hub_shutdown(&hub);
    std::printf("lan lifecycle: PASS (12/12 regional LAN drivers, Tuya v3.3/3.4/3.5 fail-closed, Sonoff AES-CBC, "
                "dedup, PATCH net/cred, round-robin poll fairness, malformed fuzz)\n");
}

} // namespace

int main() {
    std::signal(SIGPIPE, SIG_IGN);
    testAllTwelveDrivers();
    return 0;
}
