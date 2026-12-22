/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome commissioning (POST /api/commissioning/esphome) and FoxyIR learned remote-button
 * API handlers (GET/POST/DELETE /api/remotes/buttons) (Wave 2G.2 §7, §7.1).
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/crypto/secure.hpp"
#include "haus/matter/caps.hpp"
#include "haus/net/esphome.h"
#include "haus/runtime/proto/esphome.hpp"

#include <array>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline bool decodeBase6432(std::string_view b64, std::uint8_t out[32]) {
    if (b64.size() != 44U || b64[43] != '=') return false;
    auto val = [](char c) -> int {
        if (c >= 'A' && c <= 'Z') return c - 'A';
        if (c >= 'a' && c <= 'z') return c - 'a' + 26;
        if (c >= '0' && c <= '9') return c - '0' + 52;
        if (c == '+') return 62;
        if (c == '/') return 63;
        return -1;
    };
    std::size_t oi = 0U;
    for (std::size_t i = 0U; i < 44U; i += 4U) {
        const int a = val(b64[i]), b = val(b64[i + 1U]);
        const int c = b64[i + 2U] == '=' ? -2 : val(b64[i + 2U]);
        const int d = b64[i + 3U] == '=' ? -2 : val(b64[i + 3U]);
        if (a < 0 || b < 0 || c == -1 || d == -1) return false;
        const std::uint32_t v = (static_cast<std::uint32_t>(a) << 18U) | (static_cast<std::uint32_t>(b) << 12U) |
                                (c >= 0 ? static_cast<std::uint32_t>(c) << 6U : 0U) |
                                (d >= 0 ? static_cast<std::uint32_t>(d) : 0U);
        if (oi < 32U) out[oi++] = static_cast<std::uint8_t>((v >> 16U) & 0xFFU);
        if (c >= 0 && oi < 32U) out[oi++] = static_cast<std::uint8_t>((v >> 8U) & 0xFFU);
        if (d >= 0 && oi < 32U) out[oi++] = static_cast<std::uint8_t>(v & 0xFFU);
    }
    return oi == 32U;
}

