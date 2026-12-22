/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include "haus/api/commission_esphome.hpp"
#include "haus/api/commission_hap.hpp"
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
    if (method == "POST" && (path == "/api/commissioning/hap" || path == "/api/commissioning/matter" ||
                             path == "/api/commissioning/esphome") &&
        hub.commissioning_busy) {
        writeError(res, 409U, "commissioning_busy");
        return true;
    }
    if (method == "POST" && path == "/api/commissioning/esphome") {
        return handleEsphomeCommissionPost<CommissionLease>(hub, body, nowMs, res);
    }
    if (handleRemotesButtons(hub, method, path, body, res)) return true;
    if (method == "POST" && path == "/api/commissioning/matter") {
        return handleMatterCommissionPost<decltype(&claimPairing), CommissionLease>(hub, body, nowMs, res,
                                                                                    &claimPairing);
    }
    if (method == "GET" && path == "/api/commissioning/hap/discover") {
        return handleHapDiscoverGet(hub, nowMs, res);
    }
    if (method == "POST" && path == "/api/commissioning/hap") {
        return handleHapCommissionPost<decltype(&claimPairing), CommissionLease>(hub, body, nowMs, res, &claimPairing);
    }
    return false;
}

} // namespace haus::api_detail
