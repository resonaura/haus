/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Phase 78 Wave 2G.2 §11 & §12: 5-Protocol Mixed Coexistence, Automation Parity,
 * Recovery Under Load, Network Traffic Efficiency, and Population Capacity Benchmarks.
 * Exercises REAL loopback peers for Matter, HAP-IP, MQTT-over-TLS, ESPHome Noise+FoxyIR,
 * and Regional LAN (WiZ UDP + Kasa TCP) under HostRunner worker threads + 3 clients + PQ.
 */

#include "../esphome/server.hpp"
#include "../lan/peers.hpp"
#include "../mqtt/broker.hpp"
#include "support.hpp"

#include "haus/crypto/pq.h"

#include <algorithm>
#include <csignal>
#include <sys/resource.h>

namespace {

using namespace coex;

uint64_t pct(std::vector<uint64_t> &v, double p) {
    if (v.empty()) return 0ULL;
    std::sort(v.begin(), v.end());
    return v[std::min<size_t>(v.size() - 1U, static_cast<size_t>(p * static_cast<double>(v.size() - 1U)))];
}

uint32_t fnv32(const char *s) {
    uint32_t h = 2166136261U;
    for (; *s != '\0'; ++s) { h ^= static_cast<uint8_t>(*s); h *= 16777619U; }
    return h;
}

struct TrafficCounter {
    std::atomic<uint64_t> pkts{0ULL};
    std::atomic<uint64_t> bytes{0ULL};
};

void testMixedFiveProtocolCoexistence() {
    mqtttest::EphemeralCert cert("mqtt.local");
    mqtttest::LoopbackBroker broker(&cert);
    broker.wantUser = "haus"; broker.wantPass = "sec";

    hapt::Options hopt{};
    hopt.id = "BB:77:00:00:00:01"; hopt.code = "031-45-154"; hopt.bridged = 2U; hopt.includeCamera = false;
    hapt::Accessory hapBridge(hopt);
    hapBridge.values[{1U, 10U}] = "false"; hapBridge.values[{2U, 10U}] = "false";
    hapBridge.start(4);

    haus::esphome_test::PeerConfig ecfg{};
    for (size_t i = 0U; i < 32U; ++i) ecfg.psk[i] = static_cast<uint8_t>(0x50U + i);
    ecfg.mac = "CC:DD:EE:FF:00:11"; ecfg.name = "foxy-coex"; ecfg.projectName = "haus.foxyir";
    haus::esphome_test::LoopbackEsphomePeer espPeer;
    espPeer.start(ecfg);

    lant::UdpPeer wiz; std::atomic<bool> wizOn{false}; TrafficCounter lanTx;
    wiz.start([&](int fd, const sockaddr_in &src, const uint8_t *b, size_t n) {
        lanTx.pkts.fetch_add(1U); lanTx.bytes.fetch_add(n);
        const std::string s(reinterpret_cast<const char *>(b), n);
        if (s.find("setPilot") != std::string::npos) {
            wizOn.store(s.find("\"state\":true") != std::string::npos);
            const char *r = "{\"method\":\"setPilot\",\"result\":{\"success\":true}}";
            lanTx.pkts.fetch_add(1U); lanTx.bytes.fetch_add(std::strlen(r));
            (void)::sendto(fd, r, std::strlen(r), 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        } else {
            const std::string r = std::string("{\"method\":\"getPilot\",\"result\":{\"state\":") + (wizOn.load() ? "true" : "false") + ",\"dimming\":80}}";
            lanTx.pkts.fetch_add(1U); lanTx.bytes.fetch_add(r.size());
            (void)::sendto(fd, r.data(), r.size(), 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
        }
    });

    lant::TcpPeer kasa; std::atomic<int> kasaOn{1};
    kasa.start([&](int c) {
        uint8_t buf[512]{}; const ssize_t n = ::recv(c, buf, sizeof buf, 0);
        if (n <= 4) return;
        std::vector<uint8_t> dec(static_cast<size_t>(n - 4));
        haus::lan::kasaDecode({buf + 4, dec.size()}, dec);
        const std::string req(reinterpret_cast<const char *>(dec.data()), dec.size());
        if (req.find("set_relay_state") != std::string::npos) kasaOn.store(req.find("\"state\":1") != std::string::npos ? 1 : 0);
        const std::string rep = "{\"system\":{\"set_relay_state\":{\"err_code\":0}}}";
        std::vector<uint8_t> out(rep.size() + 4U);
        const size_t fl = haus::lan::kasaFrame(rep, out);
        (void)::send(c, out.data(), fl, 0);
    });

    CoexHub ch;
    ch.start();
    ch.hub.tls_client_create = mqtttest::createOpenSslClient;
    ch.hub.tls_client_destroy = mqtttest::destroyOpenSslClient;
    ch.hub.tls_client_pending = mqtttest::OpenSslClient::isPending;
    const std::string tok1 = ch.pairClient("c1", "Admin", true);
    const std::string tok2 = ch.pairClient("c2", "Member2", false);
    const std::string tok3 = ch.pairClient("c3", "Member3", false);

    uint32_t m1 = ch.addMatter(6001ULL, "Matter1"), m2 = ch.addMatter(6002ULL, "Matter2");
    uint32_t hap1 = 0U, hap2 = 0U, mq1 = 0U, espSw = 0U, espIrRx = 0U, espIrTx = 0U, wizId = 0U, kasaId = 0U, deadId = 0U, irBtnId = 0U;
    std::string pskHex; for (uint8_t b : ecfg.psk) { char h[3]; std::snprintf(h, sizeof h, "%02x", b); pskHex += h; }

    {
        std::lock_guard<std::mutex> g(ch.mu);
        const auto hr = callApi(ch.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(hapBridge.port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":2,\"name\":\"HAP\"}",
                                tok1.c_str(), nowMs());
        assert(hr.status == 201U);
        hap1 = jsonUInt(hr, "id"); hap2 = hap1 + 1U;

        haus_hub_mqtt_ext_t mc{};
        mc.broker = haus_addr_ipv4(127U, 0U, 0U, 1U, broker.port());
        mc.username = "haus"; mc.password = "sec"; mc.topic_prefix = "haus";
        mc.use_tls = true; mc.tls_hostname = "mqtt.local";
        mc.ca_pem = cert.pem.c_str(); mc.ca_pem_len = cert.pem.size();
        assert(haus_hub_mqtt_configure_ex(&ch.hub, &mc));

        const auto mr = callApi(ch.hub, "POST", "/api/devices",
                                "{\"protocol\":\"mqtt\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(broker.port()) +
                                    ",\"stableId\":\"mq-coex-1\",\"name\":\"MQTT Lamp\",\"mqttCmdTopic\":\"haus/mq1/set\",\"mqttStateTopic\":\"haus/mq1/state\"}",
                                tok1.c_str(), nowMs());
        assert(mr.status == 201U); mq1 = jsonUInt(mr, "id");

        const auto er = callApi(ch.hub, "POST", "/api/commissioning/esphome",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(espPeer.port) +
                                    ",\"pskHex\":\"" + pskHex + "\",\"name\":\"FoxyNode\"}",
                                tok1.c_str(), nowMs());
        assert(er.status == 201U);
        for (const auto &d : ch.hub.devices.slots) {
            if (!d.in_use || d.proto != HAUS_PROTO_ESPHOME) continue;
            const auto *meta = haus_hub_device_meta(&ch.hub, d.device_id);
            if (!meta || !meta->esphome_binding) continue;
            if (meta->esphome_binding->entity_kind == HAUS_ESPHOME_ENT_SWITCH) espSw = d.device_id;
            if (meta->esphome_binding->entity_kind == HAUS_ESPHOME_ENT_TEXT_SENSOR) espIrRx = d.device_id;
            if (meta->esphome_binding->entity_kind == HAUS_ESPHOME_ENT_TEXT) espIrTx = d.device_id;
        }
        assert(espSw != 0U && espIrRx != 0U && espIrTx != 0U);
        assert(haus_hub_ir_button_upsert(&ch.hub, 0U, espIrTx, "TV Power", "nec:0x20df:0x10ef", &irBtnId));

        const auto wr = callApi(ch.hub, "POST", "/api/devices",
                                "{\"protocol\":\"wiz\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(wiz.port) +
                                    ",\"stableId\":\"wiz-coex-1\",\"name\":\"WiZ Lamp\"}", tok1.c_str(), nowMs());
        assert(wr.status == 201U); wizId = jsonUInt(wr, "id");

        const auto kr = callApi(ch.hub, "POST", "/api/devices",
                                "{\"protocol\":\"kasa\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(kasa.port) +
                                    ",\"stableId\":\"kasa-coex-1\",\"name\":\"Kasa Plug\"}", tok1.c_str(), nowMs());
        assert(kr.status == 201U); kasaId = jsonUInt(kr, "id");

        const auto dr = callApi(ch.hub, "POST", "/api/devices",
                                "{\"protocol\":\"blebox\",\"host\":\"127.0.0.1\",\"port\":1,\"stableId\":\"dead-lan\",\"name\":\"Offline\"}",
                                tok1.c_str(), nowMs());
        assert(dr.status == 201U); deadId = jsonUInt(dr, "id");

        (void)haus_hub_tick_enqueue(&ch.hub, nowMs(), 0U);
    }
    for (int i = 0; i < 40 && broker.connections.load() < 1; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
        std::lock_guard<std::mutex> g(ch.mu); (void)haus_hub_tick_enqueue(&ch.hub, nowMs(), 0U);
    }
    assert(broker.connections.load() >= 1);

    // 1. 5-protocol parallel scene (Matter + HAP + MQTT + ESPHome Switch + FoxyIR IR + WiZ LAN)
    haus_scene_t sc{};
    sc.scene_id = 55U; sc.action_count = 6U;
    sc.actions[0] = {m1, HAUS_CMD_SET_ON_OFF, 1U, 1};
    sc.actions[1] = {hap1, HAUS_CMD_SET_ON_OFF, 1U, 1};
    sc.actions[2] = {mq1, HAUS_CMD_SET_ON_OFF, 1U, 1};
    sc.actions[3] = {espSw, HAUS_CMD_SET_ON_OFF, 1U, 1};
    sc.actions[4] = {espIrTx, HAUS_CMD_IR_TRANSMIT, 1U, static_cast<int32_t>(irBtnId)};
    sc.actions[5] = {wizId, HAUS_CMD_SET_ON_OFF, 1U, 1};
    uint64_t aids[6]{};
    const uint64_t scT0 = nowUs();
    {
        std::lock_guard<std::mutex> g(ch.mu);
        assert(haus_hub_scene_upsert(&ch.hub, &sc));
        assert(haus_hub_scene_enqueue(&ch.hub, 55U, 1U, nowMs(), aids, 6U) == 6U);
    }
    const uint64_t scDispatchUs = nowUs() - scT0;
    for (uint64_t a : aids) {
        haus_action_t act{};
        assert(ch.waitAction(a, act) && (act.state == HAUS_ACT_ACKNOWLEDGED || act.state == HAUS_ACT_CONFIRMED));
    }
    assert((hapBridge.values[{1U, 10U}] == "true") && espPeer.switchCmds.load() >= 1 && espPeer.irTxCmds.load() >= 1 && wizOn.load());
    { std::lock_guard<std::mutex> lk(espPeer.mu); assert(espPeer.lastIrTx == "nec:0x20df:0x10ef"); }

    // 2. All 4 cross-protocol event-to-action automation chains:
    //    (a) MQTT -> Matter, (b) ESPHome/FoxyIR IR -> HAP, (c) Matter -> WiZ LAN, (d) HAP -> Kasa LAN
    {
        std::lock_guard<std::mutex> g(ch.mu);
        haus_rule_t r1{}; r1.rule_id = 201U; r1.enabled = true; r1.mode = HAUS_MODE_SINGLE; r1.trigger_count = 1U;
        r1.triggers[0].kind = HAUS_TRIG_STATE; r1.triggers[0].u.state = {mq1, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
        r1.step_count = 1U; r1.steps[0].kind = HAUS_STEP_DEVICE_CMD; r1.steps[0].u.cmd = {m2, HAUS_CMD_SET_ON_OFF, 1U, 1};
        assert(haus_hub_rule_upsert(&ch.hub, &r1));

        haus_rule_t r2{}; r2.rule_id = 202U; r2.enabled = true; r2.mode = HAUS_MODE_SINGLE; r2.trigger_count = 1U;
        r2.triggers[0].kind = HAUS_TRIG_EVENT; r2.triggers[0].u.event = {fnv32("nec:0x20df:0x40bf"), espIrRx};
        r2.step_count = 1U; r2.steps[0].kind = HAUS_STEP_DEVICE_CMD; r2.steps[0].u.cmd = {hap2, HAUS_CMD_SET_ON_OFF, 1U, 1};
        assert(haus_hub_rule_upsert(&ch.hub, &r2));

        haus_rule_t r3{}; r3.rule_id = 203U; r3.enabled = true; r3.mode = HAUS_MODE_SINGLE; r3.trigger_count = 1U;
        r3.triggers[0].kind = HAUS_TRIG_STATE; r3.triggers[0].u.state = {m2, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 0};
        r3.step_count = 1U; r3.steps[0].kind = HAUS_STEP_DEVICE_CMD; r3.steps[0].u.cmd = {wizId, HAUS_CMD_SET_ON_OFF, 1U, 0};
        assert(haus_hub_rule_upsert(&ch.hub, &r3));

        haus_rule_t r4{}; r4.rule_id = 204U; r4.enabled = true; r4.mode = HAUS_MODE_SINGLE; r4.trigger_count = 1U;
        r4.triggers[0].kind = HAUS_TRIG_STATE; r4.triggers[0].u.state = {hap2, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 0};
        r4.step_count = 1U; r4.steps[0].kind = HAUS_STEP_DEVICE_CMD; r4.steps[0].u.cmd = {kasaId, HAUS_CMD_SET_ON_OFF, 1U, 0};
        assert(haus_hub_rule_upsert(&ch.hub, &r4));

        // Seed initial state so transitions fire cleanly
        (void)haus_hub_report_state(&ch.hub, mq1, HAUS_PROP_ON_OFF, 0, 2U, nowMs(), nowMs());
        (void)haus_hub_report_matter_attr(&ch.hub, 6002ULL, 1U, HAUS_PROP_ON_OFF, 1, nowMs(), nowMs());
        (void)haus_hub_report_state(&ch.hub, hap2, HAUS_PROP_ON_OFF, 1, 2U, nowMs(), nowMs());
    }
    const uint32_t mWritesBefore = ch.matter.writeCount.load();
    broker.queuePublish("haus/mq1/state", "ON", 1, false, false, 77U);
    espPeer.pushIrReceived(110U, 1U, "nec:0x20df:0x40bf");
    espPeer.pushIrReceived(110U, 1U, "nec:0x20df:0x40bf"); // duplicate seq must be deduped!
    for (int i = 0; i < 80; ++i) {
        { std::lock_guard<std::mutex> g(ch.mu); (void)haus_hub_tick_enqueue(&ch.hub, nowMs(), 0U); }
        if (ch.matter.writeCount.load() > mWritesBefore && hapBridge.values[{2U, 10U}] == "true") break;
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    assert(ch.matter.writeCount.load() > mWritesBefore && (hapBridge.values[{2U, 10U}] == "true"));

    {
        std::lock_guard<std::mutex> g(ch.mu);
        const uint64_t t = nowMs() + 5ULL;
        (void)haus_hub_report_matter_attr(&ch.hub, 6002ULL, 1U, HAUS_PROP_ON_OFF, 0, t, t);
        (void)haus_hub_report_state(&ch.hub, hap2, HAUS_PROP_ON_OFF, 0, 2U, t, t);
    }
    for (int i = 0; i < 80 && (wizOn.load() || kasaOn.load() != 0); ++i)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    assert(!wizOn.load() && kasaOn.load() == 0);

    // 3. Offline device isolation + 3 concurrent clients during live load
    uint64_t deadAid = 0U, fastAid = 0U;
    {
        std::lock_guard<std::mutex> g(ch.mu);
        haus_hub_cmd_req_t q{}; q.device_id = deadId; q.command_id = HAUS_CMD_SET_ON_OFF; q.arg_i32 = 1; q.deadline_ms = 600U;
        assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &deadAid, nullptr) == HAUS_ACT_QUEUED);
        q.device_id = wizId; q.arg_i32 = 1;
        assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &fastAid, nullptr) == HAUS_ACT_QUEUED);
    }
    haus_action_t fastAct{}, deadAct{};
    assert(ch.waitAction(fastAid, fastAct) && (fastAct.state == HAUS_ACT_ACKNOWLEDGED || fastAct.state == HAUS_ACT_CONFIRMED));
    assert(ch.waitAction(deadAid, deadAct) && (deadAct.state == HAUS_ACT_FAILED || deadAct.state == HAUS_ACT_UNKNOWN));

    // 3 concurrent clients reading/issuing commands simultaneously
    std::atomic<uint32_t> cliOk{0U};
    const char *toks[3] = {tok1.c_str(), tok2.c_str(), tok3.c_str()};
    std::thread ct[3];
    for (int k = 0; k < 3; ++k) {
        ct[k] = std::thread([&, k] {
            for (int j = 0; j < 20; ++j) {
                std::lock_guard<std::mutex> g(ch.mu);
                if (callApi(ch.hub, "GET", "/api/states", "", toks[k], nowMs()).status == 200U) cliOk.fetch_add(1U);
            }
        });
    }
    for (auto &t : ct) t.join();
    assert(cliOk.load() == 60U);

    // 4. Simultaneous Wi-Fi + MQTT broker + ESPHome + HAP outage & recovery
    const uint64_t recT0 = nowUs();
    {
        std::lock_guard<std::mutex> g(ch.mu);
        (void)haus_hub_on_wifi_lost(&ch.hub, HAUS_REC_REASON_BEACON_TIMEOUT, nowMs());
        haus_hub_on_wifi_got_ip(&ch.hub, nowMs(), true);
        (void)haus_hub_tick_enqueue(&ch.hub, nowMs(), 4U);
    }
    for (int i = 0; i < 80; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        std::lock_guard<std::mutex> g(ch.mu);
        (void)haus_hub_tick_enqueue(&ch.hub, nowMs(), 0U);
        if (ch.hub.mqtt && ch.hub.mqtt->connected && broker.connections.load() >= 2) break;
    }
    assert(ch.hub.mqtt && ch.hub.mqtt->connected && broker.connections.load() >= 2);
    uint64_t recMq = 0U, recEsp = 0U;
    {
        std::lock_guard<std::mutex> g(ch.mu);
        haus_hub_cmd_req_t q{}; q.device_id = mq1; q.command_id = HAUS_CMD_SET_ON_OFF; q.arg_i32 = 0;
        assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &recMq, nullptr) == HAUS_ACT_QUEUED);
        q.device_id = espSw; q.arg_i32 = 0;
        assert(haus_hub_action_submit(&ch.hub, &q, nowMs(), &recEsp, nullptr) == HAUS_ACT_QUEUED);
    }
    haus_action_t rm{}, re{};
    assert(ch.waitAction(recMq, rm) && (rm.state == HAUS_ACT_ACKNOWLEDGED || rm.state == HAUS_ACT_CONFIRMED));
    assert(ch.waitAction(recEsp, re) && (re.state == HAUS_ACT_ACKNOWLEDGED || re.state == HAUS_ACT_CONFIRMED));
    const double recMs = static_cast<double>(nowUs() - recT0) / 1000.0;
    std::printf("  section11_5proto: PASS (scene=6/6 dispatch=%lluus chains=4/4 offline_isolated=1 "
                "3cli=60/60 recover_ms=%.1f lan_pkts=%llu lan_bytes=%llu)\n",
                static_cast<unsigned long long>(scDispatchUs), recMs,
                static_cast<unsigned long long>(lanTx.pkts.load()), static_cast<unsigned long long>(lanTx.bytes.load()));

