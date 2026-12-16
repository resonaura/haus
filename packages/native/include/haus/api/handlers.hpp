/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal auth, capability, and sync route handlers for haus_api_handle.
 */

#pragma once

#include "haus/api/policy.hpp"
#include "haus/api/router.hpp"
#include "haus/crypto/secure.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline const char *roleName(haus_client_role_t r) {
    switch (r) {
    case HAUS_ROLE_ADMIN: return "admin";
    case HAUS_ROLE_MEMBER: return "member";
    case HAUS_ROLE_GUEST: return "guest";
    case HAUS_ROLE_NODE: return "node";
    default: return "none";
    }
}

inline bool handlePublicAuth(haus_hub_t &hub, std::string_view method, std::string_view path,
                             const haus_api_request_t &req, const FlatJson &body, const haus_client_session_t *caller,
                             std::uint64_t nowMs, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (method == "GET" && path == "/api/auth/identity") {
        w.text("{\"hub\":{");
        bool f = true;
        kvStr(w, f, "hubId", hub.auth.identity.hub_id);
        kvStr(w, f, "homeId", hub.auth.identity.home_id);
        kvStr(w, f, "fingerprint", hub.auth.identity.fingerprint);
        if (hub.auth.identity.tls_fingerprint[0] != '\0')
            kvStr(w, f, "tlsFingerprint", hub.auth.identity.tls_fingerprint);
        kvStr(w, f, "product", hub.caps.product != nullptr ? hub.caps.product : "nano");
        kvStr(w, f, "chip", hub.caps.chip != nullptr ? hub.caps.chip : "esp32");
        kvBool(w, f, "provisioned", hub.auth.wifi.configured);
        kvBool(w, f, "claimed", haus_auth_active_sessions(&hub.auth, nowMs) > 0U);
        kvBool(w, f, "softapActive", hub.auth.prov_state == HAUS_PROV_SOFTAP_ACTIVE ||
                                         hub.auth.prov_state == HAUS_PROV_RECOVERY_SOFTAP);
        w.text("},\"capabilities\":{\"schema\":\"haus.capabilities.v1\",\"schemaVersion\":1,\"revision\":");
        w.decimal(hub.caps_rev);
        w.text("}}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/provisioning/wifi") {
        const char *ssid = body.str("ssid"), *pass = body.str("password"), *pop = body.str("pop");
        const bool admin = caller != nullptr && caller->role == HAUS_ROLE_ADMIN;
        if (ssid == nullptr || pass == nullptr) {
            writeError(res, 400U, "invalid_request_payload");
            return true;
        }
        if (!admin && !req.from_softap) {
            writeError(res, 403U, hub.auth.wifi.configured ? "already_provisioned" : "softap_required");
            return true;
        }
        const char *err = nullptr;
        if (!haus_auth_provision_wifi(&hub.auth, ssid, pass, pop, admin, nowMs, &err)) {
            const bool limited =
                err != nullptr && (std::strcmp(err, "rate_limited") == 0 || std::strcmp(err, "provisioning_locked") == 0);
            writeError(res, limited ? 429U : 403U, err != nullptr ? err : "provisioning_denied");
            return true;
        }
        haus_wifi_rec_set_provisioned(&hub.wifi_rec, true);
        w.text("{\"provisioned\":true,\"ssid\":");
        json::string(w, hub.auth.wifi.ssid);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/auth/challenge") {
        char sid[HAUS_AUTH_ID_MAX]{}, code[HAUS_AUTH_CODE_LEN + 1U]{}, nonce[HAUS_AUTH_NONCE_HEX + 1U]{};
        const bool admin = caller != nullptr && caller->role == HAUS_ROLE_ADMIN;
        haus_client_role_t adminRole = HAUS_ROLE_MEMBER;
        if (admin && body.str("role") != nullptr) {
            adminRole = parseExplicitRole(body.str("role"));
            if (adminRole == HAUS_ROLE_NONE) {
                writeError(res, 400U, "invalid_role");
                return true;
            }
        }
        if (!haus_auth_open_challenge(&hub.auth, nowMs, body.str("clientName"), admin, adminRole, sid, code, nonce)) {
            writeError(res, 429U, "challenge_unavailable");
            return true;
        }
        w.put('{');
        bool f = true;
        kvStr(w, f, "sessionId", sid);
        kvStr(w, f, "nonce", nonce);
        // Never expose challengeCode to an unauthenticated requester (Wave 1 §7.2).
        if (admin && code[0] != '\0') kvStr(w, f, "challengeCode", code);
        kvBool(w, f, "requiresPop", hub.auth.challenge.unclaimed_claim);
        kvBool(w, f, "requiresApproval", hub.auth.challenge.requires_approval);
        kvU64(w, f, "expiresAt", hub.auth.challenge.expires_ms);
        w.put('}');
        res.status = 201U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/auth/confirm") {
        char grantId[HAUS_AUTH_ID_MAX]{};
        const char *err = nullptr;
        const char *pop = body.str("setupPop") != nullptr ? body.str("setupPop") : body.str("pop");
        if (!haus_auth_confirm_challenge(&hub.auth, nowMs, body.str("sessionId"), body.str("challengeCode"), pop,
                                         body.str("nonce"), body.str("clientId"), body.str("clientName"),
                                         body.str("expectedHomeId"), body.str("expectedHubId"), grantId, &err)) {
            std::uint16_t st = 401U;
            if (err != nullptr) {
                if (std::strcmp(err, "wrong_home") == 0 || std::strcmp(err, "spoofed_hub") == 0 ||
                    std::strcmp(err, "approval_required") == 0)
                    st = 403U;
                else if (std::strcmp(err, "rate_limited") == 0) st = 429U;
                else if (std::strcmp(err, "replay_detected") == 0) st = 409U;
            }
            writeError(res, st, err != nullptr ? err : "pairing_rejected");
            return true;
        }
        w.text("{\"grant\":{\"grantId\":");
        json::string(w, grantId);
        w.text("}}");
        res.status = 201U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/auth/pair") {
        haus_session_creds_t creds{};
        const char *err = nullptr;
        if (!haus_auth_pair(&hub.auth, nowMs, body.str("grantId"), &creds, &err)) {
            const std::uint16_t st = (err != nullptr && std::strcmp(err, "replay_detected") == 0) ? 409U : 401U;
            writeError(res, st, err != nullptr ? err : "invalid_grant");
            return true;
        }
        w.text("{\"credentials\":{");
        bool f = true;
        kvStr(w, f, "sessionId", creds.session_id);
        kvStr(w, f, "sessionToken", creds.session_token);
        kvStr(w, f, "refreshToken", creds.refresh_token);
        kvStr(w, f, "role", roleName(creds.role));
        kvU64(w, f, "expiresAt", creds.expires_ms);
        if (creds.expires_wall_s > 0U) kvU64(w, f, "expiresAtWall", creds.expires_wall_s);
        w.text("}}");
        crypto::zeroize(creds);
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/auth/resume") {
        const auto *s = haus_auth_resume(&hub.auth, nowMs, body.str("sessionId"), req.bearer_token);
        if (s == nullptr) {
            writeError(res, 401U, "invalid_credentials");
            return true;
        }
        w.text("{\"status\":\"active\",\"session\":{");
        bool f = true;
        kvStr(w, f, "sessionId", s->session_id);
        kvStr(w, f, "clientId", s->client_id);
        kvStr(w, f, "role", roleName(s->role));
        w.text("}}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/auth/refresh") {
        haus_session_creds_t creds{};
        if (!haus_auth_refresh(&hub.auth, nowMs, body.str("sessionId"), body.str("refreshToken"), &creds)) {
            writeError(res, 401U, "reauth_required");
            return true;
        }
        w.text("{\"status\":\"renewed\",\"credentials\":{");
        bool f = true;
        kvStr(w, f, "sessionId", creds.session_id);
        kvStr(w, f, "sessionToken", creds.session_token);
        kvStr(w, f, "refreshToken", creds.refresh_token);
        kvU64(w, f, "expiresAt", creds.expires_ms);
        if (creds.expires_wall_s > 0U) kvU64(w, f, "expiresAtWall", creds.expires_wall_s);
        w.text("}}");
        crypto::zeroize(creds);
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    return false;
}

inline void handleSync(haus_hub_t &hub, std::string_view method, std::string_view path, const haus_api_request_t &req,
                       const FlatJson &body, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (method == "GET" && path == "/api/sync/heads") {
        w.put('{');
        bool f = true;
        kvStr(w, f, "hubId", hub.auth.identity.hub_id);
        kvU64(w, f, "configSeq", hub.store.next_seq > 0U ? hub.store.next_seq - 1U : 0U);
        kvU64(w, f, "stateRev", hub.state.home_revision);
        kvU64(w, f, "historyHeadSeq", hub.journal.stats.head_seq);
        kvU64(w, f, "historyOldestSeq", hub.journal.stats.oldest_seq);
        kvU64(w, f, "historyAckedSeq", hub.journal.stats.acked_seq);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }
    if (method == "GET" && path == "/api/sync/changes") {
        std::string_view stream = "history", sinceStr, limStr;
        const std::string_view q = req.query != nullptr ? std::string_view(req.query) : std::string_view{};
        (void)queryParam(q, "stream", stream);
        std::uint64_t since = 0U;
        std::uint32_t limit = 32U;
        if (queryParam(q, "since", sinceStr)) {
            if (const auto v = wire::integer(sinceStr); v.has_value() && *v >= 0) since = static_cast<std::uint64_t>(*v);
        }
        if (queryParam(q, "limit", limStr)) {
            if (const auto v = wire::integer(limStr); v.has_value() && *v > 0 && *v <= 64)
                limit = static_cast<std::uint32_t>(*v);
        }
        if (stream == "history") {
            struct Ctx {
                wire::Text *w;
                bool first;
            } ctx{&w, true};
            w.text("{\"stream\":\"history\",\"events\":[");
            bool gap = false;
            std::uint64_t nextSeq = since;
            (void)haus_journal_read_since(
                &hub.journal, since, limit,
                [](void *c, const haus_journal_event_t *ev) -> bool {
                    auto &x = *static_cast<Ctx *>(c);
                    if (!x.first) x.w->put(',');
                    x.first = false;
                    x.w->put('{');
                    bool f = true;
                    kvU64(*x.w, f, "seq", ev->seq);
                    kvU64(*x.w, f, "monoMs", ev->mono_ms);
                    kvU64(*x.w, f, "endpointId", ev->endpoint_id);
                    kvU64(*x.w, f, "propId", ev->prop_id);
                    kvU64(*x.w, f, "originKind", ev->origin_kind);
                    kvI64(*x.w, f, "value", ev->value);
                    x.w->put('}');
                    return x.w->size + 128U < x.w->out.size();
                },
                &ctx, &gap, &nextSeq);
            w.text("],\"gap\":");
            w.text(gap ? "true" : "false");
            w.text(",\"nextSeq\":");
            w.decimal(nextSeq);
            w.put('}');
            res.status = 200U;
            res.body_len = w.finish();
            return;
        }
        writeError(res, 400U, "unsupported_stream");
        return;
    }
    if (method == "POST" && path == "/api/sync/ack") {
        std::int64_t ackSeq = 0;
        std::int64_t gen = hub.history_ack_gen > 0U ? static_cast<std::int64_t>(hub.history_ack_gen) : 1;
        if (!body.hasInt("ackedSeq", ackSeq) || ackSeq < 0) {
            writeError(res, 400U, "invalid_request_payload");
            return;
        }
        (void)body.hasInt("generation", gen);
        if (gen <= 0) {
            writeError(res, 400U, "invalid_generation");
            return;
        }
        const char *prov = body.str("providerId");
        if (prov == nullptr || prov[0] == '\0') prov = "cluster";
        if (!haus_hub_journal_ack(&hub, static_cast<std::uint64_t>(ackSeq), prov,
                                  static_cast<std::uint32_t>(gen))) {
            writeError(res, 409U, "ack_rejected");
            return;
        }
        w.text("{\"ackedSeq\":");
        w.decimal(hub.journal.stats.acked_seq);
        w.text(",\"generation\":");
        w.decimal(hub.history_ack_gen);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }
    writeError(res, 404U, "not_found");
}

inline bool handleCommissioning(haus_hub_t &hub, std::string_view method, std::string_view path, const FlatJson &body,
                                std::uint64_t nowMs, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (method == "POST" && path == "/api/commissioning/matter") {
        if (hub.matter.commission_on_network == nullptr || hub.matter.is_ready == nullptr ||
            !hub.matter.is_ready(hub.matter.ctx)) {
            writeError(res, 503U, "matter_controller_unavailable");
            return true;
        }
        std::int64_t nodeId = 0, pin = 0, disc = 0;
        if (!body.hasInt("nodeId", nodeId) || !body.hasInt("setupPin", pin) || !body.hasInt("discriminator", disc) ||
            nodeId <= 0 || pin <= 0 || disc < 0 || disc > 4095) {
            writeError(res, 400U, "invalid_matter_commissioning");
            return true;
        }
        haus_camera_evidence_t ev{};
        ev.homekit_category = -1;
        if (!hub.matter.commission_on_network(hub.matter.ctx, static_cast<std::uint64_t>(nodeId),
                                              static_cast<std::uint32_t>(pin), static_cast<std::uint16_t>(disc), &ev)) {
            writeError(res, 502U, "matter_commissioning_failed");
            return true;
        }
        haus_hub_device_spec_t spec{};
        spec.proto = HAUS_PROTO_MATTER_WIFI;
        spec.addr = haus_addr_ipv4(127, 0, 0, 1, 5540U);
        spec.name = body.str("name") != nullptr ? body.str("name") : "Matter Device";
        char sid[32] = "matter-";
        {
            char tmp[24];
            std::size_t n = 0U;
            std::uint64_t v = static_cast<std::uint64_t>(nodeId);
            do {
                tmp[n++] = static_cast<char>('0' + (v % 10U));
                v /= 10U;
            } while (v > 0U && n < sizeof tmp);
            for (std::size_t i = 0U; i < n; ++i) sid[7U + i] = tmp[n - 1U - i];
            sid[7U + n] = '\0';
        }
        spec.stable_id = sid;
        spec.matter_node_id = static_cast<std::uint64_t>(nodeId);
        spec.camera_evidence = &ev;
        std::uint32_t assigned = 0U, signals = 0U;
        const haus_admit_result_t adm = haus_hub_device_add(&hub, &spec, nowMs, &assigned, &signals);
        if (adm == HAUS_ADMIT_CAMERA_REFUSED) {
            if (hub.matter.remove_node != nullptr)
                (void)hub.matter.remove_node(hub.matter.ctx, static_cast<std::uint64_t>(nodeId));
            writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
            return true;
        }
        if (adm != HAUS_ADMIT_OK) {
            writeError(res, 400U, "matter_admission_failed");
            return true;
        }
        w.text("{\"id\":");
        w.decimal(assigned);
        w.text(",\"commissioned\":true}");
        res.status = 201U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/commissioning/hap") {
        const char *host = body.str("host"), *code = body.str("setupCode");
        std::int64_t port = 0, aid = 1, iid = 10, hkCat = -1;
        (void)body.hasInt("port", port);
        (void)body.hasInt("hapAid", aid);
        (void)body.hasInt("hapIid", iid);
        (void)body.hasInt("homekitCategory", hkCat);
        haus_net_addr_t addr{};
        if (!hub.hap_id_ready || host == nullptr || code == nullptr || port <= 0 || port > 65535 ||
            !parseIpv4(host, static_cast<std::uint16_t>(port), addr)) {
            writeError(res, 400U, "invalid_hap_commissioning");
            return true;
        }
        haus_camera_evidence_t ev{};
        ev.homekit_category = static_cast<std::int32_t>(hkCat);
        if (haus_camera_refusal(hub.caps.design_mask, &ev) != 0U) {
            writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
            return true;
        }
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        haus_hap_peer_t peer{};
        haus_hap_error_t err{};
        const bool ok = work != nullptr && haus_hap_pair_setup(&hub.policy, &addr, &hub.hap_id, code, nullptr, work,
                                                               HAUS_HAP_WORK_BYTES, &peer, &err);
        if (work != nullptr) {
            crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
            std::free(work);
        }
        if (!ok) {
            writeError(res, 502U, "hap_pair_setup_failed");
            return true;
        }
        haus_hub_device_spec_t spec{};
        spec.proto = HAUS_PROTO_HAP_IP;
        spec.addr = addr;
        spec.name = body.str("name") != nullptr ? body.str("name") : "HomeKit Accessory";
        spec.stable_id = peer.id;
        spec.hap_aid = static_cast<std::uint64_t>(aid);
        spec.hap_iid = static_cast<std::uint64_t>(iid);
        std::uint32_t assigned = 0U;
        if (haus_hub_device_add(&hub, &spec, nowMs, &assigned, nullptr) != HAUS_ADMIT_OK ||
            !haus_hub_hap_store_peer(&hub, assigned, &peer)) {
            writeError(res, 500U, "hap_store_failed");
            return true;
        }
        w.text("{\"id\":");
        w.decimal(assigned);
        w.text(",\"paired\":true,\"accessoryId\":");
        json::string(w, peer.id);
        w.put('}');
        res.status = 201U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/integrations/mqtt") {
        const char *host = body.str("host");
        std::int64_t port = 1883;
        (void)body.hasInt("port", port);
        haus_net_addr_t broker{};
        if (host == nullptr || port <= 0 || port > 65535 || !parseIpv4(host, static_cast<std::uint16_t>(port), broker) ||
            !haus_hub_mqtt_configure(&hub, &broker, body.str("username"), body.str("password"), body.str("prefix"))) {
            writeError(res, 400U, "invalid_mqtt_config");
            return true;
        }
        w.text("{\"configured\":true}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "GET" && path == "/api/cluster/nodes") {
        w.text("{\"selfId\":");
        json::string(w, hub.cluster.self_id);
        w.text(",\"epoch\":");
        w.decimal(hub.cluster.epoch);
        w.text(",\"quorum\":");
        w.text(haus_cluster_has_quorum(&hub.cluster) ? "true" : "false");
        w.text(",\"storageProvider\":");
        json::string(w, hub.cluster.storage_provider_id);
        w.text(",\"peers\":[");
        bool first = true;
        for (const auto &p : hub.cluster.peers) {
            if (!p.in_use) continue;
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvStr(w, f, "nodeId", p.node_id);
            kvStr(w, f, "product", p.product);
            kvBool(w, f, "healthy", p.healthy);
            kvU64(w, f, "storageFreeMib", p.storage_free_mib);
            w.put('}');
        }
        w.text("]}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    return false;
}

} // namespace haus::api_detail
