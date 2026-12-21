/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Domain CRUD helpers (rooms, groups, schedules, scenes, device updates) for haus_hub_t.
 */

#pragma once

#include "haus/automation.hpp"
#include "haus/crypto/secure.hpp"
#include "haus/platform/entropy.h"
#include "haus/runtime/codec.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/runtime/rules.hpp"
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
    auto next = *slot;
    next.in_use = true;
    copyStr(next.room_id, sizeof next.room_id, roomId);
    copyStr(next.name, sizeof next.name, name);
    if (h.store.mounted &&
        haus_domain_put(&h.store, HAUS_REC_ROOM, next.room_id,
                        reinterpret_cast<const std::uint8_t *>(next.name), std::strlen(next.name), false,
                        &next.config_seq) != HAUS_STORE_OK) {
        maybeFreeRooms(h);
        return false;
    }
    *slot = next;
    return true;
}

inline bool deviceUpdateImpl(haus_hub_t &, std::uint32_t, const char *, const char *);

inline bool roomDeleteImpl(haus_hub_t &h, const char *roomId) {
    if (roomId == nullptr || h.rooms == nullptr) return false;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ROOMS; ++i) {
        auto &r = h.rooms[i];
        if (r.in_use && std::strcmp(r.room_id, roomId) == 0) {
            // As on the original Hub, detach first. A failed write leaves the room present
            // and the already committed moves visible, never a dangling room reference.
            for (const auto *m : h.device_meta)
                if (m && m->in_use && !std::strcmp(m->room_id, roomId) &&
                    !deviceUpdateImpl(h, m->device_id, nullptr, "")) return false;
            if (h.store.mounted && haus_domain_delete(&h.store, HAUS_REC_ROOM, roomId, nullptr) != HAUS_STORE_OK)
                return false;
            std::memset(&r, 0, sizeof r);
            maybeFreeRooms(h);
            return true;
        }
    }
    return false;
}

inline bool upsertGroupImpl(haus_hub_t &h, const haus_hub_group_t &grp) {
    if (grp.group_id[0] == '\0' || grp.member_count > HAUS_HUB_GROUP_MAX_MEMBERS ||
        std::memchr(grp.group_id, '\0', sizeof grp.group_id) == nullptr) return false;
    auto *groups = ensureGroups(h);
    if (groups == nullptr) return false;
    haus_hub_group_t *slot = nullptr;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_GROUPS; ++i) {
        auto &g = groups[i];
        if (g.in_use && std::strcmp(g.group_id, grp.group_id) == 0) {
            slot = &g;
            break;
        }
        if (!g.in_use && slot == nullptr) slot = &g;
    }
    if (slot == nullptr) return false;
    auto next = grp;
    next.in_use = true;
    if (h.store.mounted) {
        std::array<std::uint8_t, 36U + HAUS_HUB_GROUP_MAX_MEMBERS * 4U> buf{};
        buf[0] = 'H';
        buf[1] = 'G';
        buf[2] = 1U;
        buf[3] = next.member_count;
        std::memcpy(buf.data() + 4U, next.name, HAUS_HUB_NAME_MAX);
        for (std::uint8_t i = 0U; i < next.member_count; ++i)
            wire::put32(buf, 36U + i * 4U, next.member_ids[i]);
        if (haus_domain_put(&h.store, HAUS_REC_GROUP, next.group_id, buf.data(),
                            36U + static_cast<std::size_t>(next.member_count) * 4U, false,
                            &next.config_seq) != HAUS_STORE_OK) {
            maybeFreeGroups(h);
            return false;
        }
    }
    *slot = next;
    return true;
}

inline bool persistSchedule(haus_hub_t &h, haus_hub_schedule_t &sc) {
    if (!h.store.mounted) return true;
    std::array<std::uint8_t, 52> buf{};
    buf[0] = 'H';
    buf[1] = 'T';
    buf[2] = 1U;
    buf[3] = sc.enabled;
    wire::put32(buf, 4U, sc.schedule_id);
    buf[8] = sc.hour;
    buf[9] = sc.minute;
    buf[10] = sc.weekdays_mask;
    wire::put32(buf, 12U, sc.endpoint_id);
    wire::put16(buf, 16U, sc.command_id);
    wire::put32(buf, 18U, static_cast<std::uint32_t>(sc.arg_i32));
    std::memcpy(buf.data() + 22U, sc.name, 30U);
    char key[24];
    makeIdKey(key, "sch:", sc.schedule_id);
    return haus_domain_put(&h.store, HAUS_REC_SCHEDULE, key, buf.data(), buf.size(), false, &sc.config_seq) ==
           HAUS_STORE_OK;
}

