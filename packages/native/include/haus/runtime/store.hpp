/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal persistence restore and MQTT/poll helpers for haus_hub_t.
 */

#pragma once

#include "haus/runtime/alloc.hpp"
#include "haus/runtime/codec.hpp"
#include "haus/runtime/hap_io.hpp"
#include "haus/runtime/hap_pool.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/runtime/proto/esphome.hpp"
#include "haus/runtime/proto/mqtt.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::hub_detail {

// Keep the v1 scene encoding readable on OTA rollback. The optional label is
// bound to that exact scene revision, including across delete and ID reuse.
inline bool recordLabel(haus_hub_t &hub, std::uint32_t id, haus_hub_scene_meta_t &meta, const char *name,
                        const char *prefix = "label:") {
    char key[24];
    makeIdKey(key, prefix, id);
    std::array<std::uint8_t, 8U + sizeof meta.name> record{};
    if (name) {
        const auto n = std::strlen(name);
        if (n >= sizeof meta.name) return false;
        wire::put64(record, 0, meta.seq);
        std::memcpy(record.data() + 8U, name, n);
        if (hub.store.mounted && haus_domain_put(&hub.store, HAUS_REC_PREFERENCES, key, record.data(), n + 8U,
                                                false, nullptr) != HAUS_STORE_OK) return false;
    } else {
        std::size_t n{};
        if (haus_domain_get(&hub.store, HAUS_REC_PREFERENCES, key, record.data(), record.size(), &n, nullptr) !=
                HAUS_STORE_OK || n <= 8U || n >= record.size() || wire::get64(record, 0) != meta.seq) return false;
    }
    std::memcpy(meta.name, record.data() + 8U, sizeof meta.name);
    return true;
}

inline constexpr std::uint32_t kScheduleRuleBit = 0x40000000U;

inline void makeScheduleRule(const haus_hub_schedule_t &sc, haus_rule_t &r) {
    r.rule_id = kScheduleRuleBit | sc.schedule_id;
    r.enabled = sc.enabled;
    r.mode = HAUS_MODE_SINGLE;
    r.trigger_count = 1U;
    r.triggers[0].kind = HAUS_TRIG_TIME;
    const auto weekdays = static_cast<std::uint8_t>(sc.weekdays_mask ? sc.weekdays_mask : 0x7fU);
    r.triggers[0].u.time = {sc.hour, sc.minute, weekdays, 0U};
    r.step_count = 1U;
    r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    r.steps[0].u.cmd = {sc.endpoint_id,
                      static_cast<std::uint16_t>(sc.command_id ? sc.command_id : HAUS_CMD_SET_ON_OFF), 1U,
                      sc.arg_i32};
}

