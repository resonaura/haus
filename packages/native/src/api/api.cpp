/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/api/actions.hpp"
#include "haus/api/domain.hpp"
#include "haus/api/handlers.hpp"
#include "haus/api/manifest.hpp"
#include "haus/api/pq.hpp"
#include "haus/api/sync.hpp"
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

HAUS_API_NOINLINE void handleDevices(haus_hub_t &hub, std::string_view method, std::string_view path,
                                     const haus_api_request_t &req, const FlatJson &body,
                                     const haus_client_session_t *caller, std::uint64_t nowMs,
                                     haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    std::uint32_t devId = 0U;
    if (routeIs(method, path, "GET", "/api/devices")) {
        Page page{};
        const auto head = hub.store.next_seq ? hub.store.next_seq - 1U : 0U;
        if (!page.begin(req.query ? req.query : "", head, 500U)) {
            writeError(res, 409U, "snapshot_changed");
            return;
        }
        w.text("{\"devices\":[");
        bool firstDev = true;
        for (const auto &d : hub.devices.slots) {
            if (d.in_use == 0U || !page.include(w)) continue;
            if (d.online != 0U) haus_poll_notify_ui(&hub.sched, d.device_id, nowMs);
            const auto *m = haus_hub_device_meta(&hub, d.device_id);
            if (!firstDev) w.put(',');
            firstDev = false;
            char idStr[16]{};
            std::snprintf(idStr, sizeof idStr, "%lu", static_cast<unsigned long>(d.device_id));
            const char *name = m != nullptr ? m->name : "Device";
            const char *proto = protoName(d.proto);
            const char *avail = d.online != 0U ? "online" : "offline";
            w.put('{');
            bool f = true;
            kvStr(w, f, "id", idStr);
            kvU64(w, f, "numericId", d.device_id);
            kvStr(w, f, "name", name);
            kvStr(w, f, "category", deviceCategory(d, m));
            kvStr(w, f, "protocol", proto);
            w.text(",\"connectivity\":{\"protocol\":");
            json::string(w, proto);
            w.put('}');
            kvStr(w, f, "stableId", d.stable_id);
            if (m != nullptr && m->room_id[0] != '\0') kvStr(w, f, "roomId", m->room_id);
            char ipBuf[48]{};
            (void)haus_net_addr_format(&d.addr, ipBuf, sizeof ipBuf);
            kvStr(w, f, "host", ipBuf);
            kvU64(w, f, "port", d.addr.port);
            kvStr(w, f, "availability", avail);
            kvBool(w, f, "online", d.online != 0U);
            kvBool(w, f, "on", d.last_on_off != 0U);
            w.text(",\"endpoints\":[{\"id\":");
            json::string(w, idStr);
            w.text(",\"name\":");
            json::string(w, name);
            w.text(",\"availability\":");
            json::string(w, avail);
            w.text(",\"capabilities\":");
            writeDeviceCapabilities(w, d, m);
            w.text("}]}");
        }
        page.finish(w, head, res);
        return;
    }
    if (routeIs(method, path, "POST", "/api/devices")) {
        const char *protoStr = body.str("protocol"), *hostStr = body.str("host");
        std::int64_t port = 80, ch = 0, pver = 33, devIdIn = 0, hkCat = -1, mDt = 0;
        haus_hub_device_spec_t spec{};
        if (!body.optionalInt("id", devIdIn) || devIdIn < 0 || devIdIn >= UINT32_MAX) {
            writeError(res, 400U, "invalid_device_id");
            return;
        }
        spec.device_id = static_cast<std::uint32_t>(devIdIn);
        spec.proto = protoStr != nullptr ? parseProtoName(protoStr) : HAUS_PROTO_NONE;
        port = defaultPortForProto(spec.proto);
        if (hostStr == nullptr || !body.optionalInt("port", port) || port <= 0 || port > 65535 ||
            !parseIpv4(hostStr, static_cast<std::uint16_t>(port), spec.addr)) {
            writeError(res, 400U, "invalid_device_address");
            return;
        }
        if (!body.optionalInt("channel", ch) || ch < 0 || ch > UINT8_MAX ||
            !body.optionalInt("protoVer", pver) || pver < 0 || pver > UINT8_MAX ||
            !body.optionalInt("homekitCategory", hkCat) || hkCat < -1 || hkCat > UINT16_MAX ||
            !body.optionalInt("matterDeviceType", mDt) || mDt < 0 || mDt > UINT32_MAX) {
            writeError(res, 400U, "invalid_device_metadata");
            return;
        }
        for (const char *key : {"deviceType", "serviceType", "credentialHex", "name", "roomId", "mqttCmdTopic",
                                "mqttStateTopic", "mqttAvailTopic", "mqttLevelCmdTopic", "mqttLevelStateTopic"}) {
            if (body.find(key) && !body.str(key)) {
                writeError(res, 400U, "invalid_device_metadata");
                return;
            }
        }
        haus_camera_evidence_t ev{};
        ev.homekit_category = static_cast<std::int32_t>(hkCat);
        const char *advType = body.str("deviceType"), *svcType = body.str("serviceType");
        const auto mDtVal = static_cast<std::uint32_t>(mDt);
        if (advType) { ev.platforms = &advType; ev.platform_count = 1U; }
        if (svcType) { ev.service_types = &svcType; ev.service_type_count = 1U; }
        if (mDt) { ev.matter_device_types = &mDtVal; ev.matter_device_type_count = 1U; }
        // A manual add cannot prove HAP, Matter, or ESPHome identity, pairing or descriptors.
        if (spec.proto == HAUS_PROTO_HAP_IP || spec.proto == HAUS_PROTO_MATTER_WIFI ||
            spec.proto == HAUS_PROTO_MATTER_EXT_THREAD || spec.proto == HAUS_PROTO_ESPHOME) {
            if (haus_camera_refusal(hub.caps.design_mask, &ev))
                writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
            else writeError(res, 409U, "commissioning_required");
            return;
        }
        if (body.find("hapAid") || body.find("hapIid") || body.find("matterNodeId")) {
            writeError(res, 400U, "invalid_device_metadata");
            return;
        }
        spec.name = body.str("name");
        spec.stable_id = body.str("stableId");
        spec.room_id = body.str("roomId");
        spec.channel = static_cast<std::uint8_t>(ch);
        spec.proto_ver = static_cast<std::uint8_t>(pver);
        spec.mqtt_cmd_topic = body.str("mqttCmdTopic");
        spec.mqtt_state_topic = body.str("mqttStateTopic");
        spec.mqtt_avail_topic = body.str("mqttAvailTopic");
        spec.mqtt_level_cmd_topic = body.str("mqttLevelCmdTopic");
        spec.mqtt_level_state_topic = body.str("mqttLevelStateTopic");
        spec.camera_evidence = &ev;
        std::array<std::uint8_t, HAUS_HUB_CRED_MAX> cred{};
        std::size_t credLen = 0U;
        if (const char *chex = body.str("credentialHex")) {
            if (!parseHexBytes(chex, cred.data(), cred.size(), credLen)) {
                haus::crypto::zeroize(cred);
                writeError(res, 400U, "invalid_credential_hex");
                return;
            }
            spec.credential = cred.data();
            spec.credential_len = credLen;
        }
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
        (void)finishJson(res, w, 201U);
        return;
    }
    if (method == "POST" && pathPrefixId(path, "/api/devices/", "/command", devId)) {
        handleDeviceCommandEx(hub, devId, req, body, caller, nowMs, res);
        return;
    }
    if (method == "PATCH" && pathPrefixId(path, "/api/devices/", "", devId)) {
        handleDevicePatch(hub, devId, body, res);
        return;
    }
    if (method == "DELETE" && pathPrefixId(path, "/api/devices/", "", devId)) {
        if (!haus_hub_device_remove(&hub, devId)) {
            writeError(res, 404U, "device_not_found");
            return;
        }
        w.text("{\"deleted\":true}");
        (void)finishJson(res, w);
        return;
    }
    writeError(res, 404U, "not_found");
}