inline bool upsertScheduleImpl(haus_hub_t &h, const haus_hub_schedule_t &sc) {
    if (sc.schedule_id == 0U || (sc.schedule_id & kScheduleRuleBit) || sc.hour > 23U || sc.minute > 59U || sc.endpoint_id == 0U) return false;
    auto *scheds = ensureSchedules(h);
    if (scheds == nullptr) return false;
    haus_hub_schedule_t *slot = nullptr;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_SCHEDULES; ++i) {
        auto &s = scheds[i];
        if (s.in_use && s.schedule_id == sc.schedule_id) {
            slot = &s;
            break;
        }
        if (!s.in_use && slot == nullptr) slot = &s;
    }
    if (slot == nullptr) return false;
    auto next = sc;
    next.in_use = true;
    haus_rule_t rule{};
    makeScheduleRule(next, rule);
    if (!haus::automation::registerRule(h.automations, rule, [&]() { return persistSchedule(h, next); })) {
        maybeFreeSchedules(h);
        return false;
    }
    *slot = next;
    h.auto_index_dirty = true;
    return true;
}

inline bool groupDeleteImpl(haus_hub_t &h, const char *groupId) {
    if (groupId == nullptr || h.groups == nullptr) return false;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_GROUPS; ++i) {
        auto &g = h.groups[i];
        if (g.in_use && std::strcmp(g.group_id, groupId) == 0) {
            if (h.store.mounted && haus_domain_delete(&h.store, HAUS_REC_GROUP, groupId, nullptr) != HAUS_STORE_OK)
                return false;
            std::memset(&g, 0, sizeof g);
            maybeFreeGroups(h);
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
            if (h.store.mounted) {
                char key[24];
                makeIdKey(key, "sch:", schedId);
                if (haus_domain_delete(&h.store, HAUS_REC_SCHEDULE, key, nullptr) != HAUS_STORE_OK) return false;
            }
            std::memset(&s, 0, sizeof s);
            maybeFreeSchedules(h);
            (void)haus_auto_unregister_rule(&h.automations, kScheduleRuleBit | schedId);
            h.auto_index_dirty = true;
            return true;
        }
    }
    return false;
}

inline bool deviceUpdateImpl(haus_hub_t &h, std::uint32_t devId, const char *name, const char *roomId) {
    const auto *dev = findDevice(h, devId);
    auto *meta = findMeta(h, devId);
    if (dev == nullptr || meta == nullptr) return false;
    auto next = *meta;
    if (name != nullptr && name[0] != '\0') copyStr(next.name, sizeof next.name, name);
    if (roomId != nullptr) copyStr(next.room_id, sizeof next.room_id, roomId);
    if (h.store.mounted) {
        char key[24];
        makeIdKey(key, "dev:", devId);
        std::array<std::uint8_t, kDevRecBytes> enc{};
        encodeDevice(*dev, next, enc);
        if (haus_domain_put(&h.store, HAUS_REC_DEVICE, key, enc.data(), enc.size(), false, &next.config_seq) !=
            HAUS_STORE_OK) return false;
    }
    *meta = next;
    return true;
}

inline bool sceneUpsertImpl(haus_hub_t &h, const haus_scene_t &sc) {
    std::array<std::uint8_t, haus::hub_codec::kMaxSceneEncoded> enc{};
    const std::size_t n = haus::hub_codec::encodeScene(sc, enc);
    if (n == 0U) return false;
    char key[24];
    makeIdKey(key, "sc:", sc.scene_id);
    return haus::automation::registerScene(h.automations, sc, [&](std::uint32_t index) {
        if (!h.store.mounted) return true;
        auto *meta = ensureSceneMeta(h);
        if (meta == nullptr) return false;
        if (haus_domain_put(&h.store, HAUS_REC_SCENE, key, enc.data(), n, false, &meta[index].seq) ==
            HAUS_STORE_OK) return true;
        maybeFreeSceneMeta(h);
        return false;
    });
}

inline bool nameScene(haus_hub_t &hub, std::uint32_t id, const char *name) {
    auto *meta = ensureSceneMeta(hub);
    if (!meta) return false;
    for (std::size_t i = 0; i < HAUS_MAX_SCENES; ++i)
        if (hub.automations.scene_used[i] && hub.automations.scenes[i].scene_id == id) {
            const auto *label = name ? name : meta[i].name;
            if (!*label || recordLabel(hub, id, meta[i], label)) return true;
            meta[i].name[0] = '\0';
            return false;
        }
    return false;
}

inline bool sceneDeleteImpl(haus_hub_t &h, std::uint32_t sceneId) {
    if (sceneId == 0U) return false;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
        if (h.automations.scene_used[i] != 0U && h.automations.scenes[i].scene_id == sceneId) {
            char key[24];
            if (h.store.mounted) {
                makeIdKey(key, "sc:", sceneId);
                if (haus_domain_delete(&h.store, HAUS_REC_SCENE, key, nullptr) != HAUS_STORE_OK) return false;
                makeIdKey(key, "label:", sceneId);
                (void)haus_domain_delete(&h.store, HAUS_REC_PREFERENCES, key, nullptr);
            }
            h.automations.scene_used[i] = 0U;
            std::memset(&h.automations.scenes[i], 0, sizeof h.automations.scenes[i]);
            if (h.scene_meta != nullptr) std::memset(&h.scene_meta[i], 0, sizeof h.scene_meta[i]);
            maybeFreeSceneMeta(h);
            return true;
        }
    }
    return false;
}

