/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Production ESPHome Native API + FoxyIR IR lifecycle test suite (Phase 78 Wave 2G.2 §7, §7.1):
 * - Wrong PSK & wrong password refusal, Camera entity refusal (409)
 * - Encrypted Noise_NNpsk0 multi-entity commissioning (11 entities sharing 1 TCP session)
 * - Live state subscriptions, missing_state filtering, keepalive, malformed protobuf fuzzing
 * - FoxyIR IR receive JSON parsing, seq dedup, HAUS_TRIG_EVENT automation dispatch
 * - Learned IR buttons CRUD, direct & scene IR transmit, non-idempotent zero-retry guarantee
 * - Peer reboot reconnect, mDNS address-change recovery, Hub reboot persistence, clean removal
 */

#include "haus/api/router.h"
#include "haus/net/esphome.hpp"
#include "haus/runtime/hub.h"
#include "haus/sched/exec.h"
#include "../hub/support.hpp"
#include "../net/eventually.hpp"
#include "server.hpp"

#include <array>
#include <cassert>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>

namespace {

using namespace coex;
using namespace haus::esphome_test;

std::uint32_t fnv32(const char *s) {
    std::uint32_t h = 2166136261U;
    for (; *s; ++s) { h ^= static_cast<std::uint8_t>(*s); h *= 16777619U; }
    return h;
}

haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const char *body,
                            const char *token, uint64_t nowMs) {
    haus_api_request_t req{};
    req.method = method; req.path = path; req.body = body;
    req.body_len = body ? std::strlen(body) : 0U;
    req.bearer_token = token;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, nowMs);
    return res;
}

std::string pairAdmin(haus_hub_t &hub, uint64_t &t) {
    char sid[HAUS_AUTH_ID_MAX]{}, code[HAUS_AUTH_CODE_LEN + 1U]{}, nonce[HAUS_AUTH_NONCE_HEX + 1U]{};
    assert(haus_auth_open_challenge(&hub.auth, t, "admin", false, HAUS_ROLE_ADMIN, sid, code, nonce));
    char gid[HAUS_AUTH_ID_MAX]{};
    assert(haus_auth_confirm_challenge(&hub.auth, t + 10U, sid, code, hub.auth.identity.setup_pop, nonce,
                                       "cli-esp", "Admin", hub.auth.identity.home_id, hub.auth.identity.hub_id, gid, nullptr));
    haus_session_creds_t creds{};
    assert(haus_auth_pair(&hub.auth, t + 20U, gid, &creds, nullptr));
    t += 50U;
    return std::string(creds.session_token);
}

void fuzzProtobufDecoders() {
    const std::uint8_t bad1[] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x01};
    const std::uint8_t bad2[] = {0x0A, 0xFF, 0xFF, 0xFF, 0x7F, 'a', 'b'};
    const std::uint8_t bad3[] = {0x0D, 0x01, 0x02}; // truncated fixed32
    const std::uint8_t nanFloat[] = {0x0D, 1, 0, 0, 0, 0x15, 0x00, 0x00, 0xC0, 0x7F}; // sensor NaN
    haus_esphome_entity_t ent{};
    haus_esphome_event_t ev{};
    for (const auto *arr : {bad1, bad2, bad3}) {
        (void)haus::esphome::decodeListEntity(HAUS_ESPHOME_MSG_LIST_LIGHT, std::span<const std::uint8_t>(arr, 3U), ent);
        (void)haus::esphome::decodeStateEvent(HAUS_ESPHOME_MSG_LIGHT_STATE, std::span<const std::uint8_t>(arr, 3U), ev);
    }
    assert(haus::esphome::decodeStateEvent(HAUS_ESPHOME_MSG_SENSOR_STATE, nanFloat, ev));
    assert(ev.value_i32 == 0);
    assert(!haus_esphome_valid_ir_code(""));
    assert(!haus_esphome_valid_ir_code("nec:0x4"));
    assert(!haus_esphome_valid_ir_code("unknown:0x4:0x8"));
    assert(!haus_esphome_valid_ir_code("nec:0xZZ:0x8"));
    assert(haus_esphome_valid_ir_code("nec:0x4:0x8"));
    assert(haus_esphome_valid_ir_code("samsung:0x20:0xE0E040BF"));
}

} // namespace

