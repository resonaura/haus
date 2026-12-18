/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Domain CRUD helpers (rooms, groups, schedules, scenes, device updates) for haus_hub_t.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/platform/entropy.h"
#include "haus/runtime/codec.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/runtime/store.hpp"
#include "haus/wire/le.hpp"

#include <array>
#include <cstdint>
#include <cstring>

namespace haus::hub_detail {

inline bool roomUpsertImpl(haus_hub_t &h, const char *roomId, const char *name) {
    if (roomId == nullptr || roomId[0] == '\0' || name == nullptr) return false;
    auto *rooms = ensureRooms(h);
    if (rooms == nullptr) return false;
    haus_hub_room_t *slot = nullptr;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ROOMS; ++i) {
        auto &r = rooms[i];
        if (r.in_use && std::strcmp(r.room_id, roomId) == 0) {
            slot = &r;
            break;
        }
        if (!r.in_use && slot == nullptr) slot = &r;
    }
    if (slot == nullptr) return false;
    slot->in_use = true;
    copyStr(slot->room_id, sizeof slot->room_id, roomId);
    copyStr(slot->name, sizeof slot->name, name);
    return !h.store.mounted ||
           haus_domain_put(&h.store, HAUS_REC_ROOM, slot->room_id,
                           reinterpret_cast<const std::uint8_t *>(slot->name), std::strlen(slot->name), false,
                           &slot->config_seq) == HAUS_STORE_OK;
}

inline bool roomDeleteImpl(haus_hub_t &h, const char *roomId) {
    if (roomId == nullptr || h.rooms == nullptr) return false;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ROOMS; ++i) {
        auto &r = h.rooms[i];
        if (r.in_use && std::strcmp(r.room_id, roomId) == 0) {
            std::memset(&r, 0, sizeof r);
            maybeFreeRooms(h);
            if (h.store.mounted) (void)haus_domain_delete(&h.store, HAUS_REC_ROOM, roomId, nullptr);
            return true;
        }
    }
    return false;
}

inline bool groupDeleteImpl(haus_hub_t &h, const char *groupId) {
    if (groupId == nullptr || h.groups == nullptr) return false;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_GROUPS; ++i) {
        auto &g = h.groups[i];
        if (g.in_use && std::strcmp(g.group_id, groupId) == 0) {
            std::memset(&g, 0, sizeof g);
            maybeFreeGroups(h);
            if (h.store.mounted) (void)haus_domain_delete(&h.store, HAUS_REC_GROUP, groupId, nullptr);
            return true;
        }
    }
    return false;
}

inline bool scheduleDeleteImpl(haus_hub_t &h, std::uint32_t schedId) {
    if (schedId == 0U || h.schedules == nullptr) return false;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_SCHEDULES; ++i) {
        auto &s = h.schedules[i];
        if (s.in_use && s.schedule_id == schedId) {
            std::memset(&s, 0, sizeof s);
            maybeFreeSchedules(h);
            (void)haus_auto_unregister_rule(&h.automations, 0x40000000U | schedId);
            if (h.store.mounted) {
                char key[24];
                makeIdKey(key, "sch:", schedId);
                (void)haus_domain_delete(&h.store, HAUS_REC_SCHEDULE, key, nullptr);
            }
            return true;
        }
    }
    return false;
}

inline bool deviceUpdateImpl(haus_hub_t &h, std::uint32_t devId, const char *name, const char *roomId) {
    const auto *dev = findDevice(h, devId);
    auto *meta = findMeta(h, devId);
    if (dev == nullptr || meta == nullptr) return false;
    if (name != nullptr && name[0] != '\0') copyStr(meta->name, sizeof meta->name, name);
    if (roomId != nullptr) copyStr(meta->room_id, sizeof meta->room_id, roomId);
    if (!h.store.mounted) return true;
    char key[24];
    makeIdKey(key, "dev:", devId);
    std::array<std::uint8_t, kDevRecBytes> enc{};
    encodeDevice(*dev, *meta, enc);
    return haus_domain_put(&h.store, HAUS_REC_DEVICE, key, enc.data(), enc.size(), false, &meta->config_seq) ==
           HAUS_STORE_OK;
}

inline bool sceneUpsertImpl(haus_hub_t &h, const haus_scene_t &sc) {
    std::array<std::uint8_t, haus::hub_codec::kMaxSceneEncoded> enc{};
    const std::size_t n = haus::hub_codec::encodeScene(sc, enc);
    if (n == 0U || !haus_auto_register_scene(&h.automations, &sc)) return false;
    if (!h.store.mounted) return true;
    char key[24];
    makeIdKey(key, "sc:", sc.scene_id);
    std::uint64_t seq = 0U;
    const bool ok = haus_domain_put(&h.store, HAUS_REC_SCENE, key, enc.data(), n, false, &seq) == HAUS_STORE_OK;
    if (ok) {
        if (auto *smeta = ensureSceneMeta(h)) {
            for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i)
                if (h.automations.scene_used[i] != 0U && h.automations.scenes[i].scene_id == sc.scene_id) {
                    smeta[i].seq = seq;
                    break;
                }
        }
    }
    return ok;
}

