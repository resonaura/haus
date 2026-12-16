/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal auth, capability, and sync route handlers for haus_api_handle.
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/crypto/secure.hpp"

#include <cstdio>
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

inline haus_client_role_t parseRole(const char *s) {
    if (s == nullptr) return HAUS_ROLE_ADMIN;
    if (std::strcmp(s, "member") == 0) return HAUS_ROLE_MEMBER;
    if (std::strcmp(s, "guest") == 0) return HAUS_ROLE_GUEST;
    if (std::strcmp(s, "node") == 0) return HAUS_ROLE_NODE;
    return HAUS_ROLE_ADMIN;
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
        kvStr(w, f, "product", hub.caps.product != nullptr ? hub.caps.product : "nano");
        kvStr(w, f, "chip", hub.caps.chip != nullptr ? hub.caps.chip : "esp32");
        kvBool(w, f, "provisioned", hub.auth.wifi.configured);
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
        if (!admin && !req.from_softap && hub.auth.wifi.configured) {
            writeError(res, 403U, "already_provisioned");
            return true;
        }
        if (!haus_auth_provision_wifi(&hub.auth, ssid, pass, pop, admin, nowMs)) {
            writeError(res, 403U, "provisioning_denied");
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
        char sid[HAUS_AUTH_ID_MAX]{}, code[HAUS_AUTH_CODE_LEN + 1U]{};
        const bool admin = caller != nullptr && caller->role == HAUS_ROLE_ADMIN;
        if (!haus_auth_open_challenge(&hub.auth, nowMs, body.str("clientName"), admin, sid, code)) {
            writeError(res, 429U, "challenge_unavailable");
            return true;
        }
        w.put('{');
        bool f = true;
        kvStr(w, f, "sessionId", sid);
        if (code[0] != '\0') kvStr(w, f, "challengeCode", code);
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
        if (!haus_auth_confirm_challenge(&hub.auth, nowMs, body.str("sessionId"), body.str("challengeCode"),
                                         body.str("clientId"), body.str("clientName"), parseRole(body.str("role")),
                                         body.str("expectedHomeId"), body.str("expectedHubId"), grantId, &err)) {
            const std::uint16_t st = (err != nullptr && (std::strcmp(err, "wrong_home") == 0 ||
                                                         std::strcmp(err, "spoofed_hub") == 0))
                                         ? 403U
                                         : (err != nullptr && std::strcmp(err, "rate_limited") == 0 ? 429U : 401U);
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
            writeError(res, 401U, err != nullptr ? err : "invalid_grant");
            return true;
        }
        w.text("{\"credentials\":{");
        bool f = true;
        kvStr(w, f, "sessionId", creds.session_id);
        kvStr(w, f, "sessionToken", creds.session_token);
        kvStr(w, f, "refreshToken", creds.refresh_token);
        kvStr(w, f, "role", roleName(creds.role));
        kvU64(w, f, "expiresAt", creds.expires_ms);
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
        w.text("}}");
        crypto::zeroize(creds);
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/auth/logout") {
        const char *sid = body.str("sessionId");
        if (sid == nullptr && caller != nullptr) sid = caller->session_id;
        if (sid != nullptr) (void)haus_auth_logout(&hub.auth, sid);
        w.text("{\"status\":\"logged_out\"}");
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
        if (!body.hasInt("ackedSeq", ackSeq) || ackSeq < 0) {
            writeError(res, 400U, "invalid_request_payload");
            return;
        }
        if (haus_journal_ack(&hub.journal, static_cast<std::uint64_t>(ackSeq)) != HAUS_STORE_OK) {
            writeError(res, 409U, "ack_rejected");
            return;
        }
        w.text("{\"ackedSeq\":");
        w.decimal(hub.journal.stats.acked_seq);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }
    writeError(res, 404U, "not_found");
}

} // namespace haus::api_detail
