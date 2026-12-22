/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include "haus/api/policy.hpp"
#include "haus/api/commission.hpp"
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

HAUS_API_NOINLINE inline bool writeSessionCreds(wire::Text &w, const char *prefix, const haus_session_creds_t &creds,
                                                std::uint64_t nowMs, haus_api_response_t &res) {
    w.text(prefix);
    bool f = true;
    kvStr(w, f, "sessionId", creds.session_id);
    kvStr(w, f, "sessionToken", creds.session_token);
    kvStr(w, f, "refreshToken", creds.refresh_token);
    kvStr(w, f, "role", roleName(creds.role));
    kvU64(w, f, "expiresAt", creds.expires_ms);
    kvU64(w, f, "expiresInMs", creds.expires_ms - nowMs);
    if (creds.expires_wall_s > 0U) kvU64(w, f, "expiresAtWall", creds.expires_wall_s);
    w.text("}}");
    return finishJson(res, w);
}

HAUS_API_NOINLINE inline bool handlePublicAuth(haus_hub_t &hub, std::string_view method, std::string_view path,
                                               const haus_api_request_t &req, const FlatJson &body,
                                               const haus_client_session_t *caller, std::uint64_t nowMs,
                                               haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (routeIs(method, path, "GET", "/api/auth/identity")) {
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
        return finishJson(res, w);
    }
    if (routeIs(method, path, "POST", "/api/provisioning/wifi")) {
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
        return finishJson(res, w);
    }
    if (routeIs(method, path, "POST", "/api/auth/challenge")) {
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
        return finishJson(res, w, 201U);
    }
    if (routeIs(method, path, "POST", "/api/auth/confirm")) {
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
        return finishJson(res, w, 201U);
    }
    if (routeIs(method, path, "POST", "/api/auth/pair")) {
        haus_session_creds_t creds{};
        const char *err = nullptr;
        if (!haus_auth_pair(&hub.auth, nowMs, body.str("grantId"), &creds, &err)) {
            const std::uint16_t st = (err != nullptr && std::strcmp(err, "replay_detected") == 0) ? 409U : 401U;
            writeError(res, st, err != nullptr ? err : "invalid_grant");
            return true;
        }
        const bool ok = writeSessionCreds(w, "{\"credentials\":{", creds, nowMs, res);
        crypto::zeroize(creds);
        return ok;
    }
    if (routeIs(method, path, "POST", "/api/auth/resume")) {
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
        kvU64(w, f, "expiresInMs", s->expires_ms - nowMs);
        w.text("}}");
        return finishJson(res, w);
    }
    if (routeIs(method, path, "POST", "/api/auth/refresh")) {
        haus_session_creds_t creds{};
        if (!haus_auth_refresh(&hub.auth, nowMs, body.str("sessionId"), body.str("refreshToken"), &creds)) {
            writeError(res, 401U, "reauth_required");
            return true;
        }
        const bool ok = writeSessionCreds(w, "{\"status\":\"renewed\",\"credentials\":{", creds, nowMs, res);
        crypto::zeroize(creds);
        return ok;
    }
    return false;
}

