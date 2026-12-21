/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Production HomeKit (HAP-IP) controller commissioning & discovery HTTP API handlers (§5.1-§5.3):
 * - GET /api/commissioning/hap/discover (bounded mDNS _hap._tcp cache)
 * - POST /api/commissioning/hap: X-HM:// QR URI & PIN normalization, BLE-only refusal,
 *   IPv4/IPv6 support, Method 1 hardware auth & ID pinning via advert, TLV error mapping,
 *   full /accessories DB parsing, bridged multi-accessory admission with per-aid camera
 *   isolation, persistent shared encrypted session retention, and immediate ev subscription.
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/crypto/secure.hpp"
#include "haus/matter/caps.hpp"
#include "haus/net/hap/mapping.hpp"
#include "haus/net/hap/uri.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline void writeHapPairError(haus_api_response_t &res, const haus_hap_error_t &err) {
    if (err.fault == HAUS_HAP_CAMERA) {
        writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        return;
    }
    if (err.fault == HAUS_HAP_ACCESSORY) {
        if (err.tlv_error == 2U) {
            writeError(res, 401U, "hap_invalid_setup_code");
            return;
        }
        if (err.tlv_error == 3U) {
            writeError(res, 429U, "hap_accessory_backoff");
            return;
        }
        if (err.tlv_error == 7U) {
            writeError(res, 409U, "hap_accessory_busy");
            return;
        }
        if (err.tlv_error == 4U) {
            writeError(res, 409U, "hap_max_peers");
            return;
        }
    }
    if (err.fault == HAUS_HAP_AUTHENTICATION) {
        writeError(res, 401U, "hap_auth_failed");
        return;
    }
    writeError(res, 502U, "hap_pair_setup_failed");
}

HAUS_API_NOINLINE inline bool handleHapDiscoverGet(const haus_hub_t &hub, std::uint64_t nowMs,
                                                   haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    w.text("{\"accessories\":[");
    bool first = true;
    if (hub.hap_disc != nullptr) {
        for (const auto &e : hub.hap_disc->entries) {
            if (!e.in_use || (nowMs > e.seen_ms && nowMs - e.seen_ms > 120000ULL)) continue;
            if (!first) w.put(',');
            first = false;
            char ipBuf[48]{};
            (void)haus_net_addr_format(&e.addr, ipBuf, sizeof ipBuf);
            w.put('{');
            bool f = true;
            kvStr(w, f, "accessoryId", e.advert.id);
            kvStr(w, f, "name", e.name);
            kvStr(w, f, "host", ipBuf);
            kvU64(w, f, "port", e.addr.port);
            kvU64(w, f, "category", e.advert.category);
            kvU64(w, f, "configNumber", e.advert.config_number);
            kvBool(w, f, "paired", e.advert.paired);
            kvBool(w, f, "cameraUnsupported",
                   e.advert.camera && !haus_design_serves(hub.caps.design_mask, HAUS_CAP_CAMERA_LIVE));
            w.put('}');
        }
    }
    w.text("]}");
    res.status = 200U;
    res.body_len = w.finish();
    return true;
}