inline bool loadPersistedDomain(haus_hub_t &h, std::uint64_t nowMs) {
    if (!h.store.mounted) return true;
    struct Restore {
        haus_hub_t &hub;
        bool complete{true};
        bool failed() { complete = false; return false; }
    } restore{h};
    if (haus_domain_scan(
        &h.store, HAUS_REC_DEVICE,
        [](void *ctx, haus_record_kind_t, const char *, uint64_t seq, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb) return true;
            auto &boot = *static_cast<Restore *>(ctx);
            auto &hub = boot.hub;
            haus_local_device_t dev{};
            haus_hub_device_meta_t meta{};
            if (!decodeDevice(std::span<const std::uint8_t>(val, len), dev, meta)) return true;
            meta.config_seq = seq;
            if (haus_local_registry_admit(&hub.devices, &hub.policy, hub.caps.design_mask, dev.device_id,
                                          static_cast<haus_local_proto_t>(dev.proto), &dev.addr, dev.stable_id, nullptr,
                                          nullptr) == HAUS_ADMIT_OK) {
                if (auto *m = allocMeta(hub, dev.device_id)) {
                    if (m->mqtt_topics != nullptr) std::free(m->mqtt_topics);
                    *m = meta;
                    meta.mqtt_topics = nullptr;
                    if (dev.proto == HAUS_PROTO_MQTT) loadMqttDeviceExt(hub, dev.device_id, *m);
                } else {
                    std::free(meta.mqtt_topics);
                    return boot.failed();
                }
                if (dev.device_id >= hub.next_device_id) hub.next_device_id = dev.device_id + 1U;
                (void)haus_poll_register(&hub.sched, dev.device_id,
                                         laneForProto(static_cast<haus_local_proto_t>(dev.proto)), false, false,
                                         hub.boot_mono_ms);
            }
            if (meta.mqtt_topics != nullptr) std::free(meta.mqtt_topics);
            return true;
        },
        &restore) != HAUS_STORE_OK || !restore.complete) return false;
    if (haus_domain_scan(
        &h.store, HAUS_REC_ROOM,
        [](void *ctx, haus_record_kind_t, const char *key, uint64_t seq, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb || len == 0U) return true;
            auto &boot = *static_cast<Restore *>(ctx);
            auto &hub = boot.hub;
            auto *rooms = ensureRooms(hub);
            if (rooms == nullptr) return boot.failed();
            for (std::size_t i = 0U; i < HAUS_HUB_MAX_ROOMS; ++i) {
                auto &r = rooms[i];
                if (r.in_use) continue;
                r.in_use = true;
                r.config_seq = seq;
                copyStr(r.room_id, sizeof r.room_id, key);
                const std::size_t n = len < sizeof r.name - 1U ? len : sizeof r.name - 1U;
                std::memcpy(r.name, val, n);
                r.name[n] = '\0';
                break;
            }
            return true;
        },
        &restore) != HAUS_STORE_OK || !restore.complete) return false;
    if (haus_domain_scan(
        &h.store, HAUS_REC_GROUP,
        [](void *ctx, haus_record_kind_t, const char *key, uint64_t seq, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb || len < 36U || val[0] != 'H' || val[1] != 'G' || val[2] != 1U) return true;
            const std::uint8_t cnt = val[3];
            if (cnt > HAUS_HUB_GROUP_MAX_MEMBERS || len != 36U + static_cast<std::size_t>(cnt) * 4U) return true;
            auto &boot = *static_cast<Restore *>(ctx);
            auto &hub = boot.hub;
            auto *groups = ensureGroups(hub);
            if (groups == nullptr) return boot.failed();
            for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_GROUPS; ++idx) {
                auto &g = groups[idx];
                if (g.in_use) continue;
                g.in_use = true;
                g.config_seq = seq;
                copyStr(g.group_id, sizeof g.group_id, key);
                std::memcpy(g.name, val + 4U, HAUS_HUB_NAME_MAX);
                g.name[HAUS_HUB_NAME_MAX - 1U] = '\0';
                g.member_count = cnt;
                const std::span<const std::uint8_t> in(val, len);
                for (std::uint8_t i = 0U; i < cnt; ++i) g.member_ids[i] = wire::get32(in, 36U + i * 4U);
                break;
            }
            return true;
        },
        &restore) != HAUS_STORE_OK || !restore.complete) return false;
    if (haus_domain_scan(
        &h.store, HAUS_REC_SCENE,
        [](void *ctx, haus_record_kind_t, const char *, uint64_t seq, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb) return true;
            haus_scene_t sc{};
            if (!haus::hub_codec::decodeScene(std::span<const std::uint8_t>(val, len), sc)) return true;
            auto &boot = *static_cast<Restore *>(ctx);
            auto &hub = boot.hub;
            if (haus_auto_register_scene(&hub.automations, &sc)) {
                auto *smeta = ensureSceneMeta(hub);
                if (!smeta) return boot.failed();
                {
                    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i)
                        if (hub.automations.scene_used[i] != 0U && hub.automations.scenes[i].scene_id == sc.scene_id) {
                            smeta[i].seq = seq;
                            if (!recordLabel(hub, sc.scene_id, smeta[i], nullptr))
                                std::snprintf(smeta[i].name, sizeof smeta[i].name, "Scene %lu",
                                              static_cast<unsigned long>(sc.scene_id));
                            break;
                        }
                }
            }
            return true;
        },
        &restore) != HAUS_STORE_OK || !restore.complete) return false;
    if (haus_domain_scan(
        &h.store, HAUS_REC_AUTOMATION,
        [](void *ctx, haus_record_kind_t, const char *, uint64_t, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb) return true;
            haus_rule_t rule{};
            if (!haus::hub_codec::decodeRule(std::span<const std::uint8_t>(val, len), rule)) return true;
            auto &boot = *static_cast<Restore *>(ctx);
            auto &hub = boot.hub;
            if (!haus_auto_register_rule(&hub.automations, &rule)) return boot.failed();
            return true;
        },
        &restore) != HAUS_STORE_OK || !restore.complete) return false;
    if (haus_domain_scan(
        &h.store, HAUS_REC_SCHEDULE,
        [](void *ctx, haus_record_kind_t, const char *, uint64_t seq, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb || len != 52U || val[0] != 'H' || val[1] != 'T' || val[2] != 1U) return true;
            auto &boot = *static_cast<Restore *>(ctx);
            auto &hub = boot.hub;
            auto *scheds = ensureSchedules(hub);
            if (scheds == nullptr) return boot.failed();
            const std::span<const std::uint8_t> in(val, len);
            for (std::size_t i = 0U; i < HAUS_HUB_MAX_SCHEDULES; ++i) {
                auto &sc = scheds[i];
                if (sc.in_use) continue;
                sc.in_use = true;
                sc.config_seq = seq;
                sc.enabled = val[3] != 0U ? 1U : 0U;
                sc.schedule_id = wire::get32(in, 4U);
                sc.hour = val[8];
                sc.minute = val[9];
                sc.weekdays_mask = val[10];
                sc.endpoint_id = wire::get32(in, 12U);
                sc.command_id = wire::get16(in, 16U);
                sc.arg_i32 = static_cast<std::int32_t>(wire::get32(in, 18U));
                std::memcpy(sc.name, val + 22U, 30U);
                sc.name[29] = '\0';
                haus_rule_t rule{};
                makeScheduleRule(sc, rule);
                if (!haus_auto_register_rule(&hub.automations, &rule)) {
                    sc.enabled = 0U;
                    haus_diag_record(&hub.diag, hub.clock.mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                                     HAUS_DIAG_ACTION_REJECTED, HAUS_ACT_REASON_BACKPRESSURE);
                }
                break;
            }
            return true;
        },
        &restore) != HAUS_STORE_OK || !restore.complete) return false;
    if (!restoreHapState(h)) return false;
    if (!restoreEsphomeState(h)) return false;
    {
        MqttRecord record;
        const auto status = record.read(h);
        if (status == HAUS_STORE_OK) {
            record.publish(h, nowMs);
            MqttExtRecord::load(h);
        } else if (status != HAUS_STORE_ERR_NOT_FOUND) return false;
    }
    std::array<std::uint8_t, 44> ackBuf{};
    std::size_t alen = 0U;
    if (haus_domain_get(&h.store, HAUS_REC_SYNC_CURSOR, "hist_ack", ackBuf.data(), ackBuf.size(), &alen, nullptr) ==
            HAUS_STORE_OK &&
        alen == ackBuf.size() && ackBuf[0] == 'H' && ackBuf[1] == 'A' && ackBuf[2] == 1U) {
        const std::uint64_t acked = wire::get64(ackBuf, 4U);
        h.history_ack_gen = wire::get32(ackBuf, 12U);
        std::memcpy(h.history_ack_provider, ackBuf.data() + 16U, sizeof h.history_ack_provider - 1U);
        h.history_ack_provider[sizeof h.history_ack_provider - 1U] = '\0';
        if (h.journal.mounted && acked <= h.journal.stats.head_seq) {
            (void)haus_journal_ack(&h.journal, acked);
        }
    }
    std::array<std::uint8_t, 20> clusterMeta{};
    std::size_t clen = 0U;
    if (haus_domain_get(&h.store, HAUS_REC_CLUSTER_CONFIG, "meta", clusterMeta.data(), clusterMeta.size(), &clen,
                        nullptr) == HAUS_STORE_OK &&
        clen == clusterMeta.size()) {
        (void)haus_hub_cluster_ensure(&h);
    }
    return true;
}