HAUS_API_NOINLINE inline bool handleCommissioning(haus_hub_t &hub, std::string_view method, std::string_view path,
                                                  const FlatJson &body, std::uint64_t nowMs, haus_api_response_t &res) {
    if (commissionPeer(hub, method, path, body, nowMs, res)) return true;
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (routeIs(method, path, "GET", "/api/integrations/mqtt")) {
        const auto &c = hub.mqtt_cfg;
        w.put('{');
        bool f = true;
        kvBool(w, f, "configured", c.configured);
        kvBool(w, f, "connected", c.connected);
        char ipBuf[48]{};
        if (c.configured) (void)haus_net_addr_format(&c.broker, ipBuf, sizeof ipBuf);
        kvStr(w, f, "host", ipBuf);
        kvU64(w, f, "port", c.broker.port);
        kvStr(w, f, "username", c.username);
        kvStr(w, f, "prefix", c.topic_prefix);
        kvBool(w, f, "tls", c.use_tls);
        kvStr(w, f, "tlsHostname", c.tls_hostname);
        kvBool(w, f, "hasTlsPin", c.has_tls_pin);
        kvBool(w, f, "hasTlsCa", c.has_ca_pem);
        kvBool(w, f, "discovery", c.discovery_enabled);
        kvStr(w, f, "discoveryPrefix", c.discovery_prefix);
        kvU64(w, f, "keepaliveSec", c.keepalive_s);
        w.put('}');
        return finishJson(res, w);
    }
    if (routeIs(method, path, "DELETE", "/api/integrations/mqtt")) {
        if (!haus_hub_mqtt_clear(&hub)) { writeError(res, 409U, "mqtt_busy"); return true; }
        w.text("{\"deleted\":true");
        finishRegistryMutation(w, hub);
        return finishJson(res, w);
    }
    if (routeIs(method, path, "POST", "/api/integrations/mqtt")) {
        const char *host = body.str("host");
        const bool useTls = body.flag("tls", false);
        std::int64_t port = useTls ? 8883 : 1883, ka = 30;
        haus_net_addr_t broker{};
        if ((body.find("port") && !body.hasInt("port", port)) || !host || port <= 0 || port > 65535 ||
            (body.find("keepaliveSec") && (!body.hasInt("keepaliveSec", ka) || ka < 5 || ka > 3600)) ||
            (body.find("username") && !body.str("username")) || (body.find("password") && !body.str("password")) ||
            (body.find("prefix") && !body.str("prefix")) || (body.find("tlsHostname") && !body.str("tlsHostname")) ||
            (body.find("tlsPinSha256") && !body.str("tlsPinSha256")) ||
            (body.find("discoveryPrefix") && !body.str("discoveryPrefix")) ||
            !parseIpv4(host, static_cast<std::uint16_t>(port), broker)) {
            writeError(res, 400U, "invalid_mqtt_config");
            return true;
        }
        const bool ext = useTls || body.find("discovery") || body.find("keepaliveSec") || body.find("tlsPinSha256") ||
                         body.find("tlsHostname") || body.find("discoveryPrefix");
        bool ok = false;
        if (!ext) {
            ok = haus_hub_mqtt_configure(&hub, &broker, body.str("username"), body.str("password"), body.str("prefix"));
        } else {
            haus_hub_mqtt_ext_t cfg{};
            cfg.broker = broker;
            cfg.username = body.str("username");
            cfg.password = body.str("password");
            cfg.topic_prefix = body.str("prefix");
            cfg.use_tls = useTls;
            cfg.tls_hostname = body.str("tlsHostname");
            cfg.discovery_enabled = body.flag("discovery", false);
            cfg.discovery_prefix = body.str("discoveryPrefix");
            cfg.keepalive_s = static_cast<std::uint16_t>(ka);
            if (const char *pinHex = body.str("tlsPinSha256")) {
                std::size_t plen = 0U;
                if (!parseHexBytes(pinHex, cfg.tls_pin, sizeof cfg.tls_pin, plen) || plen != 32U) {
                    writeError(res, 400U, "invalid_mqtt_config");
                    return true;
                }
                cfg.has_tls_pin = true;
            }
            ok = haus_hub_mqtt_configure_ex(&hub, &cfg);
        }
        if (!ok) { writeError(res, 400U, "invalid_mqtt_config"); return true; }
        w.text("{\"configured\":true}");
        return finishJson(res, w);
    }
    if (routeIs(method, path, "GET", "/api/cluster/nodes")) {
        const haus_cluster_t *cl = hub.cluster;
        w.text("{\"selfId\":");
        json::string(w, cl != nullptr ? cl->self_id : hub.auth.identity.hub_id);
        w.text(",\"epoch\":");
        w.decimal(cl != nullptr ? cl->epoch : 1U);
        w.text(",\"quorum\":");
        w.text((cl == nullptr || haus_cluster_has_quorum(cl)) ? "true" : "false");
        w.text(",\"storageProvider\":");
        json::string(w, cl != nullptr ? cl->storage_provider_id : "");
        w.text(",\"peers\":[");
        bool first = true;
        if (cl != nullptr) {
            for (const auto &p : cl->peers) {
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
        }
        w.text("]}");
        return finishJson(res, w);
    }
    return false;
}

} // namespace haus::api_detail
