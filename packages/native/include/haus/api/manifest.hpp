/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Canonical `haus.capabilities.v1` manifest writer for embedded Haus Hubs (Wave 1 §8.2).
 * Produces the exact schema and SHA-256 `revision` verified by TypeScript
 * `parseCapabilityManifest()` (`packages/core/src/capabilities/parse.ts`), reporting only
 * actually wired runtime capabilities and authenticated cluster delegation providers.
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/caps.h"
#include "haus/crypto/sha256.h"
#include "haus/runtime/proto/esphome.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline const char *findClusterProvider(const haus_hub_t &hub, std::uint16_t cap) {
    if (hub.cluster == nullptr || cap >= HAUS_CAP_MASK_BYTES * 8U) return nullptr;
    for (const auto &p : hub.cluster->peers) {
        if (p.in_use && p.healthy && (p.cap_mask[cap >> 3U] & static_cast<std::uint8_t>(1U << (cap & 7U))) != 0U)
            return p.node_id;
    }
    return nullptr;
}

/** Writes one canonical capability entry with keys sorted alphabetically (`id`, `provider`, `reason`, `state`). */
HAUS_API_NOINLINE inline void writeCapEntry(wire::Text &w, bool &first, const char *id, const char *state,
                                            const char *reason = nullptr, const char *clusterProviderId = nullptr) {
    if (!first) w.put(',');
    first = false;
    w.put('{');
    bool f = true;
    kvStr(w, f, "id", id);
    if (clusterProviderId != nullptr && clusterProviderId[0] != '\0') {
        w.text(",\"provider\":{\"id\":");
        json::string(w, clusterProviderId);
        w.text(",\"kind\":\"cluster\"}");
    }
    if (reason != nullptr && reason[0] != '\0') kvStr(w, f, "reason", reason);
    kvStr(w, f, "state", state);
    w.put('}');
}

inline void writeCanonicalCapsAndLimits(const haus_hub_t &hub, wire::Text &capsOut, wire::Text &limitsOut) {
    const bool hasStore = hub.store.mounted;
    const bool hasJournal = hub.journal.mounted;
    const bool hasBle = (hub.caps.radio_flags & HAUS_CAP_RADIO_BLE) != 0U;
    const bool hasZigbee = (hub.caps.radio_flags & HAUS_CAP_RADIO_ZIGBEE) != 0U;
    const bool hasThread = (hub.caps.radio_flags & HAUS_CAP_RADIO_THREAD) != 0U;
    const bool matterReady = hub.matter.is_ready != nullptr && hub.matter.is_ready(hub.matter.ctx);
    const char *camPeer = nullptr; // This target cannot proxy a peer camera stream.
    const char *storagePeer =
        (hub.cluster != nullptr && hub.cluster->storage_provider_id[0] != '\0') ? hub.cluster->storage_provider_id
                                                                                : nullptr;
    const char *storeState = hasStore ? "available" : "unavailable";
    const char *storeReason = hasStore ? nullptr : "storage_unmounted";
    const char *camState = camPeer != nullptr ? "delegated" : "unsupported";
    const char *camReason = camPeer != nullptr ? nullptr : "hardware_policy";
    const bool hasIr = hub_detail::hasFoxyIrNode(hub);
    const char *irState = hasIr ? "available" : "unavailable";
    const char *irReason = hasIr ? nullptr : "no_ir_node";

    struct CapRow {
        const char *id;
        const char *state;
        const char *reason;
        const char *provider;
    };
    const CapRow rows[] = {
        {"hub.core", "available", nullptr, nullptr},
        {"hub.storage", storeState, storeReason, nullptr},
        {"hub.history", hasJournal ? "available" : "unavailable", hasJournal ? nullptr : "journal_unmounted", nullptr},
        {"hub.backup", "unavailable", "no_export_endpoint", nullptr},
        {"hub.cluster", "available", nullptr, nullptr},
        {"hub.cluster.storageProvider", storagePeer != nullptr ? "delegated" : "unsupported",
         storagePeer != nullptr ? nullptr : "hardware_policy", storagePeer},
        {"hub.live", "available", nullptr, nullptr},
        {"hub.preferences", storeState, nullptr, nullptr},
        {"home.rooms", storeState, nullptr, nullptr},
        {"home.groups", storeState, nullptr, nullptr},
        {"home.scenes", storeState, nullptr, nullptr},
        {"automation.execute", "available", nullptr, nullptr},
        {"automation.schedule", "available", nullptr, nullptr},
        {"device.discovery", "unavailable", "manual_admission_only", nullptr},
        {"device.commissioning", "available", nullptr, nullptr},
        {"protocol.matter.controller", matterReady ? "available" : hub.matter.is_ready ? "unavailable" : "not-compiled",
         matterReady ? nullptr : hub.matter.is_ready ? "matter_not_initialized" : "controller_not_linked", nullptr},
        {"protocol.homekit.ip", hub.hap_id_ready ? "available" : "unavailable", nullptr, nullptr},
        {"protocol.homekit.ble", hasBle ? "available" : "hardware-missing", hasBle ? nullptr : "no_bluetooth_radio",
         nullptr},
        {"protocol.zigbee", hasZigbee ? "available" : "hardware-missing", hasZigbee ? nullptr : "no_zigbee_radio",
         nullptr},
        {"protocol.thread", hasThread ? "available" : "hardware-missing", hasThread ? nullptr : "no_thread_radio",
         nullptr},
        {"protocol.mqtt.client", hub.mqtt_cfg.configured ? "available" : "unconfigured", nullptr, nullptr},
        {"integration.esphome", "available", nullptr, nullptr},
        {"integration.native", "available", nullptr, nullptr},
        {"radio.wifi", "available", nullptr, nullptr},
        {"radio.bluetooth", hasBle ? "available" : "hardware-missing", hasBle ? nullptr : "no_bluetooth_radio",
         nullptr},
        {"remote.ir.receive", irState, irReason, nullptr},
        {"remote.ir.transmit", irState, irReason, nullptr},
        {"remote.ir.learn", irState, irReason, nullptr},
        {"camera.discovery", camState, camReason, camPeer},
        {"camera.live", camState, camReason, camPeer},
        {"camera.nvr", camState, camReason, camPeer},
        {"system.ota", "unavailable", "no_update_endpoint", nullptr},
        {"system.diagnostics", "available", nullptr, nullptr},
        {"security.clientPairing", "available", nullptr, nullptr},
        {"security.pqPairing", "available", nullptr, nullptr},
    };
    capsOut.put('[');
    bool first = true;
    for (const auto &r : rows) writeCapEntry(capsOut, first, r.id, r.state, r.reason, r.provider);
    capsOut.put(']');

    // Limits keys sorted alphabetically to match canonical() in TypeScript manifestRevision().
    limitsOut.put('{');
    bool lf = true;
    kvU64(limitsOut, lf, "maxDevices", HAUS_LOCAL_MAX_DEVICES);
    kvU64(limitsOut, lf, "maxRules", HAUS_MAX_RULES);
    kvU64(limitsOut, lf, "maxScenes", HAUS_MAX_SCENES);
    kvU64(limitsOut, lf, "maxSessions", HAUS_AUTH_MAX_SESSIONS);
    limitsOut.put('}');
}