template <typename ClaimFn, typename LeaseT>
HAUS_API_NOINLINE inline bool handleHapCommissionPost(haus_hub_t &hub, const FlatJson &body, std::uint64_t nowMs,
                                                      haus_api_response_t &res, ClaimFn &&claimFn) {
    if (!hub.hap_id_ready) {
        writeError(res, 503U, "hap_controller_unavailable");
        return true;
    }
    const char *rawUri = body.str("setupUri");
    const char *rawCode = body.str("setupCode");
    char pinBuf[11]{};
    struct PinScrub {
        char *p;
        ~PinScrub() { crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(p), 11U)); }
    } pinScrub{pinBuf};

    bool hasPin = false;
    std::int64_t hkCat = -1;
    (void)body.hasInt("homekitCategory", hkCat);
    const bool noBle = (hub.caps.radio_flags & HAUS_CAP_RADIO_BLE) == 0U;

    if (rawUri != nullptr) {
        hap::SetupUri uri{};
        if (!hap::parseSetupUri(rawUri, uri)) {
            uri.scrub();
            writeError(res, 400U, "invalid_hap_setup_uri");
            return true;
        }
        if (uri.ble_only && noBle) {
            uri.scrub();
            writeError(res, 409U, "capability_unavailable", "capability", "radio.bluetooth");
            return true;
        }
        if (hkCat <= 0) hkCat = uri.category;
        std::memcpy(pinBuf, uri.pin, sizeof pinBuf);
        uri.scrub();
        hasPin = true;
    } else if (rawCode != nullptr) {
        if (!hap::normalizeSetupPin(rawCode, pinBuf)) {
            writeError(res, 400U, "invalid_hap_setup_code");
            return true;
        }
        hasPin = true;
    } else if (body.find("setupCode") || body.find("setupUri")) {
        writeError(res, 400U, "invalid_hap_commissioning");
        return true;
    }

    haus_net_addr_t addr{};
    haus_hap_advert_t advertSnap{};
    bool hasAdvert = false;
    if (const char *accId = body.str("accessoryId"); accId != nullptr) {
        if (hub.hap_disc != nullptr) {
            for (const auto &e : hub.hap_disc->entries) {
                if (!e.in_use || (nowMs > e.seen_ms && nowMs - e.seen_ms > 120000ULL)) continue;
                if (std::strcmp(e.advert.id, accId) == 0) {
                    addr = e.addr;
                    advertSnap = e.advert;
                    hasAdvert = true;
                    if (hkCat <= 0) hkCat = static_cast<std::int64_t>(e.advert.category);
                    break;
                }
            }
        }
        if (!hasAdvert) {
            writeError(res, 404U, "hap_accessory_not_discovered");
            return true;
        }
    }
    if (addr.family == HAUS_ADDR_NONE) {
        const char *host = body.str("host");
        std::int64_t port = 0;
        (void)body.hasInt("port", port);
        if (host == nullptr || port <= 0 || port > 65535 ||
            !matter::parseIpLiteral(host, static_cast<std::uint16_t>(port), addr)) {
            writeError(res, 400U, "invalid_hap_commissioning");
            return true;
        }
    }
    std::int64_t aid = 1, iid = 10;
    (void)body.hasInt("hapAid", aid);
    (void)body.hasInt("hapIid", iid);
    if (aid <= 0 || iid <= 0 || hkCat <= 0 || hkCat > UINT16_MAX) {
        writeError(res, 400U, "invalid_hap_commissioning");
        return true;
    }
    haus_camera_evidence_t ev{};
    ev.homekit_category = static_cast<std::int32_t>(hkCat);
    if (haus_camera_refusal(hub.caps.design_mask, &ev) != 0U) {
        writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        return true;
    }
    if (hasAdvert && advertSnap.paired) {
        writeError(res, 409U, "accessory_already_paired");
        return true;
    }
    for (const auto &d : hub.devices.slots) {
        if (d.in_use && d.proto == HAUS_PROTO_HAP_IP && d.addr.port == addr.port && d.addr.family == addr.family &&
            std::memcmp(d.addr.bytes, addr.bytes, sizeof addr.bytes) == 0) {
            writeError(res, 409U, "already_commissioned");
            return true;
        }
    }
    if (!claimFn(hub, body, nowMs, res, hasPin, addr, ev.homekit_category, 0U, 0U)) return true;

    LeaseT lease(hub);
    auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
    auto *session = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
    constexpr std::size_t kTableCap = 64U;
    auto *table = static_cast<haus_hap_characteristic_t *>(std::calloc(kTableCap, sizeof(haus_hap_characteristic_t)));
    haus_hap_peer_t peer{};
    haus_hap_census_t census{};
    std::size_t charCount = 0U;
    haus_hap_error_t err{};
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
        if (haus_hap_session_alive(session)) {
            (void)haus_hap_pairing_remove(session, idSnap.id, &uerr);
            haus_hap_session_close(session);
            return;
        }
        if (haus_hap_pair_verify(&polSnap, &addr, &idSnap, &peer, work, HAUS_HAP_WORK_BYTES, nullptr, nullptr, session,
                                 &uerr)) {
            (void)haus_hap_pairing_remove(session, idSnap.id, &uerr);
            haus_hap_session_close(session);
        }
    };
    const bool setupOk = work != nullptr && session != nullptr && table != nullptr &&
                         haus_hap_pair_setup(&polSnap, &addr, &idSnap, pinBuf, hasAdvert ? &advertSnap : nullptr, work,
                                             HAUS_HAP_WORK_BYTES, &peer, &err);
    bool verifyOk = false, accOk = false;
    hap_map::DevBindings grouped[8]{};
    std::size_t groupCount = 0U;
    if (setupOk) {
        verifyOk = haus_hap_pair_verify(&polSnap, &addr, &idSnap, &peer, work, HAUS_HAP_WORK_BYTES, nullptr, nullptr,
                                        session, &err);
        if (verifyOk) {
            accOk = haus_hap_accessories(session, table, kTableCap, &charCount, &census, &err);
            if (accOk) groupCount = hap_map::groupAccessories(table, charCount, grouped, 8U);
            // Camera-only accessory (or non-bridge camera) must unpair immediately; bridges keep non-camera aids!
            const bool cameraOnly = cameraDenied && census.camera_services > 0U &&
                                    (census.accessories <= 1U || groupCount == 0U);
            if (!accOk || census.accessories == 0U || census.services == 0U || cameraOnly) {
                unpairUnlocked();
            }
        }
    }
    if (lockFn != nullptr) lockFn(lockCtx);

    std::free(table);
    table = nullptr;
    const auto hapCleanup = [&]() {
        crypto::zeroize(std::span<std::uint8_t>(idSnap.seed, sizeof idSnap.seed));
        if (session != nullptr) {
            if (haus_hap_session_alive(session)) haus_hap_session_close(session);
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
        writeHapPairError(res, err);
        return true;
    }
    if (!verifyOk || !accOk || census.accessories == 0U || census.services == 0U) {
        hapCleanup();
        writeError(res, 502U, "hap_descriptor_unavailable");
        return true;
    }
    const bool cameraOnly =
        cameraDenied && census.camera_services > 0U && (census.accessories <= 1U || groupCount == 0U);
    if (cameraOnly) {
        hapCleanup();
        writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        return true;
    }
    // Validate HAP accessory pairing ID length before persistence/admission (prevents truncation & key collisions).
    const std::size_t peerIdLen = strnlen(peer.id, sizeof peer.id);
    if (peerIdLen == 0U || peerIdLen > 22U) {
        hapRollback();
        hapCleanup();
        writeError(res, 400U, "invalid_hap_id");
        return true;
    }
    // Duplicate check by peer.id (prevents re-pairing moved accessory) AND addr:port!
    if (hub.hap_peers != nullptr) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
            if (hub.hap_peers[i].in_use && std::strcmp(hub.hap_peers[i].peer.id, peer.id) == 0) {
                hapRollback();
                hapCleanup();
                writeError(res, 409U, "already_commissioned");
                return true;
            }
        }
    }

    // Fallback single-char binding if accessory only exposed custom/minimal services.
    if (groupCount == 0U) {
        groupCount = 1U;
        grouped[0] = hap_map::DevBindings{};
        grouped[0].aid = static_cast<std::uint64_t>(aid);
        grouped[0].category = hap_map::kCatSwitch;
        grouped[0].count = 1U;
        grouped[0].cap_mask = matter::kCapOnOff;
        grouped[0].items[0] = {static_cast<std::uint64_t>(iid), 0U, hap_map::kCharOn, hap_map::kSvcSwitch,
                               hap_map::kFmtBool, hap_map::kPermRead | hap_map::kPermWrite | hap_map::kPermNotify,
                               HAUS_PROP_ON_OFF, 1U};
    }

    const bool multiAcc = groupCount > 1U;
    const auto formatSid = [&](char (&out)[HAUS_STABLE_ID_BYTES], std::uint64_t aidVal) -> bool {
        wire::Text w{std::span<char>(out, sizeof out)};
        w.text(std::string_view(peer.id, peerIdLen));
        if (multiAcc || aidVal != 1U) {
            w.put(':');
            w.decimal(aidVal);
        }
        return w.finish() > 0U;
    };
    for (std::size_t i = 0U; i < groupCount; ++i) {
        char probeSid[HAUS_STABLE_ID_BYTES]{};
        if (!formatSid(probeSid, grouped[i].aid)) {
            hapRollback();
            hapCleanup();
            writeError(res, 400U, "invalid_hap_id");
            return true;
        }
    }

    const int peerIdx = haus_hub_hap_store_peer_ex(
        &hub, 0U, &peer, &addr, hasAdvert ? advertSnap.config_number : 1U, hasAdvert ? advertSnap.state_number : 1U);
    if (peerIdx < 0) {
        hapRollback();
        hapCleanup();
        writeError(res, 500U, "hap_store_failed");
        return true;
    }

    const char *baseName = body.str("name") != nullptr ? body.str("name") : "HomeKit Accessory";
    std::uint32_t addedIds[8]{};
    std::size_t addedCount = 0U;
    bool admitOk = true;
    for (std::size_t i = 0U; i < groupCount; ++i) {
        const auto &g = grouped[i];
        char sid[HAUS_STABLE_ID_BYTES]{};
        (void)formatSid(sid, g.aid);
        char nameBuf[HAUS_HUB_NAME_MAX]{};
        if (multiAcc) std::snprintf(nameBuf, sizeof nameBuf, "%.24s #%llu", baseName, static_cast<unsigned long long>(g.aid));
        else std::snprintf(nameBuf, sizeof nameBuf, "%s", baseName);

        haus_hub_device_spec_t spec{};
        spec.proto = HAUS_PROTO_HAP_IP;
        spec.addr = addr;
        spec.name = nameBuf;
        spec.stable_id = sid;
        spec.hap_aid = g.aid;
        spec.hap_iid = g.count > 0U ? g.items[0].iid : static_cast<std::uint64_t>(iid);
        spec.camera_evidence = &ev;
        std::uint32_t assigned = 0U;
        if (haus_hub_device_add(&hub, &spec, nowMs, &assigned, nullptr) != HAUS_ADMIT_OK) {
            admitOk = false;
            break;
        }
        addedIds[addedCount++] = assigned;
        haus_hap_dev_bindings_t db{};
        db.count = g.count;
        db.category = g.category;
        db.peer_idx = static_cast<std::uint8_t>(peerIdx);
        db.cap_mask = g.cap_mask;
        for (std::uint8_t k = 0U; k < g.count && k < HAUS_HAP_MAX_BINDINGS; ++k) {
            db.items[k] = {g.items[k].iid, g.items[k].service_iid, g.items[k].char_type, g.items[k].service_type,
                           g.items[k].format, g.items[k].perms, g.items[k].prop_slot, g.items[k].cap_kind};
        }
        (void)haus_hub_hap_store_bindings(&hub, assigned, &db);
    }

    if (!admitOk || addedCount == 0U) {
        if (addedCount > 0U) {
            for (std::size_t i = 0U; i < addedCount; ++i) (void)haus_hub_device_remove(&hub, addedIds[i]);
        } else {
            hapRollback();
            if (hub.store.mounted) {
                char pkey[32]{};
                std::snprintf(pkey, sizeof pkey, "p:%.24s", peer.id);
                (void)haus_domain_delete(&hub.store, HAUS_REC_HAP_PEER, pkey, nullptr);
                std::snprintf(pkey, sizeof pkey, "hp:%.22s", peer.id);
                (void)haus_domain_delete(&hub.store, HAUS_REC_ENDPOINT, pkey, nullptr);
            }
            if (hub.hap_peers != nullptr) {
                crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(&hub.hap_peers[peerIdx]),
                                                        sizeof hub.hap_peers[peerIdx]));
            }
        }
        hapCleanup();
        writeError(res, 500U, "hap_store_failed");
        return true;
    }

    // Transfer the live verified TCP session into the shared peer slot & subscribe ev characteristics!
    auto &slot = hub.hap_peers[peerIdx];
    slot.device_id = addedIds[0];
    if (session != nullptr && haus_hap_session_alive(session)) {
        haus_hap_session_t *liveSess = session;
        slot.session = liveSess;
        session = nullptr; // Ownership transferred to shared peer pool!
        slot.io_busy = true;
        if (unlockFn != nullptr) unlockFn(lockCtx);
        for (std::size_t i = 0U; i < groupCount; ++i) {
            for (std::uint8_t k = 0U; k < grouped[i].count; ++k) {
                if (grouped[i].items[k].canNotify()) {
                    haus_hap_error_t serr{};
                    (void)haus_hap_subscribe(liveSess, grouped[i].aid, grouped[i].items[k].iid, true, &serr);
                }
            }
        }
        if (lockFn != nullptr) lockFn(lockCtx);
        if (hub.booted && hub.hap_peers != nullptr && hub.hap_peers[peerIdx].session == liveSess) {
            hub.hap_peers[peerIdx].io_busy = false;
            if (hub.hap_peers[peerIdx].close_after_io) {
                haus_hap_session_close(liveSess);
                crypto::zeroize(std::span<std::uint8_t>(liveSess->opaque, sizeof liveSess->opaque));
                std::free(liveSess);
                hub.hap_peers[peerIdx].session = nullptr;
                hub.hap_peers[peerIdx].subscribed = false;
                hub.hap_peers[peerIdx].close_after_io = false;
            } else if (haus_hap_session_alive(liveSess)) {
                hub.hap_peers[peerIdx].subscribed = true;
                for (std::size_t i = 0U; i < addedCount; ++i)
                    haus_poll_set_push_health(&hub.sched, addedIds[i], true);
            }
        }
    }
    hapCleanup();

    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    w.text("{\"id\":");
    w.decimal(addedIds[0]);
    w.text(",\"paired\":true,\"accessoryId\":");
    json::string(w, peer.id);
    w.text(",\"accessoryCount\":");
    w.decimal(addedCount);
    w.put('}');
    res.status = 201U;
    res.body_len = w.finish();
    return true;
}

} // namespace haus::api_detail