HAUS_API_NOINLINE void handleJsonApi(haus_hub_t &hub, std::string_view method, std::string_view path,
                                     const haus_api_request_t &req, haus_api_response_t &res, uint64_t now_ms) {
    FlatJson body{};
    struct BodyScrub {
        FlatJson &b;
        ~BodyScrub() { haus::crypto::zeroize(b); }
    } scrub{body};
    if (!parseFlatJson(req.body, req.body_len, body) ||
        (path != "/api/preferences" && (body.invalid || body.nested ||
         (body.hasMembers && path != "/api/scenes" && !startsWith(path, "/api/scenes/"))))) {
        writeError(res, 400U, "malformed_json");
        return;
    }
    const haus_client_session_t *caller = haus_auth_authenticate(&hub.auth, now_ms, req.bearer_token);
    if (handlePublicAuth(hub, method, path, req, body, caller, now_ms, res)) return;

    if (caller == nullptr) {
        writeError(res, 401U, "authentication_required");
        return;
    }
    const AuthLevel required = classifyRoute(method, path);
    if (!roleSatisfies(caller->role, required)) {
        writeError(res, 403U, required == AuthLevel::Admin ? "admin_required" : "insufficient_role");
        return;
    }
    std::string_view expected;
    const bool provided = req.query && queryParam(req.query, "ifConfig", expected);
    if (!provided && configMutation(method, path)) {
        writeError(res, 428U, "config_revision_required");
        return;
    }
    if (method != "GET" && provided) {
        const auto seq = wire::integer(expected);
        const auto head = hub.store.next_seq ? hub.store.next_seq - 1U : 0U;
        if (!seq || *seq < 0 || static_cast<std::uint64_t>(*seq) != head) {
            writeError(res, 409U, "config_revision_conflict");
            return;
        }
    }
    if (path.size() >= 12U && std::string_view(path.data(), 12U) == "/api/cameras" &&
        !haus_design_serves(hub.caps.design_mask, HAUS_CAP_CAMERA_LIVE)) {
        writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        return;
    }
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    struct NotifyConfig {
        haus_hub_t &hub;
        std::uint64_t before;
        ~NotifyConfig() {
            if (hub.booted && hub.store.next_seq != before && hub.on_live)
                hub.on_live(hub.live_ctx, HAUS_LIVE_DEVICE_CHANGE, 0U, "config");
        }
    } config{hub, hub.store.next_seq};
    if (routeIs(method, path, "GET", "/api/capabilities")) { writeCapabilitiesManifest(hub, req, res); return; }
    if (routeIs(method, path, "GET", "/api/auth/session")) {
        w.text("{\"session\":{");
        bool f = true;
        kvStr(w, f, "sessionId", caller->session_id);
        kvStr(w, f, "clientId", caller->client_id);
        kvStr(w, f, "role", roleName(caller->role));
        w.text("}}");
        (void)finishJson(res, w);
        return;
    }
    if (routeIs(method, path, "POST", "/api/auth/logout")) {
        const char *targetSid = body.str("sessionId");
        if (targetSid == nullptr || targetSid[0] == '\0') targetSid = caller->session_id;
        if (std::strcmp(targetSid, caller->session_id) != 0 && caller->role != HAUS_ROLE_ADMIN) {
            writeError(res, 403U, "admin_required"); return;
        }
        if (!haus_auth_logout(&hub.auth, targetSid)) { writeError(res, 404U, "session_not_found"); return; }
        w.text("{\"status\":\"logged_out\"}");
        (void)finishJson(res, w);
        return;
    }
    if (routeIs(method, path, "GET", "/api/auth/pairing-requests")) {
        w.text("{\"requests\":[");
        if (hub.auth.challenge.active && now_ms < hub.auth.challenge.expires_ms) {
            w.put('{');
            bool f = true;
            kvStr(w, f, "sessionId", hub.auth.challenge.session_id);
            kvStr(w, f, "requesterName", hub.auth.challenge.requester_name);
            kvStr(w, f, "challengeCode", hub.auth.challenge.code);
            kvStr(w, f, "role", roleName(hub.auth.challenge.assigned_role));
            kvBool(w, f, "approved", hub.auth.challenge.approved);
            kvU64(w, f, "expiresAt", hub.auth.challenge.expires_ms);
            w.put('}');
        }
        w.text("]}");
        (void)finishJson(res, w);
        return;
    }
    if (routeIs(method, path, "POST", "/api/auth/pairing-requests/approve") ||
        routeIs(method, path, "POST", "/api/auth/pairing-requests/dismiss")) {
        const bool approve = path == "/api/auth/pairing-requests/approve";
        haus_client_role_t role = HAUS_ROLE_MEMBER;
        if (approve && body.str("role") != nullptr) {
            role = parseExplicitRole(body.str("role"));
            if (role == HAUS_ROLE_NONE) {
                writeError(res, 400U, "invalid_role");
                return;
            }
        }
        if (!haus_auth_decide_challenge(&hub.auth, body.str("sessionId"), approve, role)) {
            writeError(res, 404U, "pairing_not_found");
            return;
        }
        w.put('{');
        bool f = true;
        kvBool(w, f, approve ? "approved" : "dismissed", true);
        if (approve) {
            kvStr(w, f, "sessionId", hub.auth.challenge.session_id);
            kvStr(w, f, "role", roleName(hub.auth.challenge.assigned_role));
            kvStr(w, f, "challengeCode", hub.auth.challenge.code);
        }
        w.put('}');
        (void)finishJson(res, w);
        return;
    }
    if (routeIs(method, path, "GET", "/api/status") || routeIs(method, path, "GET", "/api/availability")) {
        w.put('{');
        bool f = true;
        kvStr(w, f, "hubId", hub.auth.identity.hub_id);
        kvStr(w, f, "product", hub.caps.product != nullptr ? hub.caps.product : "nano");
        kvStr(w, f, "wifiState", haus_wifi_rec_state_name(hub.wifi_rec.state));
        kvU64(w, f, "bootCount", hub.boot_count);
        kvU64(w, f, "uptimeMs", now_ms >= hub.boot_mono_ms ? now_ms - hub.boot_mono_ms : 0U);
        kvU64(w, f, "devices", hub.devices.count);
        kvU64(w, f, "automations", haus_auto_active_rule_count(&hub.automations));
        kvU64(w, f, "homeRevision", hub.state.home_revision);
        kvU64(w, f, "journalHead", hub.journal.stats.head_seq);
        w.put('}');
        (void)finishJson(res, w);
        return;
    }
    if (routeIs(method, path, "GET", "/api/states")) {
        w.text("{\"homeRevision\":");
        w.decimal(hub.state.home_revision);
        w.text(",\"states\":{");
        bool first = true;
        for (const auto &s : hub.state.slots) {
            if (s.in_use == 0U) continue;
            const auto *m = haus_hub_device_meta(&hub, s.endpoint_id);
            const bool repOn = s.reported[HAUS_PROP_ON_OFF] != 0;
            const haus_local_device_t *dev = nullptr;
            for (const auto &d : hub.devices.slots)
                if (d.in_use != 0U && d.device_id == s.endpoint_id) { dev = &d; break; }
            const bool isTypedProto = dev != nullptr && (isMatterDevice(dev->proto) ||
                (dev->proto == HAUS_PROTO_HAP_IP && m != nullptr && m->hap_bindings != nullptr) ||
                (dev->proto == HAUS_PROTO_ESPHOME && m != nullptr && m->esphome_binding != nullptr) ||
                dev->proto == HAUS_PROTO_HOMEWIZARD);
            if (dev != nullptr && dev->online != 0U) haus_poll_notify_ui(&hub.sched, dev->device_id, now_ms);
            const std::uint32_t caps = dev != nullptr ? effectiveCapsFor(*dev, m) : haus::matter::kCapOnOff;
            const bool optOn = m != nullptr && (m->optimistic_mask & (1U << HAUS_PROP_ON_OFF)) != 0U;
            const bool desOn = m != nullptr && (m->desired_mask & (1U << HAUS_PROP_ON_OFF)) != 0U
                                   ? (s.desired[HAUS_PROP_ON_OFF] != 0)
                                   : repOn;
            if (!first) w.put(',');
            first = false;
            char kbuf[24];
            std::snprintf(kbuf, sizeof kbuf, "%lu", static_cast<unsigned long>(s.endpoint_id));
            json::string(w, kbuf);
            w.text(":{");
            bool f = true;
            kvU64(w, f, "endpointId", s.endpoint_id);
            kvU64(w, f, "rev", s.rev);
            kvBool(w, f, "available", s.available != 0U);
            if (!isTypedProto || (caps & (haus::matter::kCapOnOff | haus::matter::kCapLock)) != 0U) {
                kvBool(w, f, "on", repOn);
                kvBool(w, f, "reportedOn", repOn);
                kvBool(w, f, "desiredOn", desOn);
                kvBool(w, f, "optimistic", optOn);
            }
            if (!isTypedProto || (caps & haus::matter::kCapLevel) != 0U)
                kvI64(w, f, "level", s.reported[HAUS_PROP_LEVEL]);
            writeExtraEndpointState(w, f, hub, s, m);
            w.put('}');
        }
        w.text("}}");
        (void)finishJson(res, w);
        return;
    }
    if (path.size() >= 12U && std::string_view(path.data(), 12U) == "/api/actions" &&
        handleActions(hub, method, path, now_ms, res)) return;
    if (path.size() >= 12U && std::string_view(path.data(), 12U) == "/api/devices") {
        handleDevices(hub, method, path, req, body, caller, now_ms, res); return;
    }
    if (path.size() >= 9U && std::string_view(path.data(), 9U) == "/api/sync") {
        handleSyncCanonical(hub, method, path, req, body, res); return;
    }
    if (method == "POST") {
        std::uint32_t sceneId = 0U;
        if (pathPrefixId(path, "/api/scenes/", "/activate", sceneId)) {
            (void)handleSceneActivateEx(hub, sceneId, caller, now_ms,
                                        queryHasTrue(req.query, "async") || body.flag("async"), res);
            return;
        }
    }
    if (handleRoomsAndDiag(hub, method, path, body, res)) return;
    if (handleDomainCrud(hub, method, path, body, req, res)) return;
    if (handleCommissioning(hub, method, path, body, now_ms, res)) return;
    if (method == "GET" && path == "/api/preferences") {
        std::size_t len = 0U;
        if (hub.store.mounted &&
            haus_domain_get(&hub.store, HAUS_REC_PREFERENCES, "hub", reinterpret_cast<std::uint8_t *>(res.body),
                            HAUS_DOMAIN_MAX_VAL, &len, nullptr) == HAUS_STORE_OK) {
            res.body[len] = '\0';
            res.body_len = len;
        } else {
            w.text("{}");
            res.body_len = w.finish();
        }
        if (queryHasTrue(req.query, "envelope")) {
            char prefix[96];
            const auto n = std::snprintf(prefix, sizeof prefix, "{\"revision\":\"%llu\",\"value\":",
                static_cast<unsigned long long>(hub.store.next_seq ? hub.store.next_seq - 1U : 0U));
            if (n <= 0 || static_cast<std::size_t>(n) >= sizeof prefix ||
                static_cast<std::size_t>(n) + res.body_len + 2U > sizeof res.body) {
                writeError(res, 500U, "response_overflow");
                return;
            }
            const auto prefixLen = static_cast<std::size_t>(n);
            std::memmove(res.body + prefixLen, res.body, res.body_len);
            std::memcpy(res.body, prefix, prefixLen);
            res.body_len += prefixLen;
            res.body[res.body_len++] = '}';
            res.body[res.body_len] = '\0';
        }
        res.status = 200U;
        return;
    }
    if (method == "PATCH" && path == "/api/preferences" && req.body != nullptr && req.body_len > 0U &&
        req.body_len <= HAUS_DOMAIN_MAX_VAL) {
        if (!hub.store.mounted || haus_domain_put(&hub.store, HAUS_REC_PREFERENCES, "hub",
                reinterpret_cast<const std::uint8_t *>(req.body), req.body_len, false, nullptr) != HAUS_STORE_OK) {
            writeError(res, 503U, "preferences_store_failed");
            return;
        }
        std::memcpy(res.body, req.body, req.body_len);
        res.body[req.body_len] = '\0';
        res.body_len = req.body_len;
        res.status = 200U;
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
    static constexpr const char *kTypes[] = {"event", "state.delta", "device.updated", "capabilities.changed",
                                             "pairing.requested", "automation.run", "action.updated"};
    static constexpr const char *kTopics[] = {"sync", "devices", "sync", "capabilities",
                                              "pairing", "automations", "actions"};
    const std::size_t idx = kind == HAUS_LIVE_STATE_DELTA ? 1U : kind == HAUS_LIVE_DEVICE_CHANGE ? 2U
                          : kind == HAUS_LIVE_CAPS_CHANGE ? 3U : kind == HAUS_LIVE_PAIRING_REQ ? 4U
                          : kind == HAUS_LIVE_AUTOMATION_RUN ? 5U : kind == HAUS_LIVE_ACTION_UPDATE ? 6U : 0U;
    const char *type = kTypes[idx], *topic = kTopics[idx];
    w.put('{');
    bool f = true;
    kvStr(w, f, "topic", topic);
    kvBool(w, f, "registryChanged", kind == HAUS_LIVE_DEVICE_CHANGE);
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
    const std::string_view method(req->method), path(req->path);
    if (handlePqPairing(*hub, method, path, *req, now_ms, *res)) return;
    handleJsonApi(*hub, method, path, *req, *res, now_ms);
}

} // extern "C"