inline void writeCapabilitiesManifest(const haus_hub_t &hub, const haus_api_request_t &req, haus_api_response_t &res) {
    // Format capabilities directly into res.body and stream SHA-256 over canonical parts
    // (0 B extra heap vs 6,912 B previously; byte-for-byte identical JSON and revision hash).
    char limBuf[160]{};
    wire::Text capsW{std::span<char>(res.body, sizeof res.body)};
    wire::Text limW{std::span<char>(limBuf, sizeof limBuf)};
    writeCanonicalCapsAndLimits(hub, capsW, limW);
    const std::size_t capsLen = capsW.finish();
    const std::size_t limLen = limW.finish();

    // Exact canonical payload matching manifestRevision(capabilities, limits):
    // {"capabilities":[...],"limits":{...},"schemaVersion":1}
    haus_sha256_ctx_t sha{};
    haus_sha256_init(&sha);
    auto hashStr = [&sha](std::string_view s) {
        haus_sha256_update(&sha, reinterpret_cast<const std::uint8_t *>(s.data()), s.size());
    };
    hashStr("{\"capabilities\":");
    hashStr(std::string_view(res.body, capsLen));
    hashStr(",\"limits\":");
    hashStr(std::string_view(limBuf, limLen));
    hashStr(",\"schemaVersion\":1}");
    std::uint8_t digest[HAUS_SHA256_BYTES]{};
    haus_sha256_final(&sha, digest);

    static constexpr char kHex[] = "0123456789abcdef";
    char rev[33]{};
    for (std::size_t i = 0U; i < 16U; ++i) {
        rev[i * 2U] = kHex[digest[i] >> 4U];
        rev[i * 2U + 1U] = kHex[digest[i] & 0x0fU];
    }
    rev[32] = '\0';

    std::snprintf(res.etag, sizeof res.etag, "\"%s\"", rev);
    if (req.if_none_match != nullptr && std::strcmp(req.if_none_match, res.etag) == 0) {
        res.status = 304U;
        res.body_len = 0U;
        res.body[0] = '\0';
        return;
    }

    const bool isMini = hub.caps.product != nullptr && std::strcmp(hub.caps.product, "mini") == 0;
    char prefix[384]{};
    wire::Text pw{std::span<char>(prefix, sizeof prefix)};
    pw.text("{\"schema\":\"haus.capabilities.v1\",\"schemaVersion\":1,\"revision\":");
    json::string(pw, rev);
    pw.text(",\"hub\":{");
    bool hf = true;
    kvStr(pw, hf, "hubId", hub.auth.identity.hub_id);
    kvStr(pw, hf, "productModel", isMini ? "Haus Mini" : "Haus Nano");
    kvStr(pw, hf, "hardwareRevision", hub.caps.chip != nullptr ? hub.caps.chip : "esp32");
    kvStr(pw, hf, "firmwareVersion", "0.1.0-nano");
    kvU64(pw, hf, "apiVersion", 1U);
    pw.text(",\"protocols\":{\"live\":1,\"pairing\":1,\"sync\":1}},\"capabilities\":");
    const std::size_t prefixLen = pw.finish();

    static constexpr std::string_view kLimKey = ",\"limits\":";
    const std::size_t total = prefixLen + capsLen + kLimKey.size() + limLen + 1U;
    if (total >= sizeof res.body) {
        writeError(res, 503U, "manifest_overflow");
        return;
    }
    std::memmove(res.body + prefixLen, res.body, capsLen);
    std::memcpy(res.body, prefix, prefixLen);
    std::size_t off = prefixLen + capsLen;
    std::memcpy(res.body + off, kLimKey.data(), kLimKey.size());
    off += kLimKey.size();
    std::memcpy(res.body + off, limBuf, limLen);
    off += limLen;
    res.body[off++] = '}';
    res.body[off] = '\0';
    res.status = 200U;
    res.body_len = off;
}

} // namespace haus::api_detail
