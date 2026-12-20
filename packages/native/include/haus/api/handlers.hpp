/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include "haus/api/policy.hpp"
#include "haus/crypto/pairing.h"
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
        kvU64(w, f, "expiresInMs", creds.expires_ms - nowMs);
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
        kvU64(w, f, "expiresInMs", s->expires_ms - nowMs);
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
        kvStr(w, f, "role", roleName(creds.role));
        kvU64(w, f, "expiresAt", creds.expires_ms);
        kvU64(w, f, "expiresInMs", creds.expires_ms - nowMs);
        if (creds.expires_wall_s > 0U) kvU64(w, f, "expiresAtWall", creds.expires_wall_s);
        w.text("}}");
        crypto::zeroize(creds);
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    return false;
}

// A single, expiring prompt. Do not retain setup codes or put them on the live socket.
inline bool claimPairing(haus_hub_t &hub, const FlatJson &body, std::uint64_t now, haus_api_response_t &res,
                         bool supplied, const haus_net_addr_t &addr, std::int32_t category,
                         std::uint64_t node = 0, std::uint16_t discriminator = 0) {
    auto &p = hub.pairing;
    std::int64_t id = 0;
    if (p.expires <= now) p = {};
    if (body.find("requestId")) {
        if (!supplied || !body.hasInt("requestId", id) || !p.id || id != p.id || node != p.node ||
            discriminator != p.discriminator || category != p.category || addr.port != p.addr.port ||
            addr.family != p.addr.family || std::memcmp(addr.bytes, p.addr.bytes, sizeof addr.bytes)) {
            writeError(res, 409U, "pairing_request_stale");
            return false;
        }
        p = {};
    } else if (p.id) {
        writeError(res, 409U, "pairing_pending");
        return false;
    } else if (!supplied) {
        std::uint32_t nonce{};
        if (!haus_hap_random(reinterpret_cast<std::uint8_t *>(&nonce), sizeof nonce) || !nonce) {
            writeError(res, 503U, "entropy_unavailable");
            return false;
        }
        p = {now + 120000U, node, nonce, discriminator, addr, category};
        if (hub.on_live) hub.on_live(hub.live_ctx, HAUS_LIVE_PAIRING_REQ, nonce, node ? "matter" : "hap");
        res.body_len = std::snprintf(res.body, sizeof res.body,
            "{\"status\":\"code_required\",\"requestId\":%lu}", static_cast<unsigned long>(nonce));
        res.status = 202U;
        return false;
    }
    return true;
}

struct CommissionLease {
    haus_hub_t &hub;
    explicit CommissionLease(haus_hub_t &h) : hub(h) { hub.commissioning_busy = true; }
    ~CommissionLease() { hub.commissioning_busy = false; }
};

