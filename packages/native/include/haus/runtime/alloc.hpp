/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Lazy resident-state allocators and zeroizing release helpers for haus_hub_t (Wave 2C §7).
 * Keeps idle and non-MQTT/standalone embedded footprints compact without reducing any capacity
 * limit or adding flash I/O to hot command/automation paths.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/runtime/hub.hpp"

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <span>

namespace haus::hub_detail {

inline void maybeFreeAutoIndex(haus_hub_t &h) {
    if (h.auto_index != nullptr && h.automations.trig_used == 0U) {
        std::free(h.auto_index);
        h.auto_index = nullptr;
        h.auto_index_dirty = false;
    }
}

inline haus_hub_device_meta_t *findMeta(haus_hub_t &h, std::uint32_t id) {
    for (auto *m : h.device_meta)
        if (m != nullptr && m->in_use && m->device_id == id) return m;
    return nullptr;
}

inline const haus_hub_device_meta_t *findMetaConst(const haus_hub_t &h, std::uint32_t id) {
    for (const auto *m : h.device_meta)
        if (m != nullptr && m->in_use && m->device_id == id) return m;
    return nullptr;
}

inline haus_hub_device_meta_t *allocMeta(haus_hub_t &h, std::uint32_t id) {
    if (auto *existing = findMeta(h, id)) return existing;
    for (auto *&slot : h.device_meta) {
        if (slot == nullptr) {
            slot = static_cast<haus_hub_device_meta_t *>(std::calloc(1U, sizeof(haus_hub_device_meta_t)));
            if (slot == nullptr) return nullptr;
            slot->in_use = true;
            slot->device_id = id;
            return slot;
        }
        if (!slot->in_use) {
            if (slot->mqtt_topics != nullptr) {
                std::free(slot->mqtt_topics);
                slot->mqtt_topics = nullptr;
            }
            if (slot->hap_bindings != nullptr) {
                std::free(slot->hap_bindings);
                slot->hap_bindings = nullptr;
            }
            if (slot->esphome_binding != nullptr) {
                std::free(slot->esphome_binding);
                slot->esphome_binding = nullptr;
            }
            std::memset(slot, 0, sizeof *slot);
            slot->in_use = true;
            slot->device_id = id;
            return slot;
        }
    }
    return nullptr;
}

inline void freeMetaSlot(haus_hub_device_meta_t *&slot) {
    if (slot == nullptr) return;
    if (slot->mqtt_topics != nullptr) {
        std::free(slot->mqtt_topics);
        slot->mqtt_topics = nullptr;
    }
    if (slot->hap_bindings != nullptr) {
        std::free(slot->hap_bindings);
        slot->hap_bindings = nullptr;
    }
    if (slot->esphome_binding != nullptr) {
        std::free(slot->esphome_binding);
        slot->esphome_binding = nullptr;
    }
    std::free(slot);
    slot = nullptr;
}

inline haus_local_device_t *findDevice(haus_hub_t &h, std::uint32_t id) {
    for (auto &d : h.devices.slots)
        if (d.in_use != 0U && d.device_id == id) return &d;
    return nullptr;
}

inline void freeMetaById(haus_hub_t &h, std::uint32_t id) {
    for (auto *&slot : h.device_meta) {
        if (slot != nullptr && slot->in_use && slot->device_id == id) {
            freeMetaSlot(slot);
            return;
        }
    }
}

inline bool setMqttTopics(haus_hub_device_meta_t &m, const char *cmd, const char *state, const char *avail = nullptr,
                          const char *lvlCmd = nullptr, const char *lvlState = nullptr, std::uint32_t capMask = 0U) {
    const bool any = (cmd && cmd[0]) || (state && state[0]) || (avail && avail[0]) || (lvlCmd && lvlCmd[0]) ||
                     (lvlState && lvlState[0]);
    if (!any) {
        if (m.mqtt_topics != nullptr) { std::free(m.mqtt_topics); m.mqtt_topics = nullptr; }
        return true;
    }
    if (m.mqtt_topics == nullptr) {
        m.mqtt_topics = static_cast<haus_hub_mqtt_topics_t *>(std::calloc(1U, sizeof(haus_hub_mqtt_topics_t)));
        if (m.mqtt_topics == nullptr) return false;
    }
    copyStr(m.mqtt_topics->cmd_topic, sizeof m.mqtt_topics->cmd_topic, cmd);
    copyStr(m.mqtt_topics->state_topic, sizeof m.mqtt_topics->state_topic, state);
    copyStr(m.mqtt_topics->avail_topic, sizeof m.mqtt_topics->avail_topic, avail);
    copyStr(m.mqtt_topics->level_cmd_topic, sizeof m.mqtt_topics->level_cmd_topic, lvlCmd);
    copyStr(m.mqtt_topics->level_state_topic, sizeof m.mqtt_topics->level_state_topic, lvlState);
    m.mqtt_topics->cap_mask = capMask;
    if (m.mqtt_topics->qos == 0U) m.mqtt_topics->qos = 1U;
    return true;
}

inline haus_hub_room_t *ensureRooms(haus_hub_t &h) {
    if (h.rooms == nullptr)
        h.rooms = static_cast<haus_hub_room_t *>(std::calloc(HAUS_HUB_MAX_ROOMS, sizeof(haus_hub_room_t)));
    return h.rooms;
}

inline void maybeFreeRooms(haus_hub_t &h) {
    if (h.rooms == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ROOMS; ++i)
        if (h.rooms[i].in_use) return;
    std::free(h.rooms);
    h.rooms = nullptr;
}

inline haus_hub_group_t *ensureGroups(haus_hub_t &h) {
    if (h.groups == nullptr)
        h.groups = static_cast<haus_hub_group_t *>(std::calloc(HAUS_HUB_MAX_GROUPS, sizeof(haus_hub_group_t)));
    return h.groups;
}

inline void maybeFreeGroups(haus_hub_t &h) {
    if (h.groups == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_GROUPS; ++i)
        if (h.groups[i].in_use) return;
    std::free(h.groups);
    h.groups = nullptr;
}

inline haus_hub_schedule_t *ensureSchedules(haus_hub_t &h) {
    if (h.schedules == nullptr)
        h.schedules =
            static_cast<haus_hub_schedule_t *>(std::calloc(HAUS_HUB_MAX_SCHEDULES, sizeof(haus_hub_schedule_t)));
    return h.schedules;
}

inline void maybeFreeSchedules(haus_hub_t &h) {
    if (h.schedules == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_SCHEDULES; ++i)
        if (h.schedules[i].in_use) return;
    std::free(h.schedules);
    h.schedules = nullptr;
}

inline haus_hub_scene_meta_t *ensureSceneMeta(haus_hub_t &h) {
    if (h.scene_meta == nullptr)
        h.scene_meta =
            static_cast<haus_hub_scene_meta_t *>(std::calloc(HAUS_MAX_SCENES, sizeof(haus_hub_scene_meta_t)));
    return h.scene_meta;
}

inline void maybeFreeSceneMeta(haus_hub_t &h) {
    if (h.scene_meta == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i)
        if (h.automations.scene_used[i] != 0U) return;
    std::free(h.scene_meta);
    h.scene_meta = nullptr;
}

inline haus_hub_hap_slot_t *ensureHapPeers(haus_hub_t &h) {
    if (h.hap_peers == nullptr)
        h.hap_peers =
            static_cast<haus_hub_hap_slot_t *>(std::calloc(HAUS_HUB_MAX_HAP_PEERS, sizeof(haus_hub_hap_slot_t)));
    return h.hap_peers;
}

inline void maybeFreeHapPeers(haus_hub_t &h) {
    if (h.hap_peers == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i)
        if (h.hap_peers[i].in_use) return;
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(h.hap_peers),
                                            HAUS_HUB_MAX_HAP_PEERS * sizeof(haus_hub_hap_slot_t)));
    std::free(h.hap_peers);
    h.hap_peers = nullptr;
}

