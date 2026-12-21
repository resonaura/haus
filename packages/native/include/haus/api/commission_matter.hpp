/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Production Matter commissioning HTTP API handler (Phase 78 Wave 2G.1 §4.1):
 * - QR ("MT:...") & 11/21-digit manual setup code parsing (long & short discriminators)
 * - Explicit BLE-only refusal on non-BLE Nano targets
 * - Optional auto-allocated operational Node ID & IPv4/IPv6 direct-IP commissioning
 * - Structured error mapping (attestation, PASE, discovery timeout, cancel, camera refusal)
 * - Atomic multi-endpoint admission & in-place recommissioning preserving Haus device IDs
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/camera.hpp"
#include "haus/matter/caps.hpp"
#include "haus/matter/code.hpp"

#include <cstdio>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline void writeMatterCommError(haus_api_response_t &res, haus_matter_comm_err_t err) {
    switch (err) {
    case HAUS_MATTER_COMM_ATTESTATION_FAILED: writeError(res, 403U, "matter_attestation_failed"); return;
    case HAUS_MATTER_COMM_PASE_FAILED: writeError(res, 401U, "matter_pase_failed"); return;
    case HAUS_MATTER_COMM_TIMEOUT:
    case HAUS_MATTER_COMM_DISCOVERY_NOT_FOUND: writeError(res, 504U, "matter_discovery_timeout"); return;
    case HAUS_MATTER_COMM_CANCELLED: writeError(res, 409U, "matter_commissioning_cancelled"); return;
    case HAUS_MATTER_COMM_BLE_UNSUPPORTED:
        writeError(res, 409U, "capability_unavailable", "capability", "radio.bluetooth");
        return;
    case HAUS_MATTER_COMM_BUSY: writeError(res, 409U, "commissioning_busy"); return;
    case HAUS_MATTER_COMM_CAMERA_REFUSED:
        writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        return;
    case HAUS_MATTER_COMM_DESCRIPTOR_FAILED: writeError(res, 502U, "matter_descriptor_unavailable"); return;
    case HAUS_MATTER_COMM_CASE_FAILED: writeError(res, 502U, "matter_case_failed"); return;
    default: writeError(res, 502U, "matter_commissioning_failed"); return;
    }
}

inline void formatMatterStableId(char out[32], std::uint64_t nodeId, std::uint16_t ep, bool multiEp) {
    if (multiEp) {
        std::snprintf(out, 32U, "m-%llu-%u", static_cast<unsigned long long>(nodeId), static_cast<unsigned>(ep));
    } else {
        std::snprintf(out, 32U, "matter-%llu", static_cast<unsigned long long>(nodeId));
    }
}