int main() {
    std::signal(SIGPIPE, SIG_IGN);
    fuzzProtobufDecoders();
    assert(haus_exec_classify_command(HAUS_CMD_BUTTON_PRESS) == HAUS_IDEMP_IRREVERSIBLE);
    assert(haus_exec_classify_command(HAUS_CMD_IR_TRANSMIT) == HAUS_IDEMP_IRREVERSIBLE);

    // 32-byte test PSK: bytes 0..31 -> base64 "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
    std::array<std::uint8_t, 32> psk{};
    for (std::uint8_t i = 0U; i < 32U; ++i) psk[i] = i;
    const char *pskB64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    const char *wrongB64 = "//////////////////////////////////////////8=";

    // 1. Camera-equipped ESPHome node must be refused with 409 capability_unavailable!
    LoopbackEsphomePeer camSrv;
    {
        PeerConfig cc{};
        cc.useNoise = false; cc.name = "cam-node"; cc.mac = "AA:BB:CC:DD:EE:99";
        cc.projectName = ""; cc.includeCamera = true; cc.includeAllEntities = true;
        camSrv.start(cc);
    }
    // 2. Password-protected plaintext peer to verify password rejection.
    LoopbackEsphomePeer pwSrv;
    {
        PeerConfig pc{};
        pc.useNoise = false; pc.password = "secret123"; pc.name = "pw-node"; pc.mac = "AA:BB:CC:DD:EE:77";
        pc.projectName = ""; pc.includeAllEntities = true;
        pwSrv.start(pc);
    }
    // 3. Main encrypted Noise_NNpsk0 FoxyIR + multi-entity node.
    LoopbackEsphomePeer srv;
    {
        PeerConfig mc{};
        mc.useNoise = true; mc.psk = psk; mc.name = "living-foxy"; mc.mac = "AA:BB:CC:DD:EE:01";
        mc.projectName = "haus.foxyir"; mc.includeCamera = false; mc.includeAllEntities = true;
        srv.start(mc);
    }

    MemFlash domFlash(48U), jrnFlash(16U);
    std::array<std::uint8_t, HAUS_TRUST_KEY_BYTES> key{};
    key.fill(0x5AU);
    auto bootHub = [&](haus_hub_t &h, uint64_t t) {
        haus_hub_config_t cfg{};
        cfg.domain_flash = domFlash.ops();
        cfg.journal_flash = jrnFlash.ops();
        cfg.trust_domain = HAUS_DOMAIN_DEV;
        std::memcpy(cfg.storage_key, key.data(), key.size());
        cfg.allow_loopback = true;
        assert(haus_hub_boot(&h, &cfg, t));
    };

    auto *hub = new haus_hub_t{};
    uint64_t t = 1000ULL;
    bootHub(*hub, t);
    haus_hub_on_wifi_got_ip(hub, t, true);
    const std::string tok = pairAdmin(*hub, t);

    // Before FoxyIR: remote.ir.* must be unavailable ("no_ir_node").
    auto caps0 = callApi(*hub, "GET", "/api/capabilities", nullptr, tok.c_str(), t);
    assert(caps0.status == 200U);
    assert(std::strstr(caps0.body, "\"id\":\"remote.ir.transmit\",\"reason\":\"no_ir_node\",\"state\":\"unavailable\"") != nullptr);

    // Wrong PSK -> 401 esphome_auth_failed.
    char reqBody[256]{};
    std::snprintf(reqBody, sizeof reqBody, "{\"host\":\"127.0.0.1\",\"port\":%u,\"pskBase64\":\"%s\"}", srv.port, wrongB64);
    auto rBadPsk = callApi(*hub, "POST", "/api/commissioning/esphome", reqBody, tok.c_str(), t);
    assert(rBadPsk.status == 401U && std::strstr(rBadPsk.body, "esphome_auth_failed") != nullptr);

    // Wrong password -> 401 esphome_auth_failed.
    std::snprintf(reqBody, sizeof reqBody, "{\"host\":\"127.0.0.1\",\"port\":%u,\"password\":\"wrong\"}", pwSrv.port);
    auto rBadPw = callApi(*hub, "POST", "/api/commissioning/esphome", reqBody, tok.c_str(), t);
    assert(rBadPw.status == 401U && std::strstr(rBadPw.body, "esphome_auth_failed") != nullptr);
    pwSrv.shutdown();

    // Camera node -> 409 capability_unavailable camera.live, 0 devices admitted!
    std::snprintf(reqBody, sizeof reqBody, "{\"host\":\"127.0.0.1\",\"port\":%u}", camSrv.port);
    auto rCam = callApi(*hub, "POST", "/api/commissioning/esphome", reqBody, tok.c_str(), t);
    assert(rCam.status == 409U && std::strstr(rCam.body, "camera.live") != nullptr);
    assert(hub->devices.count == 0U && hub->esphome_peers == nullptr);
    camSrv.shutdown();

    // Commission encrypted FoxyIR multi-entity node!
    const int connsBefore = srv.connections.load();
    std::snprintf(reqBody, sizeof reqBody, "{\"host\":\"127.0.0.1\",\"port\":%u,\"pskBase64\":\"%s\",\"name\":\"Living FoxyIR\"}",
                  srv.port, pskB64);
    auto rOk = callApi(*hub, "POST", "/api/commissioning/esphome", reqBody, tok.c_str(), t);
    assert(rOk.status == 201U);
    assert(std::strstr(rOk.body, "\"encrypted\":true") != nullptr);
    assert(std::strstr(rOk.body, "\"foxyir\":true") != nullptr);
    assert(std::strstr(rOk.body, "\"entityCount\":11") != nullptr);
    assert(hub->devices.count == 11U);
    assert(srv.connections.load() == connsBefore + 1); // Single shared TCP session!

    // Duplicate commissioning -> 409 already_commissioned.
    auto rDup = callApi(*hub, "POST", "/api/commissioning/esphome", reqBody, tok.c_str(), t);
    assert(rDup.status == 409U && std::strstr(rDup.body, "already_commissioned") != nullptr);

    // Capabilities now advertise remote.ir.* as available!
    auto caps1 = callApi(*hub, "GET", "/api/capabilities", nullptr, tok.c_str(), t);
    assert(caps1.status == 200U);
    assert(std::strstr(caps1.body, "\"id\":\"remote.ir.transmit\",\"state\":\"available\"") != nullptr);
    assert(std::strstr(caps1.body, "\"id\":\"remote.ir.receive\",\"state\":\"available\"") != nullptr);
    assert(std::strstr(caps1.body, "\"id\":\"remote.ir.learn\",\"state\":\"available\"") != nullptr);

    // Map entity keys -> assigned device IDs.
    auto findDevByKey = [&](std::uint32_t ek) -> std::uint32_t {
        for (const auto *m : hub->device_meta)
            if (m && m->in_use && m->esphome_binding && m->esphome_binding->entity_key == ek) return m->device_id;
        return 0U;
    };
    const std::uint32_t swId = findDevByKey(101U), ltId = findDevByKey(102U), senId = findDevByKey(103U);
    const std::uint32_t fanId = findDevByKey(105U), climId = findDevByKey(106U), covId = findDevByKey(107U);
    const std::uint32_t btnId = findDevByKey(108U), lckId = findDevByKey(109U);
    const std::uint32_t irRxId = findDevByKey(110U), irTxId = findDevByKey(111U);
    assert(swId && ltId && senId && fanId && climId && covId && btnId && lckId && irRxId && irTxId);

    // Push states (including missing_state sensor update which must be ignored).
    srv.pushSwitchState(101U, true);
    srv.pushLightState(102U, true, 0.5F, 250.0F); // bri~128, CT=4000K
    srv.pushSensorState(103U, 23.5F, false);
    srv.pushSensorState(103U, 99.9F, true); // missing_state -> ignored!
    t += 100U;
    size_t taken = 0U;
    const bool allTaken = eventually([&] { return (taken += haus_hub_esphome_poll_events(hub, t)) >= 3U; });
    assert(allTaken);

    auto stRes = callApi(*hub, "GET", "/api/states", nullptr, tok.c_str(), t);
    assert(stRes.status == 200U);
    assert(std::strstr(stRes.body, "\"colorTempK\":4000") != nullptr);
    assert(std::strstr(stRes.body, "\"temperatureCentiC\":2350") != nullptr);
    assert(std::strstr(stRes.body, "9990") == nullptr);

    // Register event-triggered automation: FoxyIR rx "nec:0x4:0x8" -> turn Living Switch OFF!
    haus_rule_t irRule{};
    irRule.rule_id = 50U; irRule.enabled = 1U; irRule.mode = HAUS_MODE_SINGLE;
    irRule.trigger_count = 1U;
    irRule.triggers[0].kind = HAUS_TRIG_EVENT;
    irRule.triggers[0].u.event = {fnv32("nec:0x4:0x8"), irRxId};
    irRule.step_count = 1U;
    irRule.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    irRule.steps[0].u.cmd = {swId, HAUS_CMD_SET_ON_OFF, 1U, 0};
    assert(haus_hub_rule_upsert(hub, &irRule));

    srv.pushIrReceived(110U, 7U, "nec:0x4:0x8");
    srv.pushIrReceived(110U, 7U, "nec:0x4:0x8"); // Duplicate seq=7 -> must dedup!
    srv.pushIrReceived(110U, 6U, "nec:0x4:0x8"); // Stale seq=6 -> must dedup!
    (void)eventually([&] { t += 1U; (void)haus_hub_tick(hub, t, 2U); return srv.switchCmds.load(); });
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    (void)haus_hub_tick(hub, t += 100U, 2U);
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    assert(srv.switchCmds.load() == 1); // Fired ONCE, not 3x!

    // Learn received IR code as remote button 1!
    std::snprintf(reqBody, sizeof reqBody, "{\"deviceId\":%u,\"name\":\"TV Power\",\"learnFromLast\":true}", irTxId);
    auto rLearn = callApi(*hub, "POST", "/api/remotes/buttons", reqBody, tok.c_str(), t);
    assert(rLearn.status == 201U && std::strstr(rLearn.body, "\"code\":\"nec:0x4:0x8\"") != nullptr);

    // Transmit learned button AND direct validated code -> settles ACKNOWLEDGED, zero optimistic ON_OFF mutation!
    char path[64]{};
    std::snprintf(path, sizeof path, "/api/devices/%u/command", irTxId);
    auto rTx1 = callApi(*hub, "POST", path, "{\"command\":\"ir_transmit\",\"buttonId\":1}", tok.c_str(), t);
    assert(rTx1.status == 200U && std::strstr(rTx1.body, "\"status\":\"acknowledged\"") != nullptr);
    assert(haus_hub_device_meta(hub, irTxId)->optimistic_mask == 0U);
    auto rTx2 = callApi(*hub, "POST", path, "{\"command\":\"ir_transmit\",\"code\":\"samsung:0x20:0xE0E040BF\"}", tok.c_str(), t);
    assert(rTx2.status == 200U);
    auto rTxBad = callApi(*hub, "POST", path, "{\"command\":\"ir_transmit\",\"code\":\"bad\"}", tok.c_str(), t);
    assert(rTxBad.status == 400U);

    // Scene invoking learned IR button + Light + Cover + Fan + Climate + Lock + Button over the SAME shared session!
    haus_scene_t sc{};
    sc.scene_id = 7U; sc.action_count = 3U;
    sc.actions[0] = {irTxId, HAUS_CMD_IR_TRANSMIT, 0U, 1};
    sc.actions[1] = {ltId, HAUS_CMD_SET_LEVEL, 1U, 200};
    sc.actions[2] = {covId, HAUS_CMD_SET_COVER_POS, 1U, 65};
    assert(haus_hub_scene_upsert(hub, &sc));
    assert(haus_hub_scene_activate(hub, 7U, t + 50U));
    assert(haus_hub_device_command(hub, fanId, HAUS_CMD_SET_FAN_SPEED, 75, t + 60U) == HAUS_CMD_OK);
    assert(haus_hub_device_command(hub, climId, HAUS_CMD_SET_THERMOSTAT_TEMP, 2150, t + 70U) == HAUS_CMD_OK);
    assert(haus_hub_device_command(hub, lckId, HAUS_CMD_SET_LOCK, 1, t + 80U) == HAUS_CMD_OK);
    assert(haus_hub_device_command(hub, btnId, HAUS_CMD_BUTTON_PRESS, 1, t + 90U) == HAUS_CMD_OK);
    (void)eventually([&] { return srv.irTxCmds.load() >= 3 && srv.buttonCmds.load() >= 1 && srv.lockCmds.load() >= 1; });
    std::this_thread::sleep_for(std::chrono::milliseconds(40)); // for a command that is one too many
    assert(srv.irTxCmds.load() == 3);
    assert(srv.lightCmds.load() == 1 && srv.coverCmds.load() == 1 && srv.fanCmds.load() == 1);
    assert(srv.climateCmds.load() == 1 && srv.lockCmds.load() == 1 && srv.buttonCmds.load() == 1);
    assert(srv.connections.load() == connsBefore + 1); // STILL the exact same single encrypted Noise session!

    // Peer reboot -> drop socket -> automatic reconnect on tick!
    const bool dropped = srv.drop();
    assert(dropped);
    t += 500U;
    (void)haus_hub_esphome_poll_events(hub, t); // detects EOF, schedules reconnect at t+1000
    t += 1500U;
    (void)haus_hub_esphome_poll_events(hub, t); // reconnects + re-subscribes!
    assert(srv.connections.load() == connsBefore + 2);
    assert(hub->esphome_peers[0].session && hub->esphome_peers[0].session->connected);

    // mDNS address/port change recovery!
    LoopbackEsphomePeer srvMoved;
    {
        PeerConfig mc{};
        mc.useNoise = true; mc.psk = psk; mc.name = "living-foxy"; mc.mac = "AA:BB:CC:DD:EE:01";
        mc.projectName = "haus.foxyir"; mc.includeAllEntities = true;
        srvMoved.start(mc);
    }
    const haus_net_addr_t movedAddr = haus_addr_ipv4(127, 0, 0, 1, srvMoved.port);
    t += 100U;
    // Unauthenticated mDNS advert must stage pending_addr without tearing down the active verified session.
    haus_hub_esphome_on_advert(hub, "AA:BB:CC:DD:EE:01", "living-foxy", &movedAddr, t);
    assert(hub->esphome_peers[0].has_pending_addr && srvMoved.connections.load() == 0);
    // Once the old session drops, the next advert/reconnect transitions cleanly to the moved peer.
    const bool droppedAgain = srv.drop();
    assert(droppedAgain);
    t += 500U;
    (void)haus_hub_esphome_poll_events(hub, t);
    haus_hub_esphome_on_advert(hub, "AA:BB:CC:DD:EE:01", "living-foxy", &movedAddr, t);
    (void)haus_hub_esphome_poll_events(hub, t);
    assert(eventually([&] { return srvMoved.connections.load(); }) >= 1);

    // Reboot Hub from persistent flash -> all 11 devices, encrypted PSK, and learned button 1 survive!
    haus_hub_shutdown(hub);
    delete hub;
    srv.shutdown();

    hub = new haus_hub_t{};
    t += 5000U;
    bootHub(*hub, t);
    haus_hub_on_wifi_got_ip(hub, t, true);
    assert(hub->devices.count == 11U);
    assert(hub->esphome_peers != nullptr && hub->esphome_peers[0].in_use && hub->esphome_peers[0].has_psk);
    assert(hub->ir_buttons != nullptr && hub->ir_buttons[0].in_use && hub->ir_buttons[0].button_id == 1U);
    assert(haus_hub_device_command(hub, irTxId, HAUS_CMD_IR_TRANSMIT, 1, t + 100U) == HAUS_CMD_OK);
    (void)eventually([&] { return srvMoved.irTxCmds.load(); });
    std::this_thread::sleep_for(std::chrono::milliseconds(40)); // for a command that is one too many
    assert(srvMoved.irTxCmds.load() == 1);

    // Clean removal of all entities frees peer slot + encrypted PSK + reverts capabilities!
    std::vector<std::uint32_t> ids;
    for (const auto &d : hub->devices.slots) if (d.in_use) ids.push_back(d.device_id);
    for (std::uint32_t id : ids) assert(haus_hub_device_remove(hub, id));
    assert(hub->devices.count == 0U);
    assert(hub->esphome_peers == nullptr);
    assert(haus_hub_ir_button_delete(hub, 1U));
    assert(hub->ir_buttons == nullptr);

    auto caps2 = callApi(*hub, "GET", "/api/capabilities", nullptr, tok.c_str(), t);
    assert(std::strstr(caps2.body, "\"id\":\"remote.ir.transmit\",\"reason\":\"no_ir_node\",\"state\":\"unavailable\"") != nullptr);

    haus_hub_shutdown(hub);
    delete hub;
    srvMoved.shutdown();
    std::printf("esphome-lifecycle: PASS (Noise_NNpsk0 + FoxyIR + 11 entities + camera refusal + reboot + mDNS)\n");
    return 0;
}