inline haus_mqtt_client_t *ensureMqtt(haus_hub_t &h) {
    if (h.mqtt == nullptr) {
        h.mqtt = static_cast<haus_mqtt_client_t *>(std::calloc(1U, sizeof(haus_mqtt_client_t)));
        if (h.mqtt != nullptr) haus_mqtt_init(h.mqtt, 60U);
    }
    return h.mqtt;
}

inline void releaseMqtt(haus_hub_t &h, bool shutdown = false) {
    if (h.mqtt_busy) { h.mqtt_reset = true; return; }
    h.mqtt_reset = false;
    h.mqtt_cfg.connected = false;
    // Discard session-scoped operation replay state on disconnect/reconnect/broker switch.
    std::memset(h.mqtt_cfg.op_ring, 0, sizeof h.mqtt_cfg.op_ring);
    h.mqtt_cfg.op_head = 0U;
    h.mqtt_cfg.op_count = 0U;
    ++h.mqtt_cfg.session_gen;
    if (h.mqtt != nullptr) {
        if (h.mqtt->connected) {
            h.mqtt_busy = true;
            if (!shutdown && h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
            haus_mqtt_disconnect(h.mqtt);
            if (!shutdown && h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
            h.mqtt_busy = h.mqtt_reset = false;
        }
        crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(h.mqtt), sizeof(haus_mqtt_client_t)));
        std::free(h.mqtt);
        h.mqtt = nullptr;
    }
    if (h.mqtt_tls != nullptr) {
        if (h.tls_client_destroy != nullptr) h.tls_client_destroy(h.tls_client_ctx, h.mqtt_tls);
        h.mqtt_tls = nullptr;
    }
}