inline bool persistHistoryAck(haus_hub_t &h, std::uint64_t ackedSeq, const char *providerId, std::uint32_t gen) {
    if (!h.journal.mounted || providerId == nullptr || providerId[0] == '\0') return false;
    if (!gen || gen < h.history_ack_gen || ackedSeq > h.journal.stats.head_seq ||
        (gen == h.history_ack_gen && std::strcmp(providerId, h.history_ack_provider) != 0) ||
        ackedSeq < h.journal.stats.acked_seq || boundedLen(providerId, sizeof h.history_ack_provider) >=
        sizeof h.history_ack_provider) return false;
    if (gen == h.history_ack_gen && ackedSeq == h.journal.stats.acked_seq) return true;
    std::array<std::uint8_t, 44> rec{};
    rec[0] = 'H';
    rec[1] = 'A';
    rec[2] = 1U;
    wire::put64(rec, 4U, ackedSeq);
    wire::put32(rec, 12U, gen);
    copyStr(reinterpret_cast<char *>(rec.data() + 16U), sizeof h.history_ack_provider, providerId);
    if (h.store.mounted &&
        haus_domain_put(&h.store, HAUS_REC_SYNC_CURSOR, "hist_ack", rec.data(), rec.size(), false, nullptr) !=
        HAUS_STORE_OK) return false;
    if (haus_journal_ack(&h.journal, ackedSeq) != HAUS_STORE_OK) return false;
    h.history_ack_gen = gen;
    std::memcpy(h.history_ack_provider, rec.data() + 16U, sizeof h.history_ack_provider);
    return true;
}

} // namespace haus::hub_detail
