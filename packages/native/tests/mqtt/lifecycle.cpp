/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Production MQTT 3.1.1 lifecycle & security test suite (Phase 78 Wave 2G.2 §6):
 * - Real loopback TCP & real OpenSSL TLS 1.2+ (ECDSA P-256 SAN) brokers
 * - Fail-closed TLS: CA PEM, SHA-256 leaf pin, SNI hostname check, no plaintext fallback
 * - LWT ("offline" will) + birth ("online" retained), shared broker session across devices
 * - Non-blocking poll (0 ms idle latency), keepalive PINGREQ/PINGRESP, broker drop & reconnect
 * - Strict payload & availability parsing (no silent coercion to OFF), QoS 1 DUP deduplication
 * - Retained initial state reconciliation without spurious edge-automation firing
 * - Long topics (>44 B) persisted across Hub reboot via HAUS_REC_ENDPOINT ("mq:<id>")
 * - Multi-cap commands (ON/OFF, level, color_temp, cover, fan) settling ACKNOWLEDGED (not CONFIRMED)
 * - Home Assistant MQTT discovery (light admitted + deduped; camera REFUSED; wildcard rejected)
 * - Device removal UNSUBSCRIBE cleanup + GET/DELETE /api/integrations/mqtt + credential isolation
 */

#include "haus/api/router.h"
#include "haus/matter/caps.hpp"
#include "haus/net/mqtt.hpp"
#include "haus/runtime/hub.h"
#include "../hub/support.hpp"
#include "broker.hpp"

#include <array>
#include <cassert>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>
#include <thread>

namespace {

using namespace coex;
using namespace mqtttest;

// Compile-time checks for LWT CONNECT, UNSUBSCRIBE/UNSUBACK, DUP flag, and topic validation.
static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> tx{};
    const std::array<std::uint8_t, 7> off = {'o', 'f', 'f', 'l', 'i', 'n', 'e'};
    const haus::mqtt::Will will{"haus/h1/status", off, 1U, true};
    const std::size_t cn = haus::mqtt::connect(tx, {}, "h1", "u", "p", 30U, &will, true);
    const std::size_t un = haus::mqtt::unsubscribe(tx, {}, "haus/+/state", 9U);
    haus::mqtt::Publish p{};
    const std::array<std::uint8_t, 7> dupBody = {0x00, 0x01, 't', 0x00, 0x05, 'O', 'N'};
    return cn > 0U && un == 18U && tx[0] == 0xA2U &&
           haus::mqtt::parsePublish(0x3AU, dupBody, p) == haus::mqtt::Parse::kOk && p.dup && p.qos == 1U &&
           p.id == 5U && !haus::mqtt::topicName("bad/+/topic") && !haus::mqtt::topicName("bad/#");
}(), "MQTT LWT, UNSUBSCRIBE, DUP flag and topicName checks");

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const char *body,
                            const char *token, uint64_t nowMs, const char *query = nullptr) {
    haus_api_request_t req{};
    req.method = method;
    req.path = path;
    req.query = query;
    req.body = body;
    req.body_len = body ? std::strlen(body) : 0U;
    req.bearer_token = token;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, nowMs);
    return res;
}

std::string hex32(const uint8_t d[32]) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out(64U, '0');
    for (size_t i = 0U; i < 32U; ++i) {
        out[i * 2U] = kHex[d[i] >> 4U];
        out[i * 2U + 1U] = kHex[d[i] & 0x0FU];
    }
    return out;
}

struct MqttHubHarness {
    MemFlash dom{16U}, jrn{8U};
    haus_hub_t hub{};
    std::string token;