inline haus_cluster_t *ensureClusterImpl(haus_hub_t &h) {
    if (h.cluster == nullptr) {
        h.cluster = static_cast<haus_cluster_t *>(std::calloc(1U, sizeof(haus_cluster_t)));
        if (h.cluster == nullptr) return nullptr;
        if (!haus_cluster_init(h.cluster, h.store.mounted ? &h.store : nullptr, h.auth.identity.hub_id,
                               h.caps.product, h.caps.design_mask, h.caps.flash_mib, 128U)) {
            std::free(h.cluster);
            h.cluster = nullptr;
            return nullptr;
        }
    }
    return h.cluster;
}

inline void closeHapSlotSession(haus_hub_hap_slot_t &slot) {
    if (slot.session != nullptr) {
        if (haus_hap_session_alive(slot.session)) haus_hap_session_close(slot.session);
        crypto::zeroize(std::span<std::uint8_t>(slot.session->opaque, sizeof slot.session->opaque));
        std::free(slot.session);
        slot.session = nullptr;
    }
    slot.subscribed = false;
    slot.close_after_io = false;
}

inline void closeAllHapSessions(haus_hub_t &h) {
    if (h.hap_peers == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
        if (!h.hap_peers[i].in_use) continue;
        if (h.hap_peers[i].io_busy) h.hap_peers[i].close_after_io = true;
        else closeHapSlotSession(h.hap_peers[i]);
    }
}

inline void removeDeviceStateAndPeers(haus_hub_t &h, std::uint32_t devId) {
    freeMetaById(h, devId);
    for (auto &s : h.state.slots)
        if (s.in_use != 0U && s.endpoint_id == devId) {
            std::memset(&s, 0, sizeof s);
            h.state_delete_revision = ++h.state.home_revision;
        }
    for (auto &p : h.sched.polls)
        if (p.in_use != 0U && p.endpoint_id == devId) std::memset(&p, 0, sizeof p);
}

inline void closeEsphomeSlotSession(haus_hub_esphome_slot_t &slot) {
    if (slot.session != nullptr) {
        haus_esphome_close(slot.session);
        crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(slot.session), sizeof(haus_esphome_client_t)));
        std::free(slot.session);
        slot.session = nullptr;
    }
    slot.subscribed = false;
    slot.close_after_io = false;
}

inline void closeAllEsphomeSessions(haus_hub_t &h) {
    if (h.esphome_peers == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i) {
        if (!h.esphome_peers[i].in_use) continue;
        if (h.esphome_peers[i].io_busy) h.esphome_peers[i].close_after_io = true;
        else closeEsphomeSlotSession(h.esphome_peers[i]);
    }
}

inline void releaseAllDynamic(haus_hub_t &h) {
    releaseMqtt(h, true);
    for (auto *&slot : h.device_meta) freeMetaSlot(slot);
    if (h.rooms != nullptr) {
        std::free(h.rooms);
        h.rooms = nullptr;
    }
    if (h.groups != nullptr) {
        std::free(h.groups);
        h.groups = nullptr;
    }
    if (h.schedules != nullptr) {
        std::free(h.schedules);
        h.schedules = nullptr;
    }
    std::free(h.scene_runtime);
    h.scene_runtime = nullptr;
    if (h.scene_meta != nullptr) {
        std::free(h.scene_meta);
        h.scene_meta = nullptr;
    }
    if (h.hap_peers != nullptr) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) closeHapSlotSession(h.hap_peers[i]);
        crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(h.hap_peers),
                                                HAUS_HUB_MAX_HAP_PEERS * sizeof(haus_hub_hap_slot_t)));
        std::free(h.hap_peers);
        h.hap_peers = nullptr;
    }
    if (h.hap_disc != nullptr) {
        std::free(h.hap_disc);
        h.hap_disc = nullptr;
    }
    if (h.esphome_peers != nullptr) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i) closeEsphomeSlotSession(h.esphome_peers[i]);
        crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(h.esphome_peers),
                                                HAUS_HUB_MAX_ESPHOME_PEERS * sizeof(haus_hub_esphome_slot_t)));
        std::free(h.esphome_peers);
        h.esphome_peers = nullptr;
    }
    if (h.ir_buttons != nullptr) { std::free(h.ir_buttons); h.ir_buttons = nullptr; }
    if (h.ir_tx_ring != nullptr) { std::free(h.ir_tx_ring); h.ir_tx_ring = nullptr; }
    if (h.cluster != nullptr) {
        std::free(h.cluster);
        h.cluster = nullptr;
    }
    if (h.exec != nullptr) {
        std::free(h.exec);
        h.exec = nullptr;
    }
    if (h.auto_index != nullptr) {
        std::free(h.auto_index);
        h.auto_index = nullptr;
    }
    if (h.event_ring != nullptr) {
        std::free(h.event_ring);
        h.event_ring = nullptr;
    }
}

} // namespace haus::hub_detail
