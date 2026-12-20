/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal persistence restore and MQTT/poll helpers for haus_hub_t.
 */

#pragma once

#include "haus/runtime/alloc.hpp"
#include "haus/runtime/codec.hpp"
#include "haus/runtime/hub.hpp"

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

inline haus_local_device_t *findDevice(haus_hub_t &h, std::uint32_t id) {
    for (auto &d : h.devices.slots)
        if (d.in_use != 0U && d.device_id == id) return &d;
    return nullptr;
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

// One encrypted revision binds the credential to the exact broker and user.
// Legacy 92-byte configurations refer to a separate credential. Read it only
// while restoring or connecting that legacy destination, never on a redirect.
struct MqttRecord {
    static constexpr std::size_t legacy = 92U;
    std::array<std::uint8_t, legacy + 64U> data{};
    ~MqttRecord() { crypto::zeroize(data); }
    char *password() { return reinterpret_cast<char *>(data.data() + legacy); }

    haus_store_err_t read(haus_hub_t &h) {
        std::size_t n{};
        const auto err = haus_domain_get(&h.store, HAUS_REC_INTEGRATION, "mqtt", data.data(), data.size(), &n, nullptr);
        if (err != HAUS_STORE_OK) return err;
        if (n == data.size() && data[1] == 1U && data.back() == 0) return HAUS_STORE_OK;
        if (n != legacy) return HAUS_STORE_ERR_CORRUPT;
        const auto status = haus_domain_get(&h.store, HAUS_REC_CREDENTIAL, "mqtt", data.data() + legacy,
                                            63U, &n, nullptr);
        return status == HAUS_STORE_ERR_NOT_FOUND ? HAUS_STORE_OK : status;
    }

    void publish(haus_hub_t &h, std::uint64_t now) const {
        h.mqtt_cfg.broker.family = data[0];
        h.mqtt_cfg.broker.port = wire::get16(data, 2U);
        std::memcpy(h.mqtt_cfg.broker.bytes, data.data() + 4U, 16U);
        h.mqtt_cfg.broker.scope_id = wire::get32(data, 20U);
        std::memcpy(h.mqtt_cfg.username, data.data() + 24U, 32U);
        h.mqtt_cfg.username[31] = 0;
        std::memcpy(h.mqtt_cfg.topic_prefix, data.data() + 56U, 32U);
        h.mqtt_cfg.topic_prefix[31] = 0;
        h.mqtt_cfg.configured = h.mqtt_cfg.broker.port != 0U;
        h.mqtt_cfg.next_reconnect_ms = now;
    }
};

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
    std::array<std::uint8_t, HAUS_HAP_RECORD_MAX> hapBuf{};
    std::size_t hapLen = 0U;
    const auto identity = haus_domain_get(&h.store, HAUS_REC_HAP_IDENTITY, "ctrl", hapBuf.data(), hapBuf.size(), &hapLen, nullptr);
    if (identity == HAUS_STORE_OK &&
        haus_hap_identity_decode(hapBuf.data(), hapLen, &h.hap_id)) {
        h.hap_id_ready = true;
    } else if (identity == HAUS_STORE_ERR_NOT_FOUND && haus_hap_identity_create(h.auth.identity.hub_id, &h.hap_id)) {
        const std::size_t enc = haus_hap_identity_encode(&h.hap_id, hapBuf.data(), hapBuf.size());
        h.hap_id_ready = enc && haus_domain_put(&h.store, HAUS_REC_HAP_IDENTITY, "ctrl", hapBuf.data(), enc,
                                                  true, nullptr) == HAUS_STORE_OK;
    }
    crypto::zeroize(hapBuf);
    if (haus_domain_scan(
        &h.store, HAUS_REC_HAP_PEER,
        [](void *ctx, haus_record_kind_t, const char *key, uint64_t, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb) return true;
            auto &boot = *static_cast<Restore *>(ctx);
            auto &hub = boot.hub;
            const auto devId = wire::integer(key);
            if (!devId.has_value() || *devId <= 0) return true;
            if (*devId > UINT32_MAX) return true;
            const auto *device = findDevice(hub, static_cast<std::uint32_t>(*devId));
            if (!device || device->proto != HAUS_PROTO_HAP_IP) return true;
            auto *peers = ensureHapPeers(hub);
            if (peers == nullptr) return boot.failed();
            for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
                auto &slot = peers[i];
                if (slot.in_use) continue;
                if (haus_hap_peer_decode(val, len, &slot.peer) && std::strcmp(device->stable_id, slot.peer.id) == 0) {
                    slot.in_use = true;
                    slot.device_id = static_cast<std::uint32_t>(*devId);
                }
                break;
            }
            return true;
        },
        &restore) != HAUS_STORE_OK || !restore.complete) return false;
    {
        MqttRecord record;
        const auto status = record.read(h);
        if (status == HAUS_STORE_OK) record.publish(h, nowMs);
        else if (status != HAUS_STORE_ERR_NOT_FOUND) return false;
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

inline bool persistMqttConfig(haus_hub_t &h, const haus_net_addr_t &broker, const char *username, const char *password,
                              const char *topicPrefix) {
    if (h.mqtt_busy || broker.port == 0U || boundedLen(username, 32U) >= 32U ||
        boundedLen(topicPrefix, 32U) >= 32U || boundedLen(password, 64U) >= 64U ||
        (!h.store.mounted && password && *password)) return false;
    MqttRecord next;
    auto &buf = next.data;
    buf[0] = broker.family;
    buf[1] = 1U;
    wire::put16(buf, 2U, broker.port);
    std::memcpy(buf.data() + 4U, broker.bytes, 16U);
    wire::put32(buf, 20U, broker.scope_id);
    copyStr(reinterpret_cast<char *>(buf.data() + 24U), 32U, username);
    copyStr(reinterpret_cast<char *>(buf.data() + 56U), 32U, topicPrefix);
    if (!password && h.mqtt_cfg.configured && h.store.mounted) {
        MqttRecord prev;
        if (prev.read(h) != HAUS_STORE_OK) return false;
        if (buf[0] == prev.data[0] && !std::memcmp(buf.data() + 2U, prev.data.data() + 2U, 54U))
            copyStr(next.password(), 64U, prev.password());
    } else copyStr(next.password(), 64U, password);
    if (h.store.mounted &&
        haus_domain_put(&h.store, HAUS_REC_INTEGRATION, "mqtt", buf.data(), buf.size(), true, nullptr) != HAUS_STORE_OK)
        return false;
    releaseMqtt(h);
    next.publish(h, h.clock.mono_ms);
    return true;
}

template <typename ApplyFn> inline void pumpMqtt(haus_hub_t &h, std::uint64_t nowMs, ApplyFn apply) {
    if (h.mqtt_busy || !h.mqtt_cfg.configured || !haus_wifi_rec_lan_ready(&h.wifi_rec)) return;
    if (h.mqtt == nullptr || !h.mqtt->connected) {
        if (nowMs < h.mqtt_cfg.next_reconnect_ms) return;
        auto *cli = ensureMqtt(h);
        if (cli == nullptr) return;
        MqttRecord config;
        if (h.store.mounted && config.read(h) != HAUS_STORE_OK) {
            h.mqtt_cfg.next_reconnect_ms = nowMs + 5000ULL;
            return;
        }
        h.mqtt_busy = true;
        if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
        const bool ok = haus_mqtt_connect(cli, &h.policy, &h.mqtt_cfg.broker, h.auth.identity.hub_id,
                                          h.mqtt_cfg.username[0] != '\0' ? h.mqtt_cfg.username : nullptr,
                                          *config.password() ? config.password() : nullptr, nullptr, 1000U);
        crypto::zeroize(config.data);
        if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
        if (ok) {
            for (const auto *m : h.device_meta) {
                if (h.mqtt_reset) break;
                if (!m || !m->mqtt_topics || !m->mqtt_topics->state_topic[0]) continue;
                char topic[HAUS_HUB_TOPIC_MAX]{};
                copyStr(topic, sizeof topic, m->mqtt_topics->state_topic);
                if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
                const bool subscribed = haus_mqtt_subscribe(cli, topic, 1U);
                if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
                if (!subscribed) h.mqtt_reset = true;
            }
        }
        h.mqtt_busy = false;
        if (!ok || h.mqtt_reset) {
            releaseMqtt(h);
            h.mqtt_cfg.next_reconnect_ms = nowMs + 5000ULL;
        }
        return;
    }
    haus_mqtt_message_t msg{};
    h.mqtt_busy = true;
    if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
    const bool received = haus_mqtt_poll(h.mqtt, &msg);
    if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
    h.mqtt_busy = false;
    if (h.mqtt_reset) { releaseMqtt(h); return; }
    if (!received) return;
    const std::string_view pl(reinterpret_cast<const char *>(msg.payload), msg.payload_len);
    for (const auto *m : h.device_meta) {
        if (m == nullptr || !m->in_use || m->mqtt_topics == nullptr || m->mqtt_topics->state_topic[0] == '\0' ||
            std::strcmp(m->mqtt_topics->state_topic, msg.topic) != 0)
            continue;
        const bool on = pl == "ON" || pl == "1" || pl == "true";
        apply(h, m->device_id, HAUS_PROP_ON_OFF, on ? 1 : 0, 1U, nowMs);
    }
}

inline bool pollProto(const haus_hub_t &hub, const haus_local_device_t &dev, const haus_hub_device_meta_t &meta,
                      bool &outOn, bool &hasLevel, std::int32_t &outLevel, bool &hasPower, std::int32_t &outPower) {
    char path[48];
    switch (static_cast<haus_local_proto_t>(dev.proto)) {
    case HAUS_PROTO_WLED_HTTP:
        return pollHttpOnOff(hub.policy, dev.addr, "/json/state", "on", "bri", outOn, hasLevel, outLevel);
    case HAUS_PROTO_SHELLY_GEN1:
        std::snprintf(path, sizeof path, "/relay/%u", static_cast<unsigned>(meta.channel));
        return pollHttpOnOff(hub.policy, dev.addr, path, "ison", "", outOn, hasLevel, outLevel);
    case HAUS_PROTO_SHELLY_GEN2:
        std::snprintf(path, sizeof path, "/rpc/Switch.GetStatus?id=%u", static_cast<unsigned>(meta.channel));
        return pollHttpOnOff(hub.policy, dev.addr, path, "output", "", outOn, hasLevel, outLevel);
    case HAUS_PROTO_MATTER_WIFI:
    case HAUS_PROTO_MATTER_EXT_THREAD:
        return hub.matter.read_on_off != nullptr &&
               hub.matter.read_on_off(hub.matter.ctx, meta.matter_node_id, meta.channel == 0U ? 1U : meta.channel,
                                      &outOn);
    case HAUS_PROTO_HAP_IP: return pollHapOnOff(hub, dev, meta, outOn);
    case HAUS_PROTO_GOVEE_LAN: {
        haus_govee_status_t st{};
        if (!haus_govee_lan_query_status(&hub.policy, &dev.addr, 1500U, &st)) return false;
        outOn = st.on;
        hasLevel = true;
        outLevel = st.brightness;
        return true;
    }
    case HAUS_PROTO_TUYA_LAN: {
        std::array<std::uint8_t, 16> key{};
        std::size_t klen = 0U;
        char body[256];
        bool ok = false;
        if (loadCredential(hub, dev.device_id, key.data(), key.size(), klen) && klen == 16U &&
            !isAllZero(key.data(), 16U)) {
            const haus_tuya_ver_t ver = meta.proto_ver == 34U ? HAUS_TUYA_V34 : HAUS_TUYA_V33;
            if (haus_tuya_lan_query_dps(&hub.policy, &dev.addr, dev.stable_id, key.data(), ver, 1500U, body,
                                        sizeof body))
                ok = parseBoolField(body, "1", outOn);
        }
        crypto::zeroize(key);
        return ok;
    }
    case HAUS_PROTO_HOMEWIZARD:
        if (!haus_homewizard_read_power(&hub.policy, &dev.addr, 1500U, &outPower)) return false;
        hasPower = true;
        return true;
    default: return false;
    }
}

} // namespace haus::hub_detail