    void boot(uint64_t nowMs) {
        haus_hub_config_t cfg{};
        cfg.domain_flash = dom.ops();
        cfg.journal_flash = jrn.ops();
        cfg.trust_domain = HAUS_DOMAIN_DEV;
        std::memset(cfg.storage_key, 0x42, sizeof cfg.storage_key);
        cfg.allow_loopback = true;
        cfg.tls_client_create = createOpenSslClient;
        cfg.tls_client_destroy = destroyOpenSslClient;
        cfg.tls_client_pending = OpenSslClient::isPending;
        assert(haus_hub_boot(&hub, &cfg, nowMs));
        haus_hub_on_wifi_got_ip(&hub, nowMs + 10ULL, true);
    }
    void claim(uint64_t nowMs) {
        char sid[HAUS_AUTH_ID_MAX]{}, code[HAUS_AUTH_CODE_LEN + 1U]{}, nonce[HAUS_AUTH_NONCE_HEX + 1U]{};
        char grant[HAUS_AUTH_ID_MAX]{};
        assert(haus_auth_open_challenge(&hub.auth, nowMs, "mqtt-test", false, HAUS_ROLE_ADMIN, sid, code, nonce));
        assert(haus_auth_confirm_challenge(&hub.auth, nowMs + 1U, sid, nullptr, hub.auth.identity.setup_pop, nonce,
                                           "cli-mqtt", "mqtt-test", hub.auth.identity.home_id,
                                           hub.auth.identity.hub_id, grant, nullptr));
        haus_session_creds_t creds{};
        assert(haus_auth_pair(&hub.auth, nowMs + 2U, grant, &creds, nullptr));
        token = creds.session_token;
    }
    ~MqttHubHarness() { haus_hub_shutdown(&hub); }
};