inline bool handleCommissioning(haus_hub_t &hub, std::string_view method, std::string_view path, const FlatJson &body,
                                std::uint64_t nowMs, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (method == "GET" && path == "/api/commissioning/requests") {
        const auto &p = hub.pairing;
        w.text("{\"requests\":[");
        if (p.id && p.expires > nowMs) {
            w.put('{');
            bool first = true;
            kvU64(w, first, "requestId", p.id);
            kvStr(w, first, "protocol", p.node ? "matter" : "hap");
            if (p.node) {
                kvU64(w, first, "nodeId", p.node);
                kvU64(w, first, "discriminator", p.discriminator);
            } else {
                char ip[48]{};
                (void)haus_net_addr_format(&p.addr, ip, sizeof ip);
                kvStr(w, first, "host", ip);
                kvU64(w, first, "port", p.addr.port);
                kvI64(w, first, "homekitCategory", p.category);
            }
            w.put('}');
        }
        w.text("]}");
        res.body_len = w.finish();
        res.status = 200U;
        return true;
    }
    if (method == "POST" && (path == "/api/commissioning/hap" || path == "/api/commissioning/matter") &&
        hub.commissioning_busy) {
        writeError(res, 409U, "commissioning_busy");
        return true;
    }
    if (method == "POST" && path == "/api/commissioning/matter") {
        if (hub.matter.commission_on_network == nullptr || hub.matter.is_ready == nullptr ||
            !hub.matter.is_ready(hub.matter.ctx)) {
            writeError(res, 503U, "matter_controller_unavailable");
            return true;
        }
        std::int64_t nodeId = 0, pin = 0, disc = 0;
        if (!body.hasInt("nodeId", nodeId) || !body.hasInt("discriminator", disc) ||
            (body.find("setupPin") && (!body.hasInt("setupPin", pin) || pin <= 0 || pin > 99999998)) ||
            nodeId <= 0 || nodeId > 9007199254740991LL || disc < 0 || disc > 4095) {
            writeError(res, 400U, "invalid_matter_commissioning");
            return true;
        }
        haus_camera_evidence_t ev{};
        ev.homekit_category = -1;
        haus_net_addr_t peerAddr{};
        for (const auto *meta : hub.device_meta)
            if (meta && meta->matter_node_id == static_cast<std::uint64_t>(nodeId)) {
                writeError(res, 409U, "already_commissioned");
                return true;
            }
        if (!claimPairing(hub, body, nowMs, res, pin != 0, peerAddr, -1, nodeId, disc)) return true;
        CommissionLease lease(hub);
        // Release hub lock across potentially 30-73s Matter PASE/CASE commissioning (§16).
        const haus_matter_port_t mport = hub.matter;
        void (*const unlockFn)(void *) = hub.io_unlock_fn;
        void (*const lockFn)(void *) = hub.io_lock_fn;
        void *const lockCtx = hub.io_lock_ctx;
        if (unlockFn != nullptr) unlockFn(lockCtx);
        const bool commOk = mport.commission_on_network(mport.ctx, static_cast<std::uint64_t>(nodeId),
                                                        static_cast<std::uint32_t>(pin),
                                                        static_cast<std::uint16_t>(disc), &ev, &peerAddr);
        if (lockFn != nullptr) lockFn(lockCtx);
        if (!hub.booted || !commOk) {
            writeError(res, 502U, "matter_commissioning_failed");
            return true;
        }
        const auto rollback = [&]() {
            if (!mport.remove_node) return;
            if (unlockFn) unlockFn(lockCtx);
            (void)mport.remove_node(mport.ctx, static_cast<std::uint64_t>(nodeId));
            if (lockFn) lockFn(lockCtx);
        };
        if (peerAddr.family == HAUS_ADDR_NONE) {
            const char *host = body.str("host");
            std::int64_t mport = 5540;
            (void)body.hasInt("port", mport);
            if (host == nullptr || mport <= 0 || mport > 65535 ||
                !parseIpv4(host, static_cast<std::uint16_t>(mport), peerAddr)) {
                rollback();
                writeError(res, 502U, "matter_peer_address_unresolved");
                return true;
            }
        }
        if (!ev.matter_device_types || !ev.matter_device_type_count) {
            rollback();
            writeError(res, 502U, "matter_descriptor_unavailable");
            return true;
        }
        std::int64_t matterEp = 1;
        (void)body.hasInt("endpoint", matterEp);
        haus_hub_device_spec_t spec{};
        spec.proto = HAUS_PROTO_MATTER_WIFI;
        spec.addr = peerAddr;
        spec.channel = static_cast<std::uint8_t>(matterEp > 0 && matterEp <= 255 ? matterEp : 1);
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
            rollback();
            writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
            return true;
        }
        if (adm != HAUS_ADMIT_OK) {
            rollback();
            writeError(res, 400U, "matter_admission_failed");
            return true;
        }
        if (mport.subscribe_on_off != nullptr) {
            if (unlockFn != nullptr) unlockFn(lockCtx);
            (void)mport.subscribe_on_off(mport.ctx, static_cast<std::uint64_t>(nodeId), spec.channel);
            if (lockFn != nullptr) lockFn(lockCtx);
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
        if (aid <= 0 || iid <= 0 || hkCat <= 0 || hkCat > UINT16_MAX ||
            !hub.hap_id_ready || host == nullptr || (body.find("setupCode") && !code) || port <= 0 || port > 65535 ||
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
        for (const auto &d : hub.devices.slots)
            if (d.in_use && d.proto == HAUS_PROTO_HAP_IP && d.addr.port == addr.port &&
                d.addr.family == addr.family && !std::memcmp(d.addr.bytes, addr.bytes, sizeof addr.bytes)) {
                writeError(res, 409U, "already_commissioned");
                return true;
            }
        if (!claimPairing(hub, body, nowMs, res, code != nullptr, addr, ev.homekit_category)) return true;
        CommissionLease lease(hub);
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        haus_hap_peer_t peer{};
        haus_hap_error_t err{};
        // Snapshot policy & controller identity so multi-round SRP-6a HAP pairing runs unlocked.
        const haus_net_policy_t polSnap = hub.policy;
        haus_hap_identity_t idSnap = hub.hap_id;
        void (*const unlockFn)(void *) = hub.io_unlock_fn;
        void (*const lockFn)(void *) = hub.io_lock_fn;
        void *const lockCtx = hub.io_lock_ctx;
        if (unlockFn != nullptr) unlockFn(lockCtx);
        const bool ok = work != nullptr && haus_hap_pair_setup(&polSnap, &addr, &idSnap, code, nullptr, work,
                                                               HAUS_HAP_WORK_BYTES, &peer, &err);
        if (lockFn != nullptr) lockFn(lockCtx);
        crypto::zeroize(std::span<std::uint8_t>(idSnap.seed, sizeof idSnap.seed));
        if (work != nullptr) {
            crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
            std::free(work);
        }
        if (!hub.booted || !ok) {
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
            if (assigned) (void)haus_hub_device_remove(&hub, assigned);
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
        haus_net_addr_t broker{};
        if ((body.find("port") && !body.hasInt("port", port)) || !host || port <= 0 || port > 65535 ||
            (body.find("username") && !body.str("username")) || (body.find("password") && !body.str("password")) ||
            (body.find("prefix") && !body.str("prefix")) || !parseIpv4(host, static_cast<std::uint16_t>(port), broker) ||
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
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    return false;
}

} // namespace haus::api_detail