inline bool nameScene(haus_hub_t &hub, std::uint32_t id, const char *name) {
    auto *meta = ensureSceneMeta(hub);
    if (!meta) return false;
    for (std::size_t i = 0; i < HAUS_MAX_SCENES; ++i)
        if (hub.automations.scene_used[i] && hub.automations.scenes[i].scene_id == id) {
            const auto *label = name ? name : meta[i].name;
            if (!*label || sceneLabel(hub, id, meta[i], label)) return true;
            meta[i].name[0] = '\0';
            return false;
        }
    return false;
}

inline bool sceneDeleteImpl(haus_hub_t &h, std::uint32_t sceneId) {
    if (sceneId == 0U) return false;
    bool found = false;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
        if (h.automations.scene_used[i] != 0U && h.automations.scenes[i].scene_id == sceneId) {
            h.automations.scene_used[i] = 0U;
            std::memset(&h.automations.scenes[i], 0, sizeof h.automations.scenes[i]);
            if (h.scene_meta != nullptr) std::memset(&h.scene_meta[i], 0, sizeof h.scene_meta[i]);
            maybeFreeSceneMeta(h);
            found = true;
            break;
        }
    }
    if (!found) return false;
    if (!h.store.mounted) return true;
    char key[24];
    makeIdKey(key, "sc:", sceneId);
    if (haus_domain_delete(&h.store, HAUS_REC_SCENE, key, nullptr) != HAUS_STORE_OK) return false;
    makeIdKey(key, "label:", sceneId);
    (void)haus_domain_delete(&h.store, HAUS_REC_PREFERENCES, key, nullptr);
    return true;
}

inline bool hapStorePeerImpl(haus_hub_t &h, std::uint32_t devId, const haus_hap_peer_t &peer) {
    auto *peers = ensureHapPeers(h);
    if (peers == nullptr) return false;
    haus_hub_hap_slot_t *slot = nullptr;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
        auto &p = peers[i];
        if (p.in_use && p.device_id == devId) {
            slot = &p;
            break;
        }
        if (!p.in_use && slot == nullptr) slot = &p;
    }
    if (slot == nullptr) return false;
    slot->in_use = true;
    slot->device_id = devId;
    slot->peer = peer;
    if (!h.store.mounted) return true;
    std::array<std::uint8_t, HAUS_HAP_RECORD_MAX> buf{};
    const std::size_t n = haus_hap_peer_encode(&peer, buf.data(), buf.size());
    if (n == 0U) return false;
    char key[24];
    std::snprintf(key, sizeof key, "%lu", static_cast<unsigned long>(devId));
    const bool ok =
        haus_domain_put(&h.store, HAUS_REC_HAP_PEER, key, buf.data(), n, true, nullptr) == HAUS_STORE_OK;
    haus::crypto::zeroize(buf);
    return ok;
}

inline bool matterFabricGetOrCreateImpl(haus_hub_t &h, std::uint64_t &outFabricId, std::uint64_t &outNodeId) {
    std::array<std::uint8_t, 20> rec{};
    std::size_t rlen = 0U;
    if (h.store.mounted &&
        haus_domain_get(&h.store, HAUS_REC_MATTER_FABRIC, "primary", rec.data(), rec.size(), &rlen, nullptr) ==
            HAUS_STORE_OK &&
        rlen == rec.size() && rec[0] == 'H' && rec[1] == 'M' && rec[2] == 1U) {
        const std::span<const std::uint8_t> in(rec);
        outFabricId = haus::wire::get64(in, 4U);
        outNodeId = haus::wire::get64(in, 12U);
        if (outFabricId != 0U && outNodeId != 0U) return true;
    }
    std::array<std::uint8_t, 16> rnd{};
    if (!haus_platform_entropy(rnd.data(), rnd.size())) return false;
    const std::span<const std::uint8_t> rspan(rnd);
    outFabricId = (haus::wire::get64(rspan, 0U) & 0x7fffffffffffffffULL) | 1ULL;
    // Matter operational NodeId range: [1, 0xFFFFFFEFFFFFFFFFULL].
    outNodeId = (haus::wire::get64(rspan, 8U) & 0x0000ffffffffffffULL) | 1ULL;
    rec[0] = 'H';
    rec[1] = 'M';
    rec[2] = 1U;
    rec[3] = 0U;
    haus::wire::put64(rec, 4U, outFabricId);
    haus::wire::put64(rec, 12U, outNodeId);
    if (!h.store.mounted) return true;
    return haus_domain_put(&h.store, HAUS_REC_MATTER_FABRIC, "primary", rec.data(), rec.size(), true, nullptr) ==
           HAUS_STORE_OK;
}

} // namespace haus::hub_detail
