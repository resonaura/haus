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
    if (cap >= HAUS_CAP_MASK_BYTES * 8U) return nullptr;
    for (const auto &p : hub.cluster.peers) {
        if (p.in_use && p.healthy && (p.cap_mask[cap >> 3U] & static_cast<std::uint8_t>(1U << (cap & 7U))) != 0U)
            return p.node_id;
    }
    return nullptr;
}

/** Writes one canonical capability entry with keys sorted alphabetically (`id`, `provider`, `reason`, `state`). */
inline void writeCapEntry(wire::Text &w, bool &first, std::string_view id, std::string_view state,
                          std::string_view reason = {}, std::string_view clusterProviderId = {}) {
    if (!first) w.put(',');
    first = false;
    w.put('{');
    bool f = true;
    kvStr(w, f, "id", id);
    if (!clusterProviderId.empty()) {
        w.text(",\"provider\":{\"id\":");
        json::string(w, clusterProviderId);
        w.text(",\"kind\":\"cluster\"}");
    }
    if (!reason.empty()) kvStr(w, f, "reason", reason);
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
    const char *camPeer = findClusterProvider(hub, HAUS_CAP_CAMERA_LIVE);
    const char *storagePeer =
        hub.cluster.storage_provider_id[0] != '\0' ? hub.cluster.storage_provider_id : nullptr;

    capsOut.put('[');
    bool first = true;
    writeCapEntry(capsOut, first, "hub.core", "available");
    writeCapEntry(capsOut, first, "hub.storage", hasStore ? "available" : "unavailable",
                  hasStore ? "" : "storage_unmounted");
    writeCapEntry(capsOut, first, "hub.history", hasJournal ? "available" : "unavailable",
                  hasJournal ? "" : "journal_unmounted");
    writeCapEntry(capsOut, first, "hub.backup", hasStore ? "available" : "unavailable",
                  hasStore ? "" : "storage_unmounted");
    writeCapEntry(capsOut, first, "hub.cluster", "available");
    if (storagePeer != nullptr)
        writeCapEntry(capsOut, first, "hub.cluster.storageProvider", "delegated", "", storagePeer);
    else
        writeCapEntry(capsOut, first, "hub.cluster.storageProvider", "unsupported", "hardware_policy");
    writeCapEntry(capsOut, first, "hub.live", "available");
    writeCapEntry(capsOut, first, "hub.preferences", hasStore ? "available" : "unavailable");
    writeCapEntry(capsOut, first, "home.rooms", hasStore ? "available" : "unavailable");
    writeCapEntry(capsOut, first, "home.groups", hasStore ? "available" : "unavailable");
    writeCapEntry(capsOut, first, "home.scenes", hasStore ? "available" : "unavailable");
    writeCapEntry(capsOut, first, "automation.execute", "available");
    writeCapEntry(capsOut, first, "automation.schedule", "available");
    writeCapEntry(capsOut, first, "device.discovery", "available");
    writeCapEntry(capsOut, first, "device.commissioning", "available");
    writeCapEntry(capsOut, first, "protocol.matter.controller", matterReady ? "available" : "unavailable",
                  matterReady ? "" : "matter_not_initialized");
    writeCapEntry(capsOut, first, "protocol.homekit.ip", hub.hap_id_ready ? "available" : "unavailable");
    writeCapEntry(capsOut, first, "protocol.homekit.ble", hasBle ? "available" : "hardware-missing",
                  hasBle ? "" : "no_bluetooth_radio");
    writeCapEntry(capsOut, first, "protocol.zigbee", hasZigbee ? "available" : "hardware-missing",
                  hasZigbee ? "" : "no_zigbee_radio");
    writeCapEntry(capsOut, first, "protocol.thread", hasThread ? "available" : "hardware-missing",
                  hasThread ? "" : "no_thread_radio");
    writeCapEntry(capsOut, first, "protocol.mqtt.client", hub.mqtt_cfg.configured ? "available" : "unconfigured");
    writeCapEntry(capsOut, first, "integration.esphome", "available");
    writeCapEntry(capsOut, first, "integration.native", "available");
    writeCapEntry(capsOut, first, "radio.wifi", "available");
    writeCapEntry(capsOut, first, "radio.bluetooth", hasBle ? "available" : "hardware-missing",
                  hasBle ? "" : "no_bluetooth_radio");
    if (camPeer != nullptr) {
        writeCapEntry(capsOut, first, "camera.discovery", "delegated", "", camPeer);
        writeCapEntry(capsOut, first, "camera.live", "delegated", "", camPeer);
        writeCapEntry(capsOut, first, "camera.nvr", "delegated", "", camPeer);
    } else {
        writeCapEntry(capsOut, first, "camera.discovery", "unsupported", "hardware_policy");
        writeCapEntry(capsOut, first, "camera.live", "unsupported", "hardware_policy");
        writeCapEntry(capsOut, first, "camera.nvr", "unsupported", "hardware_policy");
    }
    writeCapEntry(capsOut, first, "system.ota", "available");
    writeCapEntry(capsOut, first, "system.diagnostics", "available");
    writeCapEntry(capsOut, first, "security.clientPairing", "available");
    writeCapEntry(capsOut, first, "security.pqPairing", "not-compiled", "classical_pairing_only");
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
    // Heap-allocate scratch buffers to stay safe on ESP32 8 KB task stack.
    constexpr std::size_t kCapBuf = 3072U;
    constexpr std::size_t kLimBuf = 256U;
    constexpr std::size_t kCanBuf = 3584U;
    auto *capsMem = static_cast<char *>(std::calloc(1U, kCapBuf));
    auto *limMem = static_cast<char *>(std::calloc(1U, kLimBuf));
    auto *canMem = static_cast<char *>(std::calloc(1U, kCanBuf));
    if (capsMem == nullptr || limMem == nullptr || canMem == nullptr) {
        std::free(capsMem);
        std::free(limMem);
        std::free(canMem);
        writeError(res, 503U, "out_of_memory");
        return;
    }

    wire::Text capsW{std::span<char>(capsMem, kCapBuf)};
    wire::Text limW{std::span<char>(limMem, kLimBuf)};
    writeCanonicalCapsAndLimits(hub, capsW, limW);
    const std::size_t capsLen = capsW.finish();
    const std::size_t limLen = limW.finish();

    // Exact canonical payload matching manifestRevision(capabilities, limits):
    // {"capabilities":[...],"limits":{...},"schemaVersion":1}
    wire::Text canW{std::span<char>(canMem, kCanBuf)};
    canW.text("{\"capabilities\":");
    canW.text(std::string_view(capsMem, capsLen));
    canW.text(",\"limits\":");
    canW.text(std::string_view(limMem, limLen));
    canW.text(",\"schemaVersion\":1}");
    const std::size_t canLen = canW.finish();

    std::uint8_t digest[HAUS_SHA256_BYTES]{};
    haus_sha256(reinterpret_cast<const std::uint8_t *>(canMem), canLen, digest);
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
        std::free(capsMem);
        std::free(limMem);
        std::free(canMem);
        return;
    }

    const bool isMini = hub.caps.product != nullptr && std::strcmp(hub.caps.product, "mini") == 0;
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    w.text("{\"schema\":\"haus.capabilities.v1\",\"schemaVersion\":1,\"revision\":");
    json::string(w, rev);
    w.text(",\"hub\":{");
    bool hf = true;
    kvStr(w, hf, "hubId", hub.auth.identity.hub_id);
    kvStr(w, hf, "productModel", isMini ? "Haus Mini" : "Haus Nano");
    kvStr(w, hf, "hardwareRevision", hub.caps.chip != nullptr ? hub.caps.chip : "esp32");
    kvStr(w, hf, "firmwareVersion", "0.1.0-nano");
    kvU64(w, hf, "apiVersion", 1U);
    w.text(",\"protocols\":{\"live\":1,\"pairing\":1,\"sync\":1}},\"capabilities\":");
    w.text(std::string_view(capsMem, capsLen));
    w.text(",\"limits\":");
    w.text(std::string_view(limMem, limLen));
    w.put('}');
    res.status = 200U;
    res.body_len = w.finish();

    std::free(capsMem);
    std::free(limMem);
    std::free(canMem);
}

} // namespace haus::api_detail