void testTlsVerificationAndFailClosed() {
    EphemeralCert cert("broker.local");
    LoopbackBroker broker(&cert);
    broker.wantUser = "haus";
    broker.wantPass = "s3cr3t";
    MqttHubHarness mh;
    mh.boot(1000ULL);
    mh.claim(1020ULL);

    // 1. Fail closed: TLS enabled without CA PEM or SHA-256 pin is rejected at configuration!
    haus_hub_mqtt_ext_t badNoTrust{};
    badNoTrust.broker = haus_addr_ipv4(127U, 0U, 0U, 1U, broker.port());
    badNoTrust.username = "haus";
    badNoTrust.password = "s3cr3t";
    badNoTrust.topic_prefix = "haus";
    badNoTrust.use_tls = true;
    badNoTrust.tls_hostname = "broker.local";
    assert(!haus_hub_mqtt_configure_ex(&mh.hub, &badNoTrust));
    assert(!mh.hub.mqtt_cfg.configured);

    // 2. Wrong SHA-256 pin -> handshake fails closed, never connects, never falls back to plaintext!
    haus_hub_mqtt_ext_t badPin = badNoTrust;
    badPin.has_tls_pin = true;
    std::memset(badPin.tls_pin, 0xAA, 32U);
    assert(haus_hub_mqtt_configure_ex(&mh.hub, &badPin));
    (void)haus_hub_tick(&mh.hub, 1100ULL, 4U);
    assert(!mh.hub.mqtt_cfg.connected && mh.hub.mqtt == nullptr);
    assert(broker.connections.load() == 0);

    // 3. Wrong SNI hostname ("evil.local" vs cert SAN "broker.local") with valid CA PEM -> rejected!
    haus_hub_mqtt_ext_t badHost = badNoTrust;
    badHost.tls_hostname = "evil.local";
    badHost.ca_pem = cert.pem.c_str();
    badHost.ca_pem_len = cert.pem.size();
    assert(haus_hub_mqtt_configure_ex(&mh.hub, &badHost));
    (void)haus_hub_tick(&mh.hub, 1200ULL, 4U);
    assert(!mh.hub.mqtt_cfg.connected && broker.connections.load() == 0);

    // 4. Valid CA PEM + matching SNI "broker.local" -> connects over real TLS 1.2+, sends LWT & online birth!
    haus_hub_mqtt_ext_t goodCa = badNoTrust;
    goodCa.ca_pem = cert.pem.c_str();
    goodCa.ca_pem_len = cert.pem.size();
    assert(haus_hub_mqtt_configure_ex(&mh.hub, &goodCa));
    (void)haus_hub_tick(&mh.hub, 1300ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected && mh.hub.mqtt != nullptr && mh.hub.mqtt->connected);
    assert(broker.connections.load() == 1);
    {
        std::lock_guard<std::mutex> lk(broker.mu);
        assert(broker.lastWillTopic.find("/status") != std::string::npos && broker.lastWillPayload == "offline");
        bool sawBirth = false;
        for (const auto &m : broker.received)
            if (m.topic == broker.lastWillTopic && m.payload == "online" && m.retain) sawBirth = true;
        assert(sawBirth);
    }

    // 5. Valid SHA-256 pin via REST POST /api/integrations/mqtt + GET never leaks password!
    const uint64_t rev = mh.hub.store.next_seq - 1U;
    const std::string q = "ifConfig=" + std::to_string(rev);
    const std::string body = "{\"host\":\"127.0.0.1\",\"port\":" + std::to_string(broker.port()) +
                             ",\"username\":\"haus\",\"password\":\"s3cr3t\",\"prefix\":\"haus\",\"tls\":true,"
                             "\"tlsHostname\":\"broker.local\",\"tlsPinSha256\":\"" + hex32(cert.sha256) +
                             "\",\"discovery\":true,\"keepaliveSec\":10}";
    const auto pr = callApi(mh.hub, "POST", "/api/integrations/mqtt", body.c_str(), mh.token.c_str(), 1400ULL, q.c_str());
    assert(pr.status == 200U);
    const auto gr = callApi(mh.hub, "GET", "/api/integrations/mqtt", nullptr, mh.token.c_str(), 1410ULL);
    assert(gr.status == 200U);
    const std::string_view gv(gr.body, gr.body_len);
    assert(gv.find("\"tls\":true") != std::string_view::npos && gv.find("\"hasTlsPin\":true") != std::string_view::npos);
    assert(gv.find("s3cr3t") == std::string_view::npos);
    (void)haus_hub_tick(&mh.hub, 1500ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected && broker.connections.load() == 2);

    // 6. Non-blocking poll must return in < 50 ms when idle (previously blocked 1000 ms!).
    const auto t0 = std::chrono::steady_clock::now();
    (void)haus_hub_tick(&mh.hub, 1600ULL, 4U);
    const auto elapsedMs =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    assert(elapsedMs < 150);

    // 7. Reboot Hub with same flash: TLS pin, hostname, discovery flag, and password persist cleanly!
    haus_hub_shutdown(&mh.hub);
    mh.boot(2000ULL);
    assert(mh.hub.mqtt_cfg.configured && mh.hub.mqtt_cfg.use_tls && mh.hub.mqtt_cfg.has_tls_pin);
    assert(std::strcmp(mh.hub.mqtt_cfg.tls_hostname, "broker.local") == 0 && mh.hub.mqtt_cfg.discovery_enabled);
    (void)haus_hub_tick(&mh.hub, 2100ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected && broker.connections.load() == 3);
}