inline void makeEsphomeStableId(const char *mac, std::uint32_t key, char out[HAUS_STABLE_ID_BYTES]) {
    std::memset(out, 0, HAUS_STABLE_ID_BYTES);
    char hexMac[13]{};
    std::size_t n = 0U;
    for (const char *p = mac ? mac : ""; *p && n < 12U; ++p)
        if ((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f') || (*p >= 'A' && *p <= 'F')) hexMac[n++] = *p;
    if (n == 0U) std::snprintf(out, HAUS_STABLE_ID_BYTES, "esp:%08lx", static_cast<unsigned long>(key));
    else std::snprintf(out, HAUS_STABLE_ID_BYTES, "%s:%08lx", hexMac, static_cast<unsigned long>(key));
}

template <typename LeaseT>
HAUS_API_NOINLINE inline bool handleEsphomeCommissionPost(haus_hub_t &hub, const FlatJson &body, std::uint64_t nowMs,
                                                          haus_api_response_t &res) {
    const char *host = body.str("host");
    std::int64_t port = 6053;
    haus_net_addr_t addr{};
    if (!host || !body.optionalInt("port", port) || port <= 0 || port > 65535 ||
        !matter::parseIpLiteral(host, static_cast<std::uint16_t>(port), addr)) {
        writeError(res, 400U, "invalid_esphome_commissioning");
        return true;
    }
    std::array<std::uint8_t, 32> psk{};
    bool hasPsk = false;
    struct PskScrub {
        std::array<std::uint8_t, 32> &p;
        ~PskScrub() { crypto::zeroize(p); }
    } scrub{psk};
    if (const char *ph = body.str("pskHex")) {
        std::size_t n = 0U;
        if (!parseHexBytes(ph, psk.data(), psk.size(), n) || n != 32U) {
            writeError(res, 400U, "invalid_esphome_psk");
            return true;
        }
        hasPsk = true;
    } else if (const char *pb = body.str("pskBase64")) {
        if (!decodeBase6432(pb, psk.data())) {
            writeError(res, 400U, "invalid_esphome_psk");
            return true;
        }
        hasPsk = true;
    }
    const char *password = body.str("password");
    if (password && std::strlen(password) >= 32U) {
        writeError(res, 400U, "invalid_esphome_password");
        return true;
    }
    if (hub.esphome_peers != nullptr) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i) {
            const auto &p = hub.esphome_peers[i];
            if (p.in_use && p.addr.family == addr.family && p.addr.port == addr.port &&
                std::memcmp(p.addr.bytes, addr.bytes, sizeof addr.bytes) == 0) {
                writeError(res, 409U, "already_commissioned");
                return true;
            }
        }
    }

    LeaseT lease(hub);
    auto *cli = static_cast<haus_esphome_client_t *>(std::calloc(1U, sizeof(haus_esphome_client_t)));
    constexpr std::size_t kMaxEnt = 16U;
    auto *ents = static_cast<haus_esphome_entity_t *>(std::calloc(kMaxEnt, sizeof(haus_esphome_entity_t)));
    if (!cli || !ents) {
        std::free(cli); std::free(ents);
        writeError(res, 503U, "out_of_memory");
        return true;
    }
    haus_esphome_init(cli);
    const haus_net_policy_t polSnap = hub.policy;
    const bool cameraDenied = !haus_design_serves(hub.caps.design_mask, HAUS_CAP_CAMERA_LIVE);
    void (*const unlockFn)(void *) = hub.io_unlock_fn;
    void (*const lockFn)(void *) = hub.io_lock_fn;
    void *const lockCtx = hub.io_lock_ctx;

    std::size_t entCount = 0U;
    bool camDetected = false;
    if (unlockFn) unlockFn(lockCtx);
    const bool connOk = haus_esphome_connect_ex(cli, &polSnap, &addr, "haus-hub", hasPsk ? psk.data() : nullptr,
                                                password, 2000U);
    const bool listOk = connOk && haus_esphome_list_entities(cli, ents, kMaxEnt, &entCount, &camDetected);
    const bool authFailed = cli->auth_failed;
    if (!connOk || !listOk || (camDetected && cameraDenied)) haus_esphome_close(cli);
    if (lockFn) lockFn(lockCtx);

    const auto cleanup = [&]() {
        if (cli) {
            haus_esphome_close(cli);
            crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(cli), sizeof *cli));
            std::free(cli);
            cli = nullptr;
        }
        std::free(ents);
    };
    if (!hub.booted) { cleanup(); writeError(res, 503U, "hub_unavailable"); return true; }
    if (authFailed) { cleanup(); writeError(res, 401U, "esphome_auth_failed"); return true; }
    if (!connOk || !listOk) { cleanup(); writeError(res, 502U, "esphome_connect_failed"); return true; }
    if (camDetected && cameraDenied) {
        cleanup();
        writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        return true;
    }

    char peerMac[24]{};
    if (cli->info.mac[0] != '\0') hub_detail::copyStr(peerMac, sizeof peerMac, cli->info.mac);
    else std::snprintf(peerMac, sizeof peerMac, "%u:%u:%u:%u:%u", addr.bytes[0], addr.bytes[1], addr.bytes[2], addr.bytes[3], addr.port);
    if (hub_detail::findEsphomePeerByMac(hub, peerMac) >= 0) {
        cleanup();
        writeError(res, 409U, "already_commissioned");
        return true;
    }

    const char *peerName = body.str("name") ? body.str("name") : (cli->info.name[0] ? cli->info.name : "ESPHome Node");
    const bool isFoxyir = cli->info.is_foxyir;
    const int peerIdx = hub_detail::storeEsphomePeerImpl(hub, peerMac, peerName, addr, hasPsk ? psk.data() : nullptr,
                                                         password, isFoxyir);
    if (peerIdx < 0) { cleanup(); writeError(res, 503U, "esphome_peer_limit"); return true; }

    std::uint32_t addedIds[kMaxEnt]{};
    std::size_t addedCount = 0U;
    bool admitOk = true;
    for (std::size_t i = 0U; i < entCount; ++i) {
        auto &e = ents[i];
        std::uint32_t capMask = e.cap_mask;
        if (e.kind == HAUS_ESPHOME_ENT_BUTTON) capMask |= matter::kCapButton;
        else if (e.kind == HAUS_ESPHOME_ENT_TEXT_SENSOR) {
            if (!isFoxyir && std::strcmp(e.object_id, "ir_received") != 0) continue;
            capMask |= matter::kCapIrRx;
        } else if (e.kind == HAUS_ESPHOME_ENT_TEXT) {
            if (!isFoxyir && std::strcmp(e.object_id, "ir_transmit") != 0) continue;
            capMask |= matter::kCapIrTx;
        }
        char sid[HAUS_STABLE_ID_BYTES]{};
        makeEsphomeStableId(peerMac, e.key, sid);
        haus_hub_device_spec_t spec{};
        spec.proto = HAUS_PROTO_ESPHOME;
        spec.addr = addr;
        spec.name = e.name[0] ? e.name : (e.object_id[0] ? e.object_id : peerName);
        spec.stable_id = sid;
        spec.room_id = body.str("roomId");
        std::uint32_t assigned = 0U;
        if (haus_hub_device_add(&hub, &spec, nowMs, &assigned, nullptr) != HAUS_ADMIT_OK) { admitOk = false; break; }
        addedIds[addedCount++] = assigned;
        haus_esphome_dev_binding_t b{};
        b.entity_key = e.key;
        b.cap_mask = capMask;
        b.entity_kind = e.kind;
        b.peer_idx = static_cast<std::uint8_t>(peerIdx);
        b.is_foxyir = isFoxyir;
        hub_detail::copyStr(b.object_id, sizeof b.object_id, e.object_id);
        hub_detail::copyStr(b.peer_mac, sizeof b.peer_mac, peerMac);
        if (!hub_detail::storeEsphomeBindingImpl(hub, assigned, b)) { admitOk = false; break; }
    }
    if (!admitOk || addedCount == 0U) {
        for (std::size_t i = 0U; i < addedCount; ++i) (void)haus_hub_device_remove(&hub, addedIds[i]);
        if (addedCount == 0U) hub_detail::cleanupEsphomeDeviceOnRemove(hub, 0U, peerIdx);
        cleanup();
        writeError(res, addedCount == 0U && entCount == 0U ? 422U : 500U,
                   addedCount == 0U && entCount == 0U ? "esphome_no_supported_entities" : "esphome_store_failed");
        return true;
    }

    // Transfer live session to shared peer slot and subscribe immediately.
    auto &slot = hub.esphome_peers[peerIdx];
    slot.session = cli;
    cli = nullptr;
    slot.io_busy = true;
    if (unlockFn) unlockFn(lockCtx);
    const bool subOk = haus_esphome_subscribe_states(slot.session);
    if (lockFn) lockFn(lockCtx);
    if (hub.booted && hub.esphome_peers && hub.esphome_peers[peerIdx].session) {
        hub.esphome_peers[peerIdx].io_busy = false;
        if (subOk && !hub.esphome_peers[peerIdx].close_after_io) {
            hub.esphome_peers[peerIdx].subscribed = true;
            hub.esphome_peers[peerIdx].next_ping_ms = nowMs + 30000U;
            hub_detail::setEsphomePeerPushHealth(hub, static_cast<std::size_t>(peerIdx), true);
        } else {
            hub_detail::closeEsphomeSlotSession(hub.esphome_peers[peerIdx]);
        }
    }
    if (isFoxyir) {
        ++hub.caps_rev;
        if (hub.on_live) hub.on_live(hub.live_ctx, HAUS_LIVE_CAPS_CHANGE, 0U, "foxyir");
    }
    std::free(ents);
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    w.put('{');
    bool f = true;
    kvU64(w, f, "id", addedIds[0]);
    kvBool(w, f, "commissioned", true);
    kvStr(w, f, "mac", peerMac);
    kvBool(w, f, "encrypted", hasPsk);
    kvBool(w, f, "foxyir", isFoxyir);
    kvU64(w, f, "entityCount", addedCount);
    w.put('}');
    return finishJson(res, w, 201U);
}

