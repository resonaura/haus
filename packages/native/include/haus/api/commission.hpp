/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include "haus/api/commission_matter.hpp"
#include "haus/crypto/pairing.h"
#include "haus/api/router.hpp"
#include "haus/crypto/secure.hpp"

#include <new>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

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

HAUS_API_NOINLINE inline bool commissionPeer(haus_hub_t &hub, std::string_view method, std::string_view path,
                                             const FlatJson &body, std::uint64_t nowMs, haus_api_response_t &res) {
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
    if (method == "DELETE" && path == "/api/commissioning/requests") {
        hub.pairing = {};
        w.text("{\"cancelled\":true}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/commissioning/matter/cancel") {
        hub.pairing = {};
        const haus_matter_port_t mport = hub.matter;
        bool cancelled = false;
        if (mport.cancel_commission != nullptr) {
            if (hub.io_unlock_fn != nullptr) hub.io_unlock_fn(hub.io_lock_ctx);
            cancelled = mport.cancel_commission(mport.ctx);
            if (hub.io_lock_fn != nullptr) hub.io_lock_fn(hub.io_lock_ctx);
        }
        w.text("{\"cancelled\":");
        w.text(cancelled ? "true" : "false");
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && (path == "/api/commissioning/hap" || path == "/api/commissioning/matter") &&
        hub.commissioning_busy) {
        writeError(res, 409U, "commissioning_busy");
        return true;
    }
    if (method == "POST" && path == "/api/commissioning/matter") {
        return handleMatterCommissionPost<decltype(&claimPairing), CommissionLease>(hub, body, nowMs, res,
                                                                                    &claimPairing);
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
        auto *session = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        haus_hap_peer_t peer{};
        haus_hap_census_t census{};
        std::size_t charCount = 0U;
        haus_hap_error_t err{};
        // Snapshot policy & controller identity so multi-round SRP-6a HAP pairing and
        // physical /accessories camera inspection run unlocked.
        const haus_net_policy_t polSnap = hub.policy;
        const bool cameraDenied = !haus_design_serves(hub.caps.design_mask, HAUS_CAP_CAMERA_LIVE);
        haus_hap_identity_t idSnap = hub.hap_id;
        void (*const unlockFn)(void *) = hub.io_unlock_fn;
        void (*const lockFn)(void *) = hub.io_lock_fn;
        void *const lockCtx = hub.io_lock_ctx;
        if (unlockFn != nullptr) unlockFn(lockCtx);
        const auto unpairUnlocked = [&]() {
            if (work == nullptr || session == nullptr) return;
            haus_hap_error_t uerr{};
            if (haus_hap_pair_verify(&polSnap, &addr, &idSnap, &peer, work, HAUS_HAP_WORK_BYTES,
                                     nullptr, nullptr, session, &uerr)) {
                (void)haus_hap_pairing_remove(session, idSnap.id, &uerr);
                haus_hap_session_close(session);
            }
        };
        const bool setupOk = work != nullptr && session != nullptr &&
                             haus_hap_pair_setup(&polSnap, &addr, &idSnap, code, nullptr, work,
                                                 HAUS_HAP_WORK_BYTES, &peer, &err);
        bool verifyOk = false, accOk = false;
        if (setupOk) {
            verifyOk = haus_hap_pair_verify(&polSnap, &addr, &idSnap, &peer, work, HAUS_HAP_WORK_BYTES,
                                            nullptr, nullptr, session, &err);
            if (verifyOk) {
                accOk = haus_hap_accessories(session, nullptr, 0U, &charCount, &census, &err);
                const bool rejectNow =
                    !accOk || census.accessories == 0U || census.services == 0U ||
                    (cameraDenied && census.camera_services > 0U);
                if (rejectNow) {
                    const bool removed = haus_hap_pairing_remove(session, idSnap.id, &err);
                    haus_hap_session_close(session);
                    if (!removed) unpairUnlocked();
                } else {
                    haus_hap_session_close(session);
                }
            }
        }
        if (lockFn != nullptr) lockFn(lockCtx);
        const auto hapCleanup = [&]() {
            crypto::zeroize(std::span<std::uint8_t>(idSnap.seed, sizeof idSnap.seed));
            if (session != nullptr) {
                crypto::zeroize(std::span<std::uint8_t>(session->opaque, sizeof session->opaque));
                std::free(session);
                session = nullptr;
            }
            if (work != nullptr) {
                crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
                std::free(work);
                work = nullptr;
            }
        };
        const auto hapRollback = [&]() {
            if (unlockFn != nullptr) unlockFn(lockCtx);
            unpairUnlocked();
            if (lockFn != nullptr) lockFn(lockCtx);
        };
        if (!hub.booted) {
            if (setupOk) hapRollback();
            hapCleanup();
            writeError(res, 503U, "hub_unavailable");
            return true;
        }
        if (!setupOk) {
            hapCleanup();
            writeError(res, 502U, "hap_pair_setup_failed");
            return true;
        }
        if (!verifyOk || !accOk || census.accessories == 0U || census.services == 0U) {
            hapCleanup();
            writeError(res, 502U, "hap_descriptor_unavailable");
            return true;
        }
        static constexpr const char *kCamSvc[] = {"110"};
        if (census.camera_services > 0U) {
            ev.hap_services = kCamSvc;
            ev.hap_service_count = 1U;
        }
        if (haus_camera_refusal(hub.caps.design_mask, &ev) != 0U) {
            hapCleanup();
            writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
            return true;
        }
        for (const auto &d : hub.devices.slots)
            if (d.in_use && d.proto == HAUS_PROTO_HAP_IP && d.addr.port == addr.port &&
                d.addr.family == addr.family && !std::memcmp(d.addr.bytes, addr.bytes, sizeof addr.bytes)) {
                hapRollback();
                hapCleanup();
                writeError(res, 409U, "already_commissioned");
                return true;
            }
        haus_hub_device_spec_t spec{};
        spec.proto = HAUS_PROTO_HAP_IP;
        spec.addr = addr;
        spec.name = body.str("name") != nullptr ? body.str("name") : "HomeKit Accessory";
        spec.stable_id = peer.id;
        spec.hap_aid = static_cast<std::uint64_t>(aid);
        spec.hap_iid = static_cast<std::uint64_t>(iid);
        spec.camera_evidence = &ev;
        std::uint32_t assigned = 0U;
        const haus_admit_result_t adm = haus_hub_device_add(&hub, &spec, nowMs, &assigned, nullptr);
        if (adm == HAUS_ADMIT_CAMERA_REFUSED) {
            hapRollback();
            hapCleanup();
            writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
            return true;
        }
        if (adm != HAUS_ADMIT_OK || !haus_hub_hap_store_peer(&hub, assigned, &peer)) {
            if (assigned) (void)haus_hub_device_remove(&hub, assigned);
            hapRollback();
            hapCleanup();
            writeError(res, 500U, "hap_store_failed");
            return true;
        }
        hapCleanup();
        w.text("{\"id\":");
        w.decimal(assigned);
        w.text(",\"paired\":true,\"accessoryId\":");
        json::string(w, peer.id);
        w.put('}');
        res.status = 201U;
        res.body_len = w.finish();
        return true;
    }
    return false;
}

} // namespace haus::api_detail