template <typename ClaimFn, typename LeaseT>
HAUS_API_NOINLINE inline bool handleMatterCommissionPost(haus_hub_t &hub, const FlatJson &body, std::uint64_t nowMs,
                                                         haus_api_response_t &res, ClaimFn &&claimFn) {
    const bool hasEx = hub.matter.commission_ex != nullptr;
    if ((!hasEx && hub.matter.commission_on_network == nullptr) || hub.matter.is_ready == nullptr ||
        !hub.matter.is_ready(hub.matter.ctx)) {
        writeError(res, 503U, "matter_controller_unavailable");
        return true;
    }
    const char *transport = body.str("transport");
    const bool noBle = (hub.caps.radio_flags & HAUS_CAP_RADIO_BLE) == 0U;
    if (transport != nullptr && std::strcmp(transport, "ble") == 0 && noBle) {
        writeError(res, 409U, "capability_unavailable", "capability", "radio.bluetooth");
        return true;
    }

    const char *rawCode = body.str("setupCode");
    if (rawCode == nullptr) rawCode = body.str("code");
    std::int64_t nodeIdIn = 0, pinIn = 0, discIn = -1;
    bool isShortDisc = body.flag("shortDiscriminator", false);
    std::uint32_t pin = 0U;
    std::uint16_t disc = 0U;
    bool supplied = false;

    if (rawCode != nullptr) {
        matter::SetupCode sc{};
        if (!matter::parseSetupCode(rawCode, sc)) {
            writeError(res, 400U, "invalid_matter_setup_code");
            return true;
        }
        if (sc.isBleOnly() && noBle) {
            writeError(res, 409U, "capability_unavailable", "capability", "radio.bluetooth");
            return true;
        }
        pin = sc.passcode;
        disc = sc.discriminator;
        isShortDisc = sc.is_short_discriminator;
        supplied = true;
    } else {
        if (!body.hasInt("discriminator", discIn) || discIn < 0 || discIn > (isShortDisc ? 15 : 4095) ||
            (body.find("setupPin") && (!body.hasInt("setupPin", pinIn) || pinIn <= 0 || pinIn > 99999998LL ||
                                       !matter::isValidPasscode(static_cast<std::uint32_t>(pinIn))))) {
            writeError(res, 400U, "invalid_matter_commissioning");
            return true;
        }
        disc = static_cast<std::uint16_t>(discIn);
        pin = static_cast<std::uint32_t>(pinIn);
        supplied = pin != 0U;
    }

    const bool recommission = body.flag("recommission", false);
    std::uint64_t nodeId = 0U;
    if (body.find("nodeId")) {
        if (!body.hasInt("nodeId", nodeIdIn) || nodeIdIn <= 0 || nodeIdIn > 9007199254740991LL) {
            writeError(res, 400U, "invalid_matter_commissioning");
            return true;
        }
        nodeId = static_cast<std::uint64_t>(nodeIdIn);
    } else if (recommission) {
        std::int64_t devIdIn = 0;
        if (!body.hasInt("deviceId", devIdIn) || devIdIn <= 0 || devIdIn > UINT32_MAX) {
            writeError(res, 400U, "invalid_matter_commissioning");
            return true;
        }
        const auto *meta = haus_hub_device_meta(&hub, static_cast<std::uint32_t>(devIdIn));
        if (meta == nullptr || meta->matter_node_id == 0U) {
            writeError(res, 404U, "device_not_found");
            return true;
        }
        nodeId = meta->matter_node_id;
    } else if (!haus_hub_matter_alloc_node_id(&hub, &nodeId)) {
        writeError(res, 500U, "matter_node_alloc_failed");
        return true;
    }

    bool alreadyExists = false;
    for (const auto *meta : hub.device_meta) {
        if (meta != nullptr && meta->in_use && meta->matter_node_id == nodeId) {
            alreadyExists = true;
            break;
        }
    }
    if (alreadyExists && !recommission) {
        writeError(res, 409U, "already_commissioned");
        return true;
    }
    if (!alreadyExists && recommission) {
        writeError(res, 404U, "device_not_found");
        return true;
    }

    haus_net_addr_t directAddr{};
    if (const char *host = body.str("host")) {
        std::int64_t mport = 5540;
        (void)body.hasInt("port", mport);
        if (mport <= 0 || mport > 65535 || !matter::parseIpLiteral(host, static_cast<std::uint16_t>(mport), directAddr)) {
            writeError(res, 400U, "invalid_matter_address");
            return true;
        }
    }

    if (!claimFn(hub, body, nowMs, res, supplied, directAddr, -1, nodeId, disc)) return true;

    LeaseT lease(hub);
    const haus_matter_port_t mport = hub.matter;
    void (*const unlockFn)(void *) = hub.io_unlock_fn;
    void (*const lockFn)(void *) = hub.io_lock_fn;
    void *const lockCtx = hub.io_lock_ctx;

    haus_matter_comm_res_t cres{};
    haus_camera_evidence_t legEv{};
    legEv.homekit_category = -1;
    std::uint32_t legDts[HAUS_MATTER_MAX_NODE_EPS]{};

    if (unlockFn != nullptr) unlockFn(lockCtx);
    if (recommission && mport.remove_node != nullptr) (void)mport.remove_node(mport.ctx, nodeId);
    bool commOk = false;
    if (hasEx) {
        haus_matter_comm_req_t req{};
        req.node_id = nodeId;
        req.setup_pin = pin;
        req.discriminator = disc;
        req.is_short_discriminator = isShortDisc;
        req.timeout_ms = 45000U;
        req.direct_addr = directAddr;
        commOk = mport.commission_ex(mport.ctx, &req, &cres);
    } else {
        commOk = mport.commission_on_network(mport.ctx, nodeId, pin, disc, &legEv, &cres.peer_addr);
        cres.err = commOk ? HAUS_MATTER_COMM_OK : HAUS_MATTER_COMM_INTERNAL;
        if (commOk && legEv.matter_device_types != nullptr && legEv.matter_device_type_count > 0U) {
            std::int64_t epIn = 1;
            (void)body.hasInt("endpoint", epIn);
            cres.ep_count = 1U;
            cres.endpoints[0].endpoint_id = static_cast<std::uint16_t>(epIn > 0 && epIn <= 65535 ? epIn : 1);
            cres.endpoints[0].device_type = legEv.matter_device_types[0];
            cres.endpoints[0].cap_mask = matter::kCapOnOff;
            for (std::size_t i = 0U; i < legEv.matter_device_type_count; ++i)
                for (const std::uint32_t camDt : haus::camera::kDeviceTypes)
                    if (camDt == legEv.matter_device_types[i]) cres.camera_detected = true;
            for (std::size_t i = 0U; i < legEv.matter_cluster_count; ++i) {
                for (const std::uint32_t camCid : haus::camera::kClusters)
                    if (camCid == legEv.matter_clusters[i]) cres.camera_detected = true;
                cres.endpoints[0].cap_mask |=
                    matter::capMaskForCluster(legEv.matter_clusters[i], cres.endpoints[0].device_type);
            }
        }
    }
    if (lockFn != nullptr) lockFn(lockCtx);

    const auto rollback = [&]() {
        if (!mport.remove_node) return;
        if (unlockFn) unlockFn(lockCtx);
        (void)mport.remove_node(mport.ctx, nodeId);
        if (lockFn) lockFn(lockCtx);
    };
    if (!hub.booted) {
        if (commOk) rollback();
        writeError(res, 503U, "hub_unavailable");
        return true;
    }
    if (!commOk) {
        writeMatterCommError(res, cres.err);
        return true;
    }
    if (cres.camera_detected && !haus_design_serves(hub.caps.design_mask, HAUS_CAP_CAMERA_LIVE)) {
        rollback();
        writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        return true;
    }
    if (cres.peer_addr.family == HAUS_ADDR_NONE) {
        if (directAddr.family != HAUS_ADDR_NONE) {
            cres.peer_addr = directAddr;
        } else {
            rollback();
            writeError(res, 502U, "matter_peer_address_unresolved");
            return true;
        }
    }
    if (cres.truncated || cres.ep_count == 0U || cres.ep_count > HAUS_MATTER_MAX_NODE_EPS) {
        rollback();
        writeError(res, 502U, "matter_descriptor_unavailable");
        return true;
    }

    if (recommission) {
        (void)haus_hub_update_matter_peer_addr(&hub, nodeId, &cres.peer_addr);
        if (mport.subscribe_node != nullptr) {
            if (unlockFn) unlockFn(lockCtx);
            (void)mport.subscribe_node(mport.ctx, nodeId, cres.endpoints, cres.ep_count, true);
            if (lockFn) lockFn(lockCtx);
        } else if (mport.subscribe_on_off != nullptr) {
            if (unlockFn) unlockFn(lockCtx);
            (void)mport.subscribe_on_off(mport.ctx, nodeId, cres.endpoints[0].endpoint_id);
            if (lockFn) lockFn(lockCtx);
        }
        std::uint32_t firstDevId = 0U;
        for (const auto *meta : hub.device_meta)
            if (meta != nullptr && meta->in_use && meta->matter_node_id == nodeId) {
                firstDevId = meta->device_id;
                break;
            }
        wire::Text w{std::span<char>(res.body, sizeof res.body)};
        w.text("{\"id\":");
        w.decimal(firstDevId);
        w.text(",\"nodeId\":");
        w.decimal(nodeId);
        w.text(",\"recommissioned\":true}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }

    const bool multiEp = cres.ep_count > 1U;
    const char *protoHint = body.str("protocol");
    const haus_local_proto_t proto =
        (protoHint != nullptr && std::strcmp(protoHint, "matter_thread") == 0)
            ? HAUS_PROTO_MATTER_EXT_THREAD
            : HAUS_PROTO_MATTER_WIFI;
    const char *baseName = body.str("name") != nullptr ? body.str("name") : "Matter Device";
    std::uint32_t addedIds[HAUS_MATTER_MAX_NODE_EPS]{};
    std::size_t addedCount = 0U;
    haus_admit_result_t failAdm = HAUS_ADMIT_OK;

    for (std::size_t i = 0U; i < cres.ep_count; ++i) {
        const auto &epd = cres.endpoints[i];
        legDts[i] = epd.device_type;
        haus_camera_evidence_t epEv{};
        epEv.homekit_category = -1;
        epEv.matter_device_types = &legDts[i];
        epEv.matter_device_type_count = 1U;
        char sid[32]{};
        formatMatterStableId(sid, nodeId, epd.endpoint_id, multiEp);
        char nameBuf[HAUS_HUB_NAME_MAX]{};
        if (multiEp) std::snprintf(nameBuf, sizeof nameBuf, "%.24s #%u", baseName, static_cast<unsigned>(epd.endpoint_id));
        else std::snprintf(nameBuf, sizeof nameBuf, "%s", baseName);

        haus_hub_device_spec_t spec{};
        spec.proto = proto;
        spec.addr = cres.peer_addr;
        spec.channel = static_cast<std::uint8_t>(epd.endpoint_id <= 255U ? epd.endpoint_id : 1U);
        spec.name = nameBuf;
        spec.stable_id = sid;
        spec.matter_node_id = nodeId;
        spec.matter_device_type = epd.device_type;
        spec.matter_cap_mask = epd.cap_mask != 0U ? epd.cap_mask : matter::kCapOnOff;
        spec.matter_endpoint_id = epd.endpoint_id;
        spec.camera_evidence = &epEv;

        std::uint32_t assigned = 0U;
        const haus_admit_result_t adm = haus_hub_device_add(&hub, &spec, nowMs, &assigned, nullptr);
        if (adm != HAUS_ADMIT_OK) {
            failAdm = adm;
            break;
        }
        addedIds[addedCount++] = assigned;
    }

    if (failAdm != HAUS_ADMIT_OK) {
        for (std::size_t i = 0U; i < addedCount; ++i) (void)haus_hub_device_remove(&hub, addedIds[i]);
        rollback();
        if (failAdm == HAUS_ADMIT_CAMERA_REFUSED)
            writeError(res, 409U, "capability_unavailable", "capability", "camera.live");
        else
            writeError(res, 400U, "matter_admission_failed");
        return true;
    }

    if (mport.subscribe_node != nullptr) {
        if (unlockFn != nullptr) unlockFn(lockCtx);
        (void)mport.subscribe_node(mport.ctx, nodeId, cres.endpoints, cres.ep_count, true);
        if (lockFn != nullptr) lockFn(lockCtx);
    } else if (mport.subscribe_on_off != nullptr) {
        if (unlockFn != nullptr) unlockFn(lockCtx);
        (void)mport.subscribe_on_off(mport.ctx, nodeId, cres.endpoints[0].endpoint_id);
        if (lockFn != nullptr) lockFn(lockCtx);
    }

    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    w.text("{\"id\":");
    w.decimal(addedIds[0]);
    w.text(",\"nodeId\":");
    w.decimal(nodeId);
    w.text(",\"commissioned\":true,\"endpointCount\":");
    w.decimal(addedCount);
    if (multiEp) {
        w.text(",\"ids\":[");
        for (std::size_t i = 0U; i < addedCount; ++i) {
            if (i > 0U) w.put(',');
            w.decimal(addedIds[i]);
        }
        w.put(']');
    }
    w.put('}');
    res.status = 201U;
    res.body_len = w.finish();
    return true;
}

} // namespace haus::api_detail