inline bool hapStorePeerImpl(haus_hub_t &h, std::uint32_t devId, const haus_hap_peer_t &peer) {
    auto *peers = ensureHapPeers(h);
    if (peers == nullptr) return false;
    haus_hub_hap_slot_t *slot = nullptr;
    const std::size_t pidLen = boundedLen(peer.id, sizeof peer.id);
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
        auto &p = peers[i];
        if (p.in_use && ((pidLen > 0U && std::strcmp(p.peer.id, peer.id) == 0) || p.device_id == devId)) {
            slot = &p;
            break;
        }
        if (!p.in_use && slot == nullptr) slot = &p;
    }
    if (slot == nullptr) return false;
    if (h.store.mounted) {
        std::array<std::uint8_t, HAUS_HAP_RECORD_MAX> buf{};
        const std::size_t n = haus_hap_peer_encode(&peer, buf.data(), buf.size());
        char key[32]{};
        if (pidLen > 0U) std::snprintf(key, sizeof key, "p:%.24s", peer.id);
        else std::snprintf(key, sizeof key, "%lu", static_cast<unsigned long>(devId));
        const bool ok = n && haus_domain_put(&h.store, HAUS_REC_HAP_PEER, key, buf.data(), n, true, nullptr) == HAUS_STORE_OK;
        haus::crypto::zeroize(buf);
        if (!ok) return false;
        if (pidLen > 0U) {
            char legKey[24]{};
            std::snprintf(legKey, sizeof legKey, "%lu", static_cast<unsigned long>(devId));
            (void)haus_domain_delete(&h.store, HAUS_REC_HAP_PEER, legKey, nullptr);
        }
    }
    slot->in_use = true;
    slot->device_id = devId;
    slot->peer = peer;
    if (const auto *d = findDevice(h, devId)) slot->addr = d->addr;
    if (slot->backoff_ms == 0U) slot->backoff_ms = 2000U;
    return true;
}

inline bool matterFabricGetOrCreateImpl(haus_hub_t &h, std::uint64_t &outFabricId, std::uint64_t &outNodeId) {
    std::array<std::uint8_t, 28> rec{};
    std::size_t rlen = 0U;
    const auto read = h.store.mounted ?
        haus_domain_get(&h.store, HAUS_REC_MATTER_FABRIC, "primary", rec.data(), rec.size(), &rlen, nullptr) :
        HAUS_STORE_ERR_NOT_FOUND;
    if (read == HAUS_STORE_OK &&
        (rlen == 20U || rlen == 28U) && rec[0] == 'H' && rec[1] == 'M' && rec[2] == 1U) {
        const std::span<const std::uint8_t> in(rec.data(), rlen);
        outFabricId = haus::wire::get64(in, 4U);
        outNodeId = haus::wire::get64(in, 12U);
        if (outFabricId != 0U && outNodeId != 0U) return true;
    }
    if (read != HAUS_STORE_ERR_NOT_FOUND) return false;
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
    haus::wire::put64(rec, 20U, 2ULL);
    if (!h.store.mounted) return true;
    return haus_domain_put(&h.store, HAUS_REC_MATTER_FABRIC, "primary", rec.data(), rec.size(), true, nullptr) ==
           HAUS_STORE_OK;
}

inline bool matterAllocNodeIdImpl(haus_hub_t &h, std::uint64_t &outNodeId) {
    std::uint64_t fabricId = 0U, ctrlId = 0U;
    if (!matterFabricGetOrCreateImpl(h, fabricId, ctrlId)) return false;
    std::array<std::uint8_t, 28> rec{};
    std::size_t rlen = 0U;
    std::uint64_t nextId = 2ULL;
    if (h.store.mounted &&
        haus_domain_get(&h.store, HAUS_REC_MATTER_FABRIC, "primary", rec.data(), rec.size(), &rlen, nullptr) ==
            HAUS_STORE_OK &&
        rlen == 28U) {
        nextId = haus::wire::get64(std::span<const std::uint8_t>(rec), 20U);
        if (nextId < 2ULL) nextId = 2ULL;
    }
    for (const auto *m : h.device_meta) {
        if (m != nullptr && m->in_use && m->matter_node_id >= nextId) nextId = m->matter_node_id + 1ULL;
    }
    if (nextId == ctrlId) ++nextId;
    outNodeId = nextId;
    rec[0] = 'H';
    rec[1] = 'M';
    rec[2] = 1U;
    rec[3] = 0U;
    haus::wire::put64(rec, 4U, fabricId);
    haus::wire::put64(rec, 12U, ctrlId);
    haus::wire::put64(rec, 20U, nextId + 1ULL);
    if (h.store.mounted &&
        haus_domain_put(&h.store, HAUS_REC_MATTER_FABRIC, "primary", rec.data(), rec.size(), true, nullptr) !=
            HAUS_STORE_OK)
        return false;
    return true;
}

} // namespace haus::hub_detail