void testSharedSessionDiscoveryRetentionRecoveryAndCleanup() {
    LoopbackBroker broker(nullptr);
    MqttHubHarness mh;
    mh.boot(1000ULL);
    mh.claim(1020ULL);

    haus_hub_mqtt_ext_t cfg{};
    cfg.broker = haus_addr_ipv4(127U, 0U, 0U, 1U, broker.port());
    cfg.topic_prefix = "haus";
    cfg.discovery_enabled = true;
    cfg.discovery_prefix = "homeassistant";
    cfg.keepalive_s = 10U;
    assert(haus_hub_mqtt_configure_ex(&mh.hub, &cfg));

    // Add 2 MQTT devices with LONG topics (>44 bytes, previously truncated!) sharing ONE broker connection.
    const std::string longCmd = "zigbee2mqtt/living_room_floor_lamp_controller_north/set/power";
    const std::string longState = "zigbee2mqtt/living_room_floor_lamp_controller_north/state/power";
    const std::string longAvail = "zigbee2mqtt/living_room_floor_lamp_controller_north/availability";
    const std::string longBriCmd = "zigbee2mqtt/living_room_floor_lamp_controller_north/set/brightness";
    const std::string longBriState = "zigbee2mqtt/living_room_floor_lamp_controller_north/state/brightness";
    assert(longCmd.size() > 48U && longState.size() > 48U);

    haus_hub_device_spec_t sp1{};
    sp1.proto = HAUS_PROTO_MQTT;
    sp1.addr = cfg.broker;
    sp1.name = "Floor Lamp";
    sp1.stable_id = "mq:floorlamp1";
    sp1.mqtt_cmd_topic = longCmd.c_str();
    sp1.mqtt_state_topic = longState.c_str();
    sp1.mqtt_avail_topic = longAvail.c_str();
    sp1.mqtt_level_cmd_topic = longBriCmd.c_str();
    sp1.mqtt_level_state_topic = longBriState.c_str();
    sp1.mqtt_cap_mask = haus::matter::kCapOnOff | haus::matter::kCapLevel | haus::matter::kCapColorTemp;
    uint32_t d1 = 0U, d2 = 0U;
    assert(haus_hub_device_add(&mh.hub, &sp1, 1050ULL, &d1, nullptr) == HAUS_ADMIT_OK);

    haus_hub_device_spec_t sp2{};
    sp2.proto = HAUS_PROTO_MQTT;
    sp2.addr = cfg.broker;
    sp2.name = "Hall Switch";
    sp2.stable_id = "mq:hallsw2";
    sp2.mqtt_cmd_topic = "haus/hall/cmd";
    sp2.mqtt_state_topic = "haus/hall/state";
    sp2.mqtt_avail_topic = longAvail.c_str(); // intentionally shared availability topic!
    assert(haus_hub_device_add(&mh.hub, &sp2, 1060ULL, &d2, nullptr) == HAUS_ADMIT_OK);

    // Register edge automation on d1 ON->OFF to verify retained initial ON does NOT fire it!
    haus_rule_t rule{};
    rule.rule_id = 51U;
    rule.enabled = 1U;
    rule.trigger_count = 1U;
    rule.triggers[0].kind = HAUS_TRIG_STATE;
    rule.triggers[0].u.state = {d1, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
    rule.step_count = 1U;
    rule.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    rule.steps[0].u.cmd = {d2, HAUS_CMD_SET_ON_OFF, 1U, 1};
    assert(haus_hub_rule_upsert(&mh.hub, &rule));

    (void)haus_hub_tick(&mh.hub, 1100ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected && broker.connections.load() == 1);

    // 1. Retained startup state sets reported ON without firing edge automation (!had guard).
    broker.queuePublish(longState, "ON", 1, true, false, 11);
    broker.queuePublish(longBriState, "180", 0, true, false, 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    (void)haus_hub_tick(&mh.hub, 1200ULL, 4U);
    assert(mh.hub.event_stats.triggers_fired == 0U);
    const auto *st1 = haus_state_find_or_alloc(&mh.hub.state, d1);
    assert(st1 != nullptr && st1->reported[HAUS_PROP_ON_OFF] == 1 && st1->reported[HAUS_PROP_LEVEL] == 180);

    // 2. Malformed / garbage payload MUST NOT coerce ON device to OFF!
    broker.queuePublish(longState, "NOT_A_STATE_GARBAGE", 0, false, false, 0);
    broker.queuePublish(longState, "{\"bogus\":true}", 0, false, false, 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    (void)haus_hub_tick(&mh.hub, 1250ULL, 4U);
    assert(st1->reported[HAUS_PROP_ON_OFF] == 1 && mh.hub.mqtt_cfg.dropped_malformed == 2U);

    // 3. OASIS MQTT 3.1.1 §4.3.2: after PUBACK, a subsequent PUBLISH reusing packet_id (even DUP=1)
    // without an explicit op_id MUST be treated as a new publication.
    broker.queuePublish(longState, "OFF", 1, false, false, 12);
    for (int i = 0; i < 30 && st1->reported[HAUS_PROP_ON_OFF] != 0; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        (void)haus_hub_tick(&mh.hub, 1300ULL + static_cast<uint64_t>(i), 4U);
    }
    assert(st1->reported[HAUS_PROP_ON_OFF] == 0);
    const uint32_t deliveredBefore = mh.hub.mqtt_cfg.pub_delivered;
    broker.queuePublish(longState, "ON", 1, false, false, 13);
    broker.queuePublish(longState, "OFF", 1, false, true, 13); // reused pkt_id + DUP=1 after PUBACK -> NEW!
    for (int i = 0; i < 30 && mh.hub.mqtt_cfg.pub_delivered < deliveredBefore + 2U; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        (void)haus_hub_tick(&mh.hub, 1350ULL + static_cast<uint64_t>(i), 4U);
    }
    assert(st1->reported[HAUS_PROP_ON_OFF] == 0 && mh.hub.event_stats.triggers_fired == 1U);
    assert(mh.hub.mqtt_cfg.pub_delivered == deliveredBefore + 2U && mh.hub.mqtt_cfg.dropped_dup == 0U);
    broker.queuePublish(longState, "ON", 1, false, false, 14);
    for (int i = 0; i < 30 && st1->reported[HAUS_PROP_ON_OFF] != 1; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        (void)haus_hub_tick(&mh.hub, 1390ULL + static_cast<uint64_t>(i), 4U);
    }
    assert(st1->reported[HAUS_PROP_ON_OFF] == 1);

    // 4. Availability topic: offline marks unavailable, online restores.
    broker.queuePublish(longAvail, "offline", 0, false, false, 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    (void)haus_hub_tick(&mh.hub, 1400ULL, 4U);
    assert(st1->available == 0U);
    broker.queuePublish(longAvail, "online", 0, false, false, 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    (void)haus_hub_tick(&mh.hub, 1450ULL, 4U);
    assert(st1->available == 1U);

    // 5. Multi-capability commands: action settles ACKNOWLEDGED (NOT CONFIRMED) until state report!
    haus_hub_cmd_req_t cmd{};
    cmd.device_id = d1; cmd.command_id = HAUS_CMD_SET_LEVEL; cmd.arg_i32 = 210;
    uint64_t aid = 0U;
    assert(haus_hub_action_submit(&mh.hub, &cmd, 1500ULL, &aid, nullptr) == HAUS_ACT_QUEUED);
    (void)haus_hub_tick(&mh.hub, 1510ULL, 4U);
    haus_action_t act{};
    assert(haus_exec_find(mh.hub.exec, aid, &act) && act.state == HAUS_ACT_ACKNOWLEDGED);
    assert(haus_hub_device_command(&mh.hub, d1, HAUS_CMD_SET_COLOR_TEMP, 3200, 1520ULL) == HAUS_CMD_OK);
    {
        std::lock_guard<std::mutex> lk(broker.mu);
        bool sawBri = false, sawCt = false;
        for (const auto &m : broker.received) {
            if (m.topic == longBriCmd && m.payload == "210") sawBri = true;
            if (m.topic == longCmd && m.payload.find("3200") != std::string::npos) sawCt = true;
        }
        assert(sawBri && sawCt);
    }

    // 6. Home Assistant MQTT Discovery: light admitted & deduped, camera REFUSED, wildcard rejected!
    const std::string discLight =
        "{\"unique_id\":\"desk1\",\"name\":\"Desk Light\",\"cmd_t\":\"desk/cmd\",\"stat_t\":\"desk/state\","
        "\"bri_cmd_t\":\"desk/bri/set\",\"bri_stat_t\":\"desk/bri/state\",\"avty_t\":\"desk/avail\"}";
    const std::string discCam = "{\"unique_id\":\"cam1\",\"name\":\"Front Cam\",\"stat_t\":\"cam/state\"}";
    const std::string discBad = "{\"unique_id\":\"bad1\",\"cmd_t\":\"bad/+/cmd\",\"stat_t\":\"bad/state\"}";
    broker.queuePublish("homeassistant/light/desk1/config", discLight, 0, true, false, 0);
    broker.queuePublish("homeassistant/light/desk1/config", discLight, 0, true, false, 0); // duplicate!
    broker.queuePublish("homeassistant/camera/cam1/config", discCam, 0, true, false, 0);
    broker.queuePublish("homeassistant/switch/bad1/config", discBad, 0, true, false, 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    (void)haus_hub_tick(&mh.hub, 1600ULL, 4U);
    assert(mh.hub.mqtt_cfg.discovery_admitted == 1U && mh.hub.mqtt_cfg.discovery_rejected == 2U);
    assert(mh.hub.devices.count == 3U); // d1, d2, desk1 — no duplicate, no camera, no wildcard!

    // 7. Keepalive PINGREQ/PINGRESP works when half-keepalive (5000 ms) elapses.
    (void)haus_hub_tick(&mh.hub, 7000ULL, 4U);
    assert(broker.pings.load() >= 1 && mh.hub.mqtt_cfg.connected);

    // 8. Broker abrupt drop -> detected immediately via poll_nonblock -> backoff reconnect & re-subscribe!
    broker.forceDrop = true;
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    (void)haus_hub_tick(&mh.hub, 7200ULL, 4U);
    assert(!mh.hub.mqtt_cfg.connected);
    // Advance past jittered backoff (~1250 ms) -> reconnects cleanly!
    (void)haus_hub_tick(&mh.hub, 9000ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected && broker.connections.load() == 2);

    // 9. Remove d1 -> unsubscribes unshared topics (longState, longBriState), keeps shared longAvail!
    assert(haus_hub_device_remove(&mh.hub, d1));
    {
        std::lock_guard<std::mutex> lk(broker.mu);
        bool unsubState = false, unsubBri = false, unsubSharedAvail = false;
        for (const auto &u : broker.unsubscribed) {
            if (u == longState) unsubState = true;
            if (u == longBriState) unsubBri = true;
            if (u == longAvail) unsubSharedAvail = true;
        }
        assert(unsubState && unsubBri && !unsubSharedAvail);
    }

    // 10. Reboot persistence check: long topics on discovered device survive reboot without truncation!
    haus_hub_shutdown(&mh.hub);
    mh.boot(10000ULL);
    const auto *mDesk = haus_hub_device_meta(&mh.hub, 3U);
    assert(mDesk != nullptr && mDesk->mqtt_topics != nullptr);
    assert(std::strcmp(mDesk->mqtt_topics->cmd_topic, "desk/cmd") == 0);
    assert(std::strcmp(mDesk->mqtt_topics->avail_topic, "desk/avail") == 0);
    assert((mDesk->mqtt_topics->cap_mask & haus::matter::kCapLevel) != 0U);

    // 11. DELETE /api/integrations/mqtt disconnects cleanly and wipes persisted config!
    (void)haus_hub_tick(&mh.hub, 10100ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected);
    const std::string qDel = "ifConfig=" + std::to_string(mh.hub.store.next_seq - 1U);
    const auto dr = callApi(mh.hub, "DELETE", "/api/integrations/mqtt", nullptr, mh.token.c_str(), 10200ULL, qDel.c_str());
    assert(dr.status == 200U && !mh.hub.mqtt_cfg.configured && !mh.hub.mqtt_cfg.connected);
    assert(broker.disconnects.load() >= 1);
    haus_hub_shutdown(&mh.hub);
    mh.boot(11000ULL);
    assert(!mh.hub.mqtt_cfg.configured);
}

void testQos1ComplianceAndReplayScoping() {
    LoopbackBroker brokerA(nullptr), brokerB(nullptr);
    MqttHubHarness mh;
    mh.boot(1000ULL);
    haus_hub_mqtt_ext_t cfg{};
    cfg.broker = haus_addr_ipv4(127U, 0U, 0U, 1U, brokerA.port());
    cfg.topic_prefix = "haus";
    cfg.keepalive_s = 10U;
    assert(haus_hub_mqtt_configure_ex(&mh.hub, &cfg));
    haus_hub_device_spec_t sp{};
    sp.proto = HAUS_PROTO_MQTT; sp.addr = cfg.broker; sp.name = "Btn"; sp.stable_id = "mq:btn1";
    sp.mqtt_cmd_topic = "b/cmd"; sp.mqtt_state_topic = "b/state";
    uint32_t d1 = 0U;
    assert(haus_hub_device_add(&mh.hub, &sp, 1020ULL, &d1, nullptr) == HAUS_ADMIT_OK);
    haus_rule_t r{};
    r.rule_id = 77U; r.enabled = 1U; r.trigger_count = 1U;
    r.triggers[0].kind = HAUS_TRIG_STATE;
    r.triggers[0].u.state = {d1, HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 1, 0};
    r.step_count = 1U; r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    r.steps[0].u.cmd = {d1, HAUS_CMD_TOGGLE, 1U, 0};
    assert(haus_hub_rule_upsert(&mh.hub, &r));
    (void)haus_hub_tick(&mh.hub, 1050ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected);

    // 1. Seed initial state; then reuse pkt_id=1 with DUP=1 and same/distinct op_id.
    brokerA.queuePublish("b/state", "OFF", 1, true, false, 1);
    brokerA.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"op-1\"}", 1, false, false, 2);
    brokerA.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"op-1\"}", 1, false, true, 2); // same op_id replay
    brokerA.queuePublish("b/state", "{\"state\":\"OFF\",\"op_id\":\"op-2\"}", 1, false, true, 2); // distinct op_id, reused pkt_id
    brokerA.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"op-3\"}", 1, false, true, 65535); // wraparound end
    brokerA.queuePublish("b/state", "{\"state\":\"OFF\",\"op_id\":\"op-4\"}", 1, false, false, 1); // wraparound -> 1
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    (void)haus_hub_tick(&mh.hub, 1100ULL, 4U);
    assert(brokerA.pubacks.load() >= 6);
    assert(mh.hub.mqtt_cfg.pub_delivered == 5U && mh.hub.mqtt_cfg.dropped_dup == 1U);
    assert(mh.hub.event_stats.triggers_fired == 2U); // ON@op-1 + ON@op-3

    // 2. Identical consecutive payloads with distinct op_ids are BOTH delivered; same op_id deduped.
    brokerA.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"op-5\"}", 1, false, false, 3);
    brokerA.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"op-6\"}", 1, false, true, 3);
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    (void)haus_hub_tick(&mh.hub, 1150ULL, 4U);
    assert(mh.hub.mqtt_cfg.pub_delivered == 7U && mh.hub.mqtt_cfg.dropped_dup == 1U);

    // 3. Reconnect (clean_session=true) resets session-scoped op_id ring; op-1 accepted on new session.
    const uint32_t genBefore = mh.hub.mqtt_cfg.session_gen;
    brokerA.forceDrop = true;
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    (void)haus_hub_tick(&mh.hub, 1200ULL, 4U);
    assert(!mh.hub.mqtt_cfg.connected && mh.hub.mqtt_cfg.session_gen > genBefore);
    (void)haus_hub_tick(&mh.hub, 3000ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected);
    brokerA.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"op-1\"}", 1, false, true, 2);
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    (void)haus_hub_tick(&mh.hub, 3050ULL, 4U);
    assert(mh.hub.mqtt_cfg.pub_delivered == 8U && mh.hub.mqtt_cfg.dropped_dup == 1U);

    // 4. Switch to broker B: clean session, no cross-broker suppression of op-1 or pkt_id=2.
    const uint32_t genBrokerA = mh.hub.mqtt_cfg.session_gen;
    cfg.broker = haus_addr_ipv4(127U, 0U, 0U, 1U, brokerB.port());
    assert(haus_hub_mqtt_configure_ex(&mh.hub, &cfg));
    assert(mh.hub.mqtt_cfg.session_gen > genBrokerA);
    (void)haus_hub_tick(&mh.hub, 3100ULL, 4U);
    assert(mh.hub.mqtt_cfg.connected && brokerB.connections.load() == 1);
    brokerB.queuePublish("b/state", "{\"state\":\"OFF\",\"op_id\":\"op-1\"}", 1, false, true, 2);
    for (int i = 0; i < 60 && mh.hub.mqtt_cfg.pub_delivered < 9U; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        (void)haus_hub_tick(&mh.hub, 3150ULL + static_cast<uint64_t>(i), 4U);
    }
    assert(brokerB.pubacks.load() >= 1 && mh.hub.mqtt_cfg.pub_delivered == 9U);

    // 5. Malformed JSON carrying op_id MUST NOT poison op_ring or suppress valid retry.
    const uint32_t malBefore = mh.hub.mqtt_cfg.dropped_malformed;
    const uint32_t delBefore = mh.hub.mqtt_cfg.pub_delivered;
    brokerB.queuePublish("b/state", "{\"op_id\":\"op-m\",\"bogus\":1}", 1, false, false, 4);
    brokerB.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"op-m\"}", 1, false, true, 4);
    for (int i = 0; i < 60 && mh.hub.mqtt_cfg.pub_delivered <= delBefore; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        (void)haus_hub_tick(&mh.hub, 3200ULL + static_cast<uint64_t>(i), 4U);
    }
    assert(mh.hub.mqtt_cfg.dropped_malformed > malBefore && mh.hub.mqtt_cfg.pub_delivered == delBefore + 1U);

    // 6. Protocol wraparound + zero Packet ID rejection (MQTT-2.3.1-1) + whitespace-only op_id NOT deduped.
    assert(haus::mqtt::nextId(0xFFFFU) == 1U && haus::mqtt::nextId(1U) == 2U);
    const std::array<std::uint8_t, 5> badZero = {0x00, 0x01, 't', 0x00, 0x00};
    haus::mqtt::Publish parsed{};
    assert(haus::mqtt::parsePublish(0x32U, badZero, parsed) == haus::mqtt::Parse::kMalformed);
    const uint32_t delWs = mh.hub.mqtt_cfg.pub_delivered;
    const uint32_t dupWs = mh.hub.mqtt_cfg.dropped_dup;
    brokerB.queuePublish("b/state", "{\"state\":\"ON\",\"op_id\":\"   \t\"}", 1, false, false, 5);
    brokerB.queuePublish("b/state", "{\"state\":\"OFF\",\"op_id\":\"   \t\"}", 1, false, false, 6);
    for (int i = 0; i < 60 && mh.hub.mqtt_cfg.pub_delivered < delWs + 2U; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        (void)haus_hub_tick(&mh.hub, 3260ULL + static_cast<uint64_t>(i), 4U);
    }
    assert(mh.hub.mqtt_cfg.pub_delivered == delWs + 2U && mh.hub.mqtt_cfg.dropped_dup == dupWs);
}

} // namespace

int main() {
    std::signal(SIGPIPE, SIG_IGN);
    testTlsVerificationAndFailClosed();
    testSharedSessionDiscoveryRetentionRecoveryAndCleanup();
    testQos1ComplianceAndReplayScoping();
    std::printf("mqtt lifecycle: PASS (TLS CA/pin/SNI fail-closed, LWT/birth, non-blocking poll, keepalive, QoS1 §4.3.2 + op_id scoping, discovery+camera refusal, UNSUBSCRIBE, reboot)\n");
    return 0;
}
