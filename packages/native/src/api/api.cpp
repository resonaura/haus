/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Unified local HTTP & WebSocket API router for embedded Haus Hubs (haus/api/router.h).
 * Zero libstdc++/exceptions/RTTI; strict auth-first and server-side capability enforcement.
 */

#include "haus/api/handlers.hpp"

#include "haus/caps.h"
#include "haus/crypto/secure.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <span>
#include <string_view>

namespace {

using namespace haus::api_detail;
namespace wire = haus::wire;
namespace json = haus::json;

void writeCapabilities(const haus_hub_t &hub, const haus_api_request_t &req, haus_api_response_t &res) {
    std::snprintf(res.etag, sizeof res.etag, "\"caps-%lu\"", static_cast<unsigned long>(hub.caps_rev));
    if (req.if_none_match != nullptr && std::strcmp(req.if_none_match, res.etag) == 0) {
        res.status = 304U;
        res.body_len = 0U;
        res.body[0] = '\0';
        return;
    }
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    char hwJson[HAUS_CAPS_JSON_MAX]{};
    const int hwLen = haus_capabilities_format_json(&hub.caps, hwJson, sizeof hwJson);
    w.text("{\"schema\":\"haus.capabilities.v1\",\"schemaVersion\":1,\"revision\":");
    w.decimal(hub.caps_rev);
    w.text(",\"hubId\":");
    json::string(w, hub.auth.identity.hub_id);
    w.text(",\"hardware\":");
    w.text(hwLen > 0 ? std::string_view(hwJson, static_cast<std::size_t>(hwLen)) : "{}");
    w.text(",\"capabilities\":{\"local_control\":{\"status\":\"supported\",\"provider\":\"local\"},");
    w.text("\"automations.local\":{\"status\":\"supported\",\"provider\":\"local\"},");
    w.text("\"camera.live\":{\"status\":\"unsupported\",\"reason\":\"hardware_policy\"},");
    w.text("\"nvr.recording\":{\"status\":\"unsupported\",\"reason\":\"hardware_policy\"},");
    w.text("\"bluetooth\":{\"status\":");
    w.text((hub.caps.radio_flags & HAUS_CAP_RADIO_BLE) != 0U ? "\"supported\"" : "\"unsupported\"");
    w.text("},\"matter.controller\":{\"status\":");
    w.text(hub.matter.is_ready != nullptr && hub.matter.is_ready(hub.matter.ctx) ? "\"supported\"" : "\"unavailable\"");
    w.text("},\"homekit.controller\":{\"status\":\"supported\",\"provider\":\"local\"}}}");
    res.status = 200U;
    res.body_len = w.finish();
}

void handleDevices(haus_hub_t &hub, std::string_view method, std::string_view path, const FlatJson &body,
                   std::uint64_t nowMs, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    std::uint32_t devId = 0U;
    if (method == "GET" && path == "/api/devices") {
        w.text("{\"devices\":[");
        bool firstDev = true;
        for (const auto &d : hub.devices.slots) {
            if (d.in_use == 0U) continue;
            const auto *m = haus_hub_device_meta(&hub, d.device_id);
            if (!firstDev) w.put(',');
            firstDev = false;
            w.put('{');
            bool f = true;
            kvU64(w, f, "id", d.device_id);
            kvStr(w, f, "name", m != nullptr ? m->name : "Device");
            kvStr(w, f, "protocol", protoName(d.proto));
            kvStr(w, f, "stableId", d.stable_id);
            kvStr(w, f, "roomId", m != nullptr ? m->room_id : "");
            char ipBuf[48]{};
            (void)haus_net_addr_format(&d.addr, ipBuf, sizeof ipBuf);
            kvStr(w, f, "address", ipBuf);
            kvU64(w, f, "port", d.addr.port);
            kvBool(w, f, "online", d.online != 0U);
            kvBool(w, f, "on", d.last_on_off != 0U);
            w.put('}');
        }
        w.text("]}");
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }
    if (method == "POST" && path == "/api/devices") {
        const char *protoStr = body.str("protocol"), *hostStr = body.str("host");
        std::int64_t port = 80, ch = 0, pver = 33, aid = 0, iid = 0, mnode = 0, devIdIn = 0;
        (void)body.hasInt("port", port);
        (void)body.hasInt("channel", ch);
        (void)body.hasInt("protoVer", pver);
        (void)body.hasInt("hapAid", aid);
        (void)body.hasInt("hapIid", iid);
        (void)body.hasInt("matterNodeId", mnode);
        (void)body.hasInt("id", devIdIn);
        haus_hub_device_spec_t spec{};
        spec.device_id = devIdIn > 0 ? static_cast<std::uint32_t>(devIdIn) : 0U;
        spec.proto = protoStr != nullptr ? parseProtoName(protoStr) : HAUS_PROTO_NONE;
        if (hostStr == nullptr || port <= 0 || port > 65535 ||
            !parseIpv4(hostStr, static_cast<std::uint16_t>(port), spec.addr)) {
            writeError(res, 400U, "invalid_device_address");
            return;
        }
        spec.name = body.str("name");
        spec.stable_id = body.str("stableId");
        spec.room_id = body.str("roomId");
        spec.channel = static_cast<std::uint8_t>(ch >= 0 && ch <= 255 ? ch : 0);
        spec.proto_ver = static_cast<std::uint8_t>(pver >= 0 && pver <= 255 ? pver : 33);
        spec.hap_aid = aid > 0 ? static_cast<std::uint64_t>(aid) : 0U;
        spec.hap_iid = iid > 0 ? static_cast<std::uint64_t>(iid) : 0U;
        spec.matter_node_id = mnode > 0 ? static_cast<std::uint64_t>(mnode) : 0U;
        spec.mqtt_cmd_topic = body.str("mqttCmdTopic");
        spec.mqtt_state_topic = body.str("mqttStateTopic");
        std::array<std::uint8_t, HAUS_HUB_CRED_MAX> cred{};
        std::size_t credLen = 0U;
        if (const char *chex = body.str("credentialHex")) {
            if (!parseHexBytes(chex, cred.data(), cred.size(), credLen)) {
                writeError(res, 400U, "invalid_credential_hex");
                return;
            }
            spec.credential = cred.data();
            spec.credential_len = credLen;
        }
        haus_camera_evidence_t ev{};
        ev.homekit_category = -1;
        const char *advType = body.str("deviceType");
        const char *svcType = body.str("serviceType");
        std::int64_t hkCat = -1, mDt = 0;
        std::uint32_t mDtVal = 0U;
        bool hasEv = false;
        if (advType != nullptr) {
            ev.platforms = &advType;
            ev.platform_count = 1U;
            hasEv = true;
        }
        if (svcType != nullptr) {
            ev.service_types = &svcType;
            ev.service_type_count = 1U;
            hasEv = true;
        }
        if (body.hasInt("homekitCategory", hkCat) && hkCat >= 0) {
            ev.homekit_category = static_cast<std::int32_t>(hkCat);
            hasEv = true;
        }
        if (body.hasInt("matterDeviceType", mDt) && mDt > 0) {
            mDtVal = static_cast<std::uint32_t>(mDt);
            ev.matter_device_types = &mDtVal;
            ev.matter_device_type_count = 1U;
            hasEv = true;
        }
        if (hasEv) spec.camera_evidence = &ev;
        std::uint32_t assigned = 0U, camSignals = 0U;
        const haus_admit_result_t adm = haus_hub_device_add(&hub, &spec, nowMs, &assigned, &camSignals);
        haus::crypto::zeroize(cred);
        if (adm == HAUS_ADMIT_CAMERA_REFUSED) {
            writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
            return;
        }
        if (adm != HAUS_ADMIT_OK) {
            writeError(res, 400U, "device_admission_failed");
            return;
        }
        w.text("{\"id\":");
        w.decimal(assigned);
        w.text(",\"admitted\":true}");
        res.status = 201U;
        res.body_len = w.finish();
        return;
    }
    if (method == "POST" && pathPrefixId(path, "/api/devices/", "/command", devId)) {
        std::uint16_t cmdId = HAUS_CMD_SET_ON_OFF;
        std::int32_t arg = body.flag("on", false) ? 1 : 0;
        const char *cmdStr = body.str("command");
        std::int64_t valInt = 0;
        if (cmdStr != nullptr && std::strcmp(cmdStr, "toggle") == 0) cmdId = HAUS_CMD_TOGGLE;
        else if (cmdStr != nullptr && std::strcmp(cmdStr, "setLevel") == 0) {
            cmdId = HAUS_CMD_SET_LEVEL;
            if (body.hasInt("value", valInt)) arg = static_cast<std::int32_t>(valInt);
        } else if (body.hasInt("value", valInt)) {
            arg = static_cast<std::int32_t>(valInt);
        }
        const haus_cmd_result_t rc = haus_hub_device_command(&hub, devId, cmdId, arg, nowMs);
        if (rc != HAUS_CMD_OK) {
            writeError(res, 502U, "command_failed");
            return;
        }
        w.text("{\"ok\":true,\"deviceId\":");
        w.decimal(devId);
        w.text(",\"homeRevision\":");
        w.decimal(hub.state.home_revision);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }
    if (method == "DELETE" && pathPrefixId(path, "/api/devices/", "", devId)) {
        if (!haus_hub_device_remove(&hub, devId)) {
            writeError(res, 404U, "device_not_found");
            return;
        }
        w.text("{\"deleted\":true}");
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }
    writeError(res, 404U, "not_found");
}

} // namespace