HAUS_API_NOINLINE inline bool handleRemotesButtons(haus_hub_t &hub, std::string_view method, std::string_view path,
                                                   const FlatJson &body, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (routeIs(method, path, "GET", "/api/remotes/buttons")) {
        w.text("{\"buttons\":[");
        bool first = true;
        if (hub.ir_buttons) {
            for (std::size_t i = 0U; i < HAUS_HUB_MAX_IR_BUTTONS; ++i) {
                const auto &b = hub.ir_buttons[i];
                if (!b.in_use) continue;
                if (!first) w.put(',');
                first = false;
                w.put('{');
                bool f = true;
                kvU64(w, f, "buttonId", b.button_id);
                kvU64(w, f, "deviceId", b.device_id);
                kvStr(w, f, "name", b.name);
                kvStr(w, f, "code", b.code);
                w.put('}');
            }
        }
        w.text("],\"lastReceived\":");
        const char *lastCode = "";
        if (hub.esphome_peers)
            for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
                if (hub.esphome_peers[i].in_use && hub.esphome_peers[i].is_foxyir && hub.esphome_peers[i].last_ir_code[0]) {
                    lastCode = hub.esphome_peers[i].last_ir_code;
                    break;
                }
        json::string(w, lastCode);
        w.put('}');
        return finishJson(res, w);
    }
    if (routeIs(method, path, "POST", "/api/remotes/buttons")) {
        std::int64_t devId = 0, btnId = 0;
        if (!body.optionalInt("deviceId", devId) || devId < 0 || !body.optionalInt("buttonId", btnId) || btnId < 0) {
            writeError(res, 400U, "invalid_ir_button");
            return true;
        }
        const char *code = body.str("code");
        if (!code && body.flag("learnFromLast", false) && hub.esphome_peers) {
            for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
                if (hub.esphome_peers[i].in_use && hub.esphome_peers[i].is_foxyir && hub.esphome_peers[i].last_ir_code[0]) {
                    code = hub.esphome_peers[i].last_ir_code;
                    break;
                }
        }
        std::uint32_t outId = 0U;
        if (!code || !haus_hub_ir_button_upsert(&hub, static_cast<std::uint32_t>(btnId),
                                                static_cast<std::uint32_t>(devId), body.str("name"), code, &outId)) {
            writeError(res, 400U, "invalid_ir_code");
            return true;
        }
        w.put('{');
        bool f = true;
        kvBool(w, f, "saved", true);
        kvU64(w, f, "buttonId", outId);
        kvStr(w, f, "code", code);
        w.put('}');
        return finishJson(res, w, 201U);
    }
    std::uint32_t delId = 0U;
    if (method == "DELETE" && pathPrefixId(path, "/api/remotes/buttons/", "", delId)) {
        if (!haus_hub_ir_button_delete(&hub, delId)) { writeError(res, 404U, "ir_button_not_found"); return true; }
        w.text("{\"deleted\":true}");
        return finishJson(res, w);
    }
    return false;
}

} // namespace haus::api_detail