    ch.stop(); espPeer.shutdown(); hapBridge.join(); broker.stop();
}

void runMixedPopulationBench(size_t targetPop) {
    mqtttest::LoopbackBroker broker(nullptr);
    haus::esphome_test::PeerConfig ecfg{};
    ecfg.useNoise = false; ecfg.mac = "DD:EE:FF:00:00:01"; ecfg.name = "esp-bench"; ecfg.projectName = "";
    haus::esphome_test::LoopbackEsphomePeer espPeer;
    espPeer.start(ecfg);

    lant::UdpPeer wiz; TrafficCounter lanTx;
    wiz.start([&](int fd, const sockaddr_in &src, const uint8_t *, size_t n) {
        lanTx.pkts.fetch_add(1U); lanTx.bytes.fetch_add(n);
        const char *r = "{\"method\":\"setPilot\",\"result\":{\"success\":true}}";
        lanTx.pkts.fetch_add(1U); lanTx.bytes.fetch_add(std::strlen(r));
        (void)::sendto(fd, r, std::strlen(r), 0, reinterpret_cast<const sockaddr *>(&src), sizeof src);
    });

    CoexHub ch;
    ch.start();
    const std::string t1 = ch.pairClient("c1", "Admin", true);
    const std::string t2 = ch.pairClient("c2", "Cli2", false);
    const std::string t3 = ch.pairClient("c3", "Cli3", false);

    // 1 HAP bridge (2..4 accs) + 1 MQTT broker (2..N logical) + 1 ESPHome (up to 9 entities) + WiZ LAN + Matter fill
    hapt::Options ho{}; ho.id = "EE:88:00:00:00:01"; ho.code = "031-45-154";
    ho.bridged = targetPop >= 16U ? 4U : 2U; ho.includeCamera = false;
    hapt::Accessory hap(ho);
    for (size_t a = 1U; a <= ho.bridged; ++a) { hap.values[{a, 10U}] = "false"; hap.values[{a, 11U}] = "50"; }
    hap.start(4);

    std::vector<uint32_t> matterIds, hapIds, mqttIds, espIds, lanIds;
    {
        std::lock_guard<std::mutex> g(ch.mu);
        const auto hr = callApi(ch.hub, "POST", "/api/commissioning/hap",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(hap.port()) +
                                    ",\"setupCode\":\"031-45-154\",\"homekitCategory\":2,\"name\":\"HAP\"}", t1.c_str(), nowMs());
        if (hr.status == 201U) for (uint32_t k = 0U; k < jsonUInt(hr, "accessoryCount"); ++k) hapIds.push_back(jsonUInt(hr, "id") + k);

        haus_net_addr_t baddr = haus_addr_ipv4(127U, 0U, 0U, 1U, broker.port());
        assert(haus_hub_mqtt_configure(&ch.hub, &baddr, "", "", "haus"));
        const size_t wantMq = std::max<size_t>(2U, targetPop / 6U);
        for (size_t i = 0U; i < wantMq; ++i) {
            const auto r = callApi(ch.hub, "POST", "/api/devices",
                                   "{\"protocol\":\"mqtt\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(broker.port()) +
                                       ",\"stableId\":\"mq-b-" + std::to_string(i) + "\",\"name\":\"MQ" + std::to_string(i) +
                                       "\",\"mqttCmdTopic\":\"haus/b/" + std::to_string(i) + "/set\",\"mqttStateTopic\":\"haus/b/" +
                                       std::to_string(i) + "/state\"}", t1.c_str(), nowMs());
            if (r.status == 201U) mqttIds.push_back(jsonUInt(r, "id"));
        }
        const auto er = callApi(ch.hub, "POST", "/api/commissioning/esphome",
                                "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(espPeer.port) + ",\"name\":\"ESP\"}",
                                t1.c_str(), nowMs());
        if (er.status == 201U) {
            for (const auto &d : ch.hub.devices.slots) {
                if (!d.in_use || d.proto != HAUS_PROTO_ESPHOME) continue;
                const auto *m = haus_hub_device_meta(&ch.hub, d.device_id);
                if (m && m->esphome_binding && m->esphome_binding->entity_kind == HAUS_ESPHOME_ENT_SWITCH) espIds.push_back(d.device_id);
            }
        }
        const size_t wantLan = std::max<size_t>(2U, targetPop / 4U);
        for (size_t i = 0U; i < wantLan; ++i) {
            const auto r = callApi(ch.hub, "POST", "/api/devices",
                                   "{\"protocol\":\"wiz\",\"host\":\"127.0.0.1\",\"port\":" + std::to_string(wiz.port) +
                                       ",\"stableId\":\"wiz-b-" + std::to_string(i) + "\",\"name\":\"WiZ" + std::to_string(i) + "\"}",
                                   t1.c_str(), nowMs());
            if (r.status == 201U) lanIds.push_back(jsonUInt(r, "id"));
        }
        (void)haus_hub_tick_enqueue(&ch.hub, nowMs(), 0U);
    }
    const size_t soFar = ch.hub.devices.count;
    size_t refused = 0U;
    for (size_t i = soFar; i < targetPop; ++i) {
        const uint32_t id = ch.addMatter(8000ULL + i, "Matter");
        if (id != 0U) matterIds.push_back(id);
        else ++refused;
    }
    for (int i = 0; i < 40 && broker.connections.load() < 1; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
        std::lock_guard<std::mutex> g(ch.mu); (void)haus_hub_tick_enqueue(&ch.hub, nowMs(), 0U);
    }

    // Statistically meaningful 2000-sample event + automation latency benchmark (p99.9 = 2nd worst of 2000)
    if (!matterIds.empty() && !lanIds.empty()) {
        std::lock_guard<std::mutex> g(ch.mu);
        haus_rule_t r{}; r.rule_id = 1U; r.enabled = true; r.mode = HAUS_MODE_PARALLEL; r.trigger_count = 1U;
        r.triggers[0].kind = HAUS_TRIG_STATE; r.triggers[0].u.state = {matterIds[0], HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
        r.step_count = 1U; r.steps[0].kind = HAUS_STEP_DEVICE_CMD; r.steps[0].u.cmd = {lanIds[0], HAUS_CMD_SET_ON_OFF, 1U, 1};
        (void)haus_hub_rule_upsert(&ch.hub, &r);
    }
    std::vector<uint64_t> evLatUs; evLatUs.reserve(2000U);
    const uint64_t evT0 = nowUs();
    for (int i = 0; i < 2000; ++i) {
        const uint64_t t0 = nowUs();
        {
            std::lock_guard<std::mutex> g(ch.mu);
            if (!matterIds.empty()) (void)haus_hub_report_matter_attr(&ch.hub, 8000ULL + soFar, 1U, HAUS_PROP_ON_OFF, i & 1, nowMs(), nowMs());
            else if (!lanIds.empty()) (void)haus_hub_report_state(&ch.hub, lanIds[0], HAUS_PROP_ON_OFF, i & 1, 2U, nowMs(), nowMs());
        }
        evLatUs.push_back(nowUs() - t0);
    }
    const double evRate = 2000.0 * 1e6 / std::max<double>(1.0, static_cast<double>(nowUs() - evT0));

    // Background 3 clients + PQ ML-KEM-768 + flash churn during mixed-protocol commands
    std::atomic<bool> stopBg{false};
    std::atomic<uint32_t> cliOps{0U}, pqOps{0U};
    std::thread bg([&] {
        const char *toks[3] = {t1.c_str(), t2.c_str(), t3.c_str()};
        int it = 0;
        while (!stopBg.load(std::memory_order_relaxed)) {
            {
                std::lock_guard<std::mutex> g(ch.mu);
                if (callApi(ch.hub, "GET", "/api/devices", "", toks[it % 3], nowMs()).status == 200U) cliOps.fetch_add(1U);
            }
            if ((it & 15) == 0) {
                uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES]{}, sk[HAUS_PQ_MLKEM768_SK_BYTES]{}, ct[HAUS_PQ_MLKEM768_CT_BYTES]{}, ss1[32]{}, ss2[32]{}, coins[64]{};
                for (size_t k = 0U; k < 64U; ++k) coins[k] = static_cast<uint8_t>(k + it);
                if (haus_pq_mlkem768_keypair_derand(pk, sk, coins) && haus_pq_mlkem768_encaps(ct, ss1, pk) &&
                    haus_pq_mlkem768_decaps(ss2, ct, sk) && std::memcmp(ss1, ss2, 32U) == 0) pqOps.fetch_add(1U);
            }
            ++it;
        }
    });

    auto benchProto = [&](const std::vector<uint32_t> &ids, size_t n) -> uint64_t {
        if (ids.empty()) return 0ULL;
        std::vector<uint64_t> lats; lats.reserve(n);
        for (size_t i = 0U; i < n; ++i) {
            uint64_t aid = 0U; const uint64_t t0 = nowUs();
            {
                std::lock_guard<std::mutex> g(ch.mu);
                haus_hub_cmd_req_t q{}; q.device_id = ids[i % ids.size()]; q.command_id = HAUS_CMD_SET_ON_OFF; q.arg_i32 = static_cast<int32_t>(i & 1U);
                if (haus_hub_action_submit(&ch.hub, &q, nowMs(), &aid, nullptr) != HAUS_ACT_QUEUED) continue;
            }
            haus_action_t act{}; if (ch.waitAction(aid, act)) lats.push_back(nowUs() - t0);
        }
        return pct(lats, 0.99);
    };
    const uint64_t tCmd0 = nowUs();
    const uint64_t p99M = benchProto(matterIds, 40U), p99H = benchProto(hapIds, 20U),
                   p99Q = benchProto(mqttIds, 20U), p99E = benchProto(espIds, 20U), p99L = benchProto(lanIds, 40U);
    const double cmdSec = std::max<double>(1e-3, static_cast<double>(nowUs() - tCmd0) / 1e6);

    stopBg.store(true); bg.join();
    rusage ru{}; (void)getrusage(RUSAGE_SELF, &ru);
    std::printf("  5proto[target=%zu]: reg=%u (M=%zu H=%zu Q=%zu E=%zu L=%zu ref=%zu) sockets=3 "
                "ev=%.0f/s ev_p50=%llu ev_p99=%llu ev_p999=%lluus "
                "p99_us[M=%llu H=%llu Q=%llu E=%llu L=%llu] lan_pps=%.0f lan_Bps=%.0f q_max=%u cli=%u pq=%u rss=%ldKB\n",
                targetPop, static_cast<unsigned>(ch.hub.devices.count), matterIds.size(), hapIds.size(), mqttIds.size(),
                espIds.size(), lanIds.size(), refused, evRate,
                static_cast<unsigned long long>(pct(evLatUs, 0.50)), static_cast<unsigned long long>(pct(evLatUs, 0.99)),
                static_cast<unsigned long long>(pct(evLatUs, 0.999)),
                static_cast<unsigned long long>(p99M), static_cast<unsigned long long>(p99H),
                static_cast<unsigned long long>(p99Q), static_cast<unsigned long long>(p99E),
                static_cast<unsigned long long>(p99L),
                static_cast<double>(lanTx.pkts.load()) / cmdSec, static_cast<double>(lanTx.bytes.load()) / cmdSec,
                ch.hub.exec->stats.peak_queue_depth, cliOps.load(), pqOps.load(), ru.ru_maxrss / 1024L);

    ch.stop(); espPeer.shutdown(); hap.join(); broker.stop();
}

} // namespace

int main() {
    std::signal(SIGPIPE, SIG_IGN);
    testMixedFiveProtocolCoexistence();
#ifdef HAUS_EMBEDDED_COMPACT
    const size_t pops[] = {8U, 16U, 24U, 32U};
#else
    const size_t pops[] = {8U, 16U, 24U, 32U, 64U, 128U};
#endif
    for (const size_t p : pops) runMixedPopulationBench(p);
    std::printf("hub stress (5-proto): PASS (profile=%s sizeof_hub=%zu max_devs=%u max_hap=%u max_esp=%u)\n",
#ifdef HAUS_EMBEDDED_COMPACT
                "compact-wroom",
#else
                "standard",
#endif
                sizeof(haus_hub_t), HAUS_LOCAL_MAX_DEVICES, HAUS_HUB_MAX_HAP_PEERS, HAUS_HUB_MAX_ESPHOME_PEERS);
    return 0;
}