extern "C" {

bool haus_api_extract_bearer(const char *auth_header, char *out, size_t out_cap) {
    if (auth_header == nullptr || out == nullptr || out_cap < 2U) return false;
    std::string_view s(auth_header);
    if (s.size() < 8U || std::memcmp(s.data(), "Bearer ", 7U) != 0) return false;
    std::size_t i = 7U;
    while (i < s.size() && s[i] == ' ') ++i;
    const std::size_t len = s.size() - i;
    if (len == 0U || len >= out_cap) return false;
    for (std::size_t k = 0U; k < len; ++k) {
        const char c = s[i + k];
        const bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '-';
        if (!ok) return false;
        out[k] = c;
    }
    out[len] = '\0';
    return true;
}

size_t haus_api_format_live_event(haus_live_event_kind_t kind, uint32_t entity_id, const char *detail,
                                  uint32_t home_rev, uint32_t caps_rev, char *out, size_t out_cap) {
    if (out == nullptr || out_cap < 16U) return 0U;
    wire::Text w{std::span<char>(out, out_cap)};
    const char *type = kind == HAUS_LIVE_STATE_DELTA      ? "state.delta"
                       : kind == HAUS_LIVE_DEVICE_CHANGE  ? "device.updated"
                       : kind == HAUS_LIVE_CAPS_CHANGE    ? "capabilities.changed"
                       : kind == HAUS_LIVE_PAIRING_REQ    ? "pairing.requested"
                       : kind == HAUS_LIVE_AUTOMATION_RUN ? "automation.run"
                                                          : "event";
    w.put('{');
    bool f = true;
    kvStr(w, f, "type", type);
    kvU64(w, f, "entityId", entity_id);
    kvStr(w, f, "detail", detail != nullptr ? detail : "");
    kvU64(w, f, "homeRevision", home_rev);
    kvU64(w, f, "capabilitiesRevision", caps_rev);
    w.put('}');
    return w.finish();
}

void haus_api_handle(haus_hub_t *hub, const haus_api_request_t *req, haus_api_response_t *res, uint64_t now_ms) {
    if (res == nullptr) return;
    std::memset(res, 0, sizeof *res);
    if (hub == nullptr || !hub->booted || req == nullptr || req->method == nullptr || req->path == nullptr) {
        writeError(*res, 503U, "hub_unavailable");
        return;
    }
    FlatJson body{};
    if (!parseFlatJson(req->body, req->body_len, body)) {
        writeError(*res, 400U, "malformed_json");
        return;
    }
    const std::string_view method(req->method), path(req->path);
    const haus_client_session_t *caller = haus_auth_authenticate(&hub->auth, now_ms, req->bearer_token);
    if (handlePublicAuth(*hub, method, path, *req, body, caller, now_ms, *res)) return;

    if (caller == nullptr) {
        writeError(*res, 401U, "authentication_required");
        return;
    }
    // Centralized fail-closed route-level authorization policy (Wave 1 §7.6).
    const AuthLevel required = classifyRoute(method, path);
    if (!roleSatisfies(caller->role, required)) {
        writeError(*res, 403U, required == AuthLevel::Admin ? "admin_required" : "insufficient_role");
        return;
    }
    // Server-side capability enforcement (§17/§18): cameras & NVR are never served on Nano/Mini.
    if (path.size() >= 12U && std::string_view(path.data(), 12U) == "/api/cameras" &&
        !haus_design_serves(hub->caps.design_mask, HAUS_CAP_CAMERA_LIVE)) {
        writeError(*res, 409U, "capability_unavailable", "capability", "camera.live");
        return;
    }
    wire::Text w{std::span<char>(res->body, sizeof res->body)};
    std::uint32_t id = 0U;
    if (method == "GET" && path == "/api/capabilities") {
        writeCapabilities(*hub, *req, *res);
        return;
    }
    if (method == "GET" && path == "/api/auth/session") {
        w.text("{\"session\":{");
        bool f = true;
        kvStr(w, f, "sessionId", caller->session_id);
        kvStr(w, f, "clientId", caller->client_id);
        kvStr(w, f, "role", roleName(caller->role));
        w.text("}}");
        res->status = 200U;
        res->body_len = w.finish();
        return;
    }
    if (method == "POST" && path == "/api/auth/logout") {
        const char *targetSid = body.str("sessionId");
        if (targetSid == nullptr || targetSid[0] == '\0') targetSid = caller->session_id;
        if (std::strcmp(targetSid, caller->session_id) != 0 && caller->role != HAUS_ROLE_ADMIN) {
            writeError(*res, 403U, "admin_required");
            return;
        }
        if (!haus_auth_logout(&hub->auth, targetSid)) {
            writeError(*res, 404U, "session_not_found");
            return;
        }
        w.text("{\"status\":\"logged_out\"}");
        res->status = 200U;
        res->body_len = w.finish();
        return;
    }
    if (method == "GET" && path == "/api/auth/pairing-requests") {
        w.text("{\"requests\":[");
        if (hub->auth.challenge.active && now_ms < hub->auth.challenge.expires_ms) {
            w.put('{');
            bool f = true;
            kvStr(w, f, "sessionId", hub->auth.challenge.session_id);
            kvStr(w, f, "requesterName", hub->auth.challenge.requester_name);
            kvStr(w, f, "challengeCode", hub->auth.challenge.code);
            kvStr(w, f, "role", roleName(hub->auth.challenge.assigned_role));
            kvBool(w, f, "approved", hub->auth.challenge.approved);
            kvU64(w, f, "expiresAt", hub->auth.challenge.expires_ms);
            w.put('}');
        }
        w.text("]}");
        res->status = 200U;
        res->body_len = w.finish();
        return;
    }
    if (method == "POST" &&
        (path == "/api/auth/pairing-requests/approve" || path == "/api/auth/pairing-requests/dismiss")) {
        const bool approve = path == "/api/auth/pairing-requests/approve";
        haus_client_role_t role = HAUS_ROLE_MEMBER;
        if (approve && body.str("role") != nullptr) {
            role = parseExplicitRole(body.str("role"));
            if (role == HAUS_ROLE_NONE) {
                writeError(*res, 400U, "invalid_role");
                return;
            }
        }
        if (!haus_auth_decide_challenge(&hub->auth, body.str("sessionId"), approve, role)) {
            writeError(*res, 404U, "pairing_not_found");
            return;
        }
        w.put('{');
        bool f = true;
        kvBool(w, f, approve ? "approved" : "dismissed", true);
        if (approve) {
            kvStr(w, f, "sessionId", hub->auth.challenge.session_id);
            kvStr(w, f, "role", roleName(hub->auth.challenge.assigned_role));
            kvStr(w, f, "challengeCode", hub->auth.challenge.code);
        }
        w.put('}');
        res->status = 200U;
        res->body_len = w.finish();
        return;
    }
    if (method == "GET" && (path == "/api/status" || path == "/api/availability")) {
        w.put('{');
        bool f = true;
        kvStr(w, f, "hubId", hub->auth.identity.hub_id);
        kvStr(w, f, "product", hub->caps.product != nullptr ? hub->caps.product : "nano");
        kvStr(w, f, "wifiState", haus_wifi_rec_state_name(hub->wifi_rec.state));
        kvU64(w, f, "bootCount", hub->boot_count);
        kvU64(w, f, "uptimeMs", now_ms >= hub->boot_mono_ms ? now_ms - hub->boot_mono_ms : 0U);
        kvU64(w, f, "devices", hub->devices.count);
        kvU64(w, f, "automations", haus_auto_active_rule_count(&hub->automations));
        kvU64(w, f, "homeRevision", hub->state.home_revision);
        kvU64(w, f, "journalHead", hub->journal.stats.head_seq);
        w.put('}');
        res->status = 200U;
        res->body_len = w.finish();
        return;
    }
    if (method == "GET" && path == "/api/states") {
        w.text("{\"homeRevision\":");
        w.decimal(hub->state.home_revision);
        w.text(",\"states\":[");
        bool first = true;
        for (const auto &s : hub->state.slots) {
            if (s.in_use == 0U) continue;
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvU64(w, f, "endpointId", s.endpoint_id);
            kvU64(w, f, "rev", s.rev);
            kvBool(w, f, "available", s.available != 0U);
            kvBool(w, f, "on", s.reported[HAUS_PROP_ON_OFF] != 0);
            kvI64(w, f, "level", s.reported[HAUS_PROP_LEVEL]);
            w.put('}');
        }
        w.text("]}");
        res->status = 200U;
        res->body_len = w.finish();
        return;
    }
    if (path.size() >= 12U && std::string_view(path.data(), 12U) == "/api/devices") {
        handleDevices(*hub, method, path, body, now_ms, *res);
        return;
    }
    if (path.size() >= 9U && std::string_view(path.data(), 9U) == "/api/sync") {
        handleSync(*hub, method, path, *req, body, *res);
        return;
    }
    if (handleRoomsAndDiag(*hub, method, path, body, *res)) return;
    if (handleCommissioning(*hub, method, path, body, now_ms, *res)) return;
    if (method == "POST" && pathPrefixId(path, "/api/scenes/", "/activate", id)) {
        if (!haus_hub_scene_activate(hub, id, now_ms)) {
            writeError(*res, 404U, "scene_not_found");
            return;
        }
        w.text("{\"activated\":true,\"sceneId\":");
        w.decimal(id);
        w.put('}');
        res->status = 200U;
        res->body_len = w.finish();
        return;
    }
    if (method == "POST" && path == "/api/automations") {
        std::int64_t rid = 0, trigEp = 0, toVal = 1, actEp = 0, actVal = 1;
        if (!body.hasInt("id", rid) || !body.hasInt("triggerEndpointId", trigEp) ||
            !body.hasInt("actionEndpointId", actEp) || rid <= 0 || trigEp <= 0 || actEp <= 0) {
            writeError(*res, 400U, "invalid_automation");
            return;
        }
        (void)body.hasInt("triggerTo", toVal);
        (void)body.hasInt("actionValue", actVal);
        haus_rule_t rule{};
        rule.rule_id = static_cast<std::uint32_t>(rid);
        rule.enabled = 1U;
        rule.mode = HAUS_MODE_SINGLE;
        rule.trigger_count = 1U;
        rule.triggers[0].kind = HAUS_TRIG_STATE;
        rule.triggers[0].u.state.endpoint_id = static_cast<std::uint32_t>(trigEp);
        rule.triggers[0].u.state.property_id = HAUS_PROP_ON_OFF;
        rule.triggers[0].u.state.flags = HAUS_TRIG_FLAG_MATCH_TO;
        rule.triggers[0].u.state.to_value = static_cast<std::int32_t>(toVal);
        rule.step_count = 1U;
        rule.steps[0].kind = HAUS_STEP_DEVICE_CMD;
        rule.steps[0].u.cmd.endpoint_id = static_cast<std::uint32_t>(actEp);
        rule.steps[0].u.cmd.command_id = HAUS_CMD_SET_ON_OFF;
        rule.steps[0].u.cmd.idempotent = 1U;
        rule.steps[0].u.cmd.arg_i32 = static_cast<std::int32_t>(actVal);
        if (!haus_hub_rule_upsert(hub, &rule)) {
            writeError(*res, 500U, "automation_store_failed");
            return;
        }
        w.text("{\"id\":");
        w.decimal(rule.rule_id);
        w.text(",\"saved\":true}");
        res->status = 201U;
        res->body_len = w.finish();
        return;
    }
    if (method == "GET" && path == "/api/preferences") {
        std::size_t len = 0U;
        if (hub->store.mounted &&
            haus_domain_get(&hub->store, HAUS_REC_PREFERENCES, "hub", reinterpret_cast<std::uint8_t *>(res->body),
                            sizeof res->body - 1U, &len, nullptr) == HAUS_STORE_OK) {
            res->body[len] = '\0';
            res->body_len = len;
        } else {
            w.text("{}");
            res->body_len = w.finish();
        }
        res->status = 200U;
        return;
    }
    if (method == "PATCH" && path == "/api/preferences" && req->body != nullptr && req->body_len > 0U &&
        req->body_len <= HAUS_DOMAIN_MAX_VAL) {
        if (hub->store.mounted) {
            (void)haus_domain_put(&hub->store, HAUS_REC_PREFERENCES, "hub",
                                  reinterpret_cast<const std::uint8_t *>(req->body), req->body_len, false, nullptr);
        }
        std::memcpy(res->body, req->body, req->body_len);
        res->body[req->body_len] = '\0';
        res->body_len = req->body_len;
        res->status = 200U;
        return;
    }
    writeError(*res, 404U, "not_found");
}

} // extern "C"
