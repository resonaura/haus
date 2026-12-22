/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Hardened MQTT 3.1.1 Hub runtime pump: fail-closed TLS, LWT & birth status, non-blocking poll,
 * keepalive ping, jittered backoff reconnect, strict payload/availability parsing, OASIS §4.3.2
 * QoS 1 handling with session-scoped op_id replay guard, HA MQTT discovery (camera refusal), and UNSUBSCRIBE.
 */

#pragma once

#include "haus/camera.h"
#include "haus/matter/caps.hpp"
#include "haus/runtime/proto/mqtt_store.hpp"
#include "haus/wire/json.hpp"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::hub_detail {

inline std::uint32_t fnv1a32(std::string_view s) {
    std::uint32_t h = 2166136261U;
    for (const char c : s) { h ^= static_cast<std::uint8_t>(c); h *= 16777619U; }
    return h;
}

inline bool mqttTopicStillUsed(const haus_hub_t &h, std::uint32_t excludeDevId, const char *topic) {
    if (!topic || !topic[0]) return true;
    for (const auto *m : h.device_meta) {
        if (!m || !m->in_use || m->device_id == excludeDevId || !m->mqtt_topics) continue;
        const auto &t = *m->mqtt_topics;
        if (!std::strcmp(t.state_topic, topic) || !std::strcmp(t.avail_topic, topic) ||
            !std::strcmp(t.level_state_topic, topic))
            return true;
    }
    return false;
}

inline void mqttUnsubscribeDeviceTopics(haus_hub_t &h, std::uint32_t devId, const haus_hub_mqtt_topics_t &t) {
    if (!h.mqtt || !h.mqtt->connected) return;
    const char *list[3] = {t.state_topic, t.avail_topic, t.level_state_topic};
    for (const char *tp : list) {
        if (!tp[0] || mqttTopicStillUsed(h, devId, tp)) continue;
        if (h.mqtt_busy) return; // Defer cleanly: dispatchMqttMsg ignores removed device_meta without tearing down a healthy session.
        char copy[HAUS_HUB_MQTT_TOPIC_MAX]{};
        copyStr(copy, sizeof copy, tp);
        h.mqtt_busy = true;
        if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
        const bool ok = haus_mqtt_unsubscribe(h.mqtt, copy);
        if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
        h.mqtt_busy = false;
        if (!ok || h.mqtt_reset) { releaseMqtt(h); return; }
    }
}

inline void mqttSubscribeNewDevice(haus_hub_t &h, const haus_hub_device_meta_t &meta) {
    if (!h.mqtt || !meta.mqtt_topics) return;
    if (h.mqtt_cfg.in_drain || h.mqtt_busy) { h.mqtt_cfg.resub_pending = true; return; }
    // Snapshot all topic strings before unlocking so concurrent device removal cannot UAF meta->mqtt_topics.
    char copies[3][HAUS_HUB_MQTT_TOPIC_MAX]{};
    copyStr(copies[0], sizeof copies[0], meta.mqtt_topics->state_topic);
    copyStr(copies[1], sizeof copies[1], meta.mqtt_topics->avail_topic);
    copyStr(copies[2], sizeof copies[2], meta.mqtt_topics->level_state_topic);
    for (unsigned i = 0U; i < 3U; ++i) {
        if (!copies[i][0]) continue;
        if (h.mqtt_reset || !h.mqtt || !h.mqtt->connected) return;
        if (h.mqtt_busy) { h.mqtt_cfg.resub_pending = true; return; }
        h.mqtt_busy = true;
        if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
        const bool ok = haus_mqtt_subscribe(h.mqtt, copies[i], 1U);
        if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
        h.mqtt_busy = false;
        if (!ok || h.mqtt_reset) { releaseMqtt(h); return; }
    }
}

inline bool parseStrictOnOff(std::string_view s, bool &out) {
    while (!s.empty() && (s.front() == ' ' || s.front() == '\t' || s.front() == '\r' || s.front() == '\n')) s.remove_prefix(1U);
    while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\r' || s.back() == '\n')) s.remove_suffix(1U);
    if (s == "ON" || s == "on" || s == "1" || s == "true" || s == "TRUE") { out = true; return true; }
    if (s == "OFF" || s == "off" || s == "0" || s == "false" || s == "FALSE") { out = false; return true; }
    return false;
}

inline bool parseStrictAvail(std::string_view s, bool &online) {
    if (parseStrictOnOff(s, online)) return true;
    if (s == "online" || s == "ONLINE" || s == "Online") { online = true; return true; }
    if (s == "offline" || s == "OFFLINE" || s == "Offline") { online = false; return true; }
    return false;
}

// Handles Home Assistant MQTT Discovery topic: <prefix>/<component>/[<node>/]<object_id>/config.
inline void handleMqttDiscovery(haus_hub_t &h, std::string_view topic, std::string_view payload, std::uint64_t nowMs) {
    const std::string_view pfx(h.mqtt_cfg.discovery_prefix[0] ? h.mqtt_cfg.discovery_prefix : "homeassistant");
    if (topic.size() <= pfx.size() + 8U || topic.substr(0U, pfx.size()) != pfx || topic[pfx.size()] != '/' ||
        topic.substr(topic.size() - 7U) != "/config")
        return;
    const std::string_view mid = topic.substr(pfx.size() + 1U, topic.size() - pfx.size() - 8U);
    const std::size_t s1 = mid.find('/');
    if (s1 == std::string_view::npos || s1 == 0U || s1 + 1U >= mid.size()) return;
    const std::string_view comp = mid.substr(0U, s1);
    const std::string_view rest = mid.substr(s1 + 1U);
    const std::size_t s2 = rest.find('/');
    const std::string_view objId = s2 == std::string_view::npos ? rest : rest.substr(s2 + 1U);
    if (objId.empty() || objId.find('/') != std::string_view::npos) return;

    if (comp == "camera") {
        const char *plat = "camera";
        haus_camera_evidence_t ev{};
        ev.homekit_category = -1; ev.platforms = &plat; ev.platform_count = 1U;
        (void)haus_camera_refusal(h.caps.design_mask, &ev);
        ++h.mqtt_cfg.discovery_rejected;
        return;
    }
    std::uint32_t caps = 0U;
    if (comp == "switch") caps = matter::kCapOnOff;
    else if (comp == "light") caps = matter::kCapOnOff | matter::kCapLevel;
    else if (comp == "fan") caps = matter::kCapOnOff | matter::kCapFan;
    else if (comp == "cover") caps = matter::kCapCover;
    else if (comp == "sensor") caps = matter::kCapPowerW;
    else if (comp == "binary_sensor") caps = matter::kCapContact;
    else return;

    char sid[HAUS_STABLE_ID_BYTES]{};
    auto fmtSid = [&](std::string_view src) {
        const std::size_t n = src.size() < 18U ? src.size() : 18U;
        std::memcpy(sid, "mq:", 3U);
        std::memcpy(sid + 3U, src.data(), n);
        sid[3U + n] = '\0';
    };
    if (payload.empty()) {
        fmtSid(objId);
        for (auto &d : h.devices.slots) {
            if (d.in_use && d.proto == HAUS_PROTO_MQTT && std::strcmp(d.stable_id, sid) == 0) {
                d.online = 0U;
                for (auto &sl : h.state.slots)
                    if (sl.in_use && sl.endpoint_id == d.device_id) { sl.available = 0U; sl.rev = ++h.state.home_revision; }
            }
        }
        return;
    }
    struct DiscVis {
        char uid[24]{}, name[32]{}, cmd[96]{}, stat[96]{}, avty[96]{}, bcmd[96]{}, bstat[96]{};
        std::size_t depth = 0U;
        void open(std::string_view, bool) { ++depth; }
        void close(bool) { if (depth) --depth; }
        void scalar(std::string_view k, json::Scalar kind, std::string_view v, bool cut) {
            if (depth != 1U || kind != json::Scalar::String || cut) return;
            auto cp = [&](char *dst, std::size_t cap) {
                if (v.size() >= cap) return;
                std::memcpy(dst, v.data(), v.size());
                dst[v.size()] = '\0';
            };
            if (k == "unique_id" || k == "uniq_id") cp(uid, sizeof uid);
            else if (k == "name") cp(name, sizeof name);
            else if (k == "command_topic" || k == "cmd_t") cp(cmd, sizeof cmd);
            else if (k == "state_topic" || k == "stat_t") cp(stat, sizeof stat);
            else if (k == "availability_topic" || k == "avty_t") cp(avty, sizeof avty);
            else if (k == "brightness_command_topic" || k == "bri_cmd_t") cp(bcmd, sizeof bcmd);
            else if (k == "brightness_state_topic" || k == "bri_stat_t") cp(bstat, sizeof bstat);
        }
    };
    DiscVis vis{};
    json::Reader<4U, 96U> jr{};
    const auto span = std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(payload.data()), payload.size());
    if (jr.feed(span, vis) == json::Status::Malformed || jr.status() == json::Status::TooDeep ||
        jr.finish(vis) != json::Status::Done) { ++h.mqtt_cfg.discovery_rejected; return; }
    if ((vis.cmd[0] && !mqtt::topicName(vis.cmd)) || (vis.stat[0] && !mqtt::topicName(vis.stat)) ||
        (vis.avty[0] && !mqtt::topicName(vis.avty)) || (vis.bcmd[0] && !mqtt::topicName(vis.bcmd)) ||
        (vis.bstat[0] && !mqtt::topicName(vis.bstat)) || (!vis.cmd[0] && !vis.stat[0])) {
        ++h.mqtt_cfg.discovery_rejected;
        return;
    }
    fmtSid(vis.uid[0] ? std::string_view(vis.uid) : objId);
    for (const auto &d : h.devices.slots)
        if (d.in_use && d.proto == HAUS_PROTO_MQTT && std::strcmp(d.stable_id, sid) == 0) return;

    haus_hub_device_spec_t sp{};
    sp.proto = HAUS_PROTO_MQTT;
    sp.addr = h.mqtt_cfg.broker;
    sp.name = vis.name[0] ? vis.name : sid;
    sp.stable_id = sid;
    sp.mqtt_cmd_topic = vis.cmd[0] ? vis.cmd : nullptr;
    sp.mqtt_state_topic = vis.stat[0] ? vis.stat : nullptr;
    sp.mqtt_avail_topic = vis.avty[0] ? vis.avty : nullptr;
    sp.mqtt_level_cmd_topic = vis.bcmd[0] ? vis.bcmd : nullptr;
    sp.mqtt_level_state_topic = vis.bstat[0] ? vis.bstat : nullptr;
    sp.mqtt_cap_mask = caps;
    std::uint32_t newId = 0U;
    if (haus_hub_device_add(&h, &sp, nowMs, &newId, nullptr) != HAUS_ADMIT_OK) { ++h.mqtt_cfg.discovery_rejected; return; }
    ++h.mqtt_cfg.discovery_admitted;
}

inline void scheduleMqttReconnect(haus_hub_t &h, std::uint64_t nowMs) {
    const std::uint32_t shift = h.mqtt_cfg.backoff_failures < 6U ? h.mqtt_cfg.backoff_failures : 6U;
    std::uint64_t delay = 1000ULL << shift;
    if (delay > 60000ULL) delay = 60000ULL;
    const std::uint64_t jitter = static_cast<std::uint64_t>(fnv1a32(h.auth.identity.hub_id) ^ nowMs) % 250ULL;
    if (h.mqtt_cfg.backoff_failures < 1000U) ++h.mqtt_cfg.backoff_failures;
    h.mqtt_cfg.connected = false;
    h.mqtt_cfg.next_reconnect_ms = nowMs + delay + jitter;
    setMqttPushHealthAll(h, false);
}

inline haus_tls_ops_t *prepareMqttTls(haus_hub_t &h) {
    if (!h.mqtt_cfg.use_tls) return nullptr;
    if (h.tls_client_create == nullptr || (!h.mqtt_cfg.has_tls_pin && !h.mqtt_cfg.has_ca_pem)) return nullptr;
    char *caBuf = nullptr;
    std::size_t caLen = 0U;
    if (h.mqtt_cfg.has_ca_pem) {
        if (!h.store.mounted) return nullptr; // Fail closed: configured CA cannot be read when store unmounted.
        caBuf = static_cast<char *>(std::calloc(1U, HAUS_HUB_MQTT_CA_MAX + 1U));
        if (!caBuf || haus_domain_get(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca",
                                      reinterpret_cast<std::uint8_t *>(caBuf), HAUS_HUB_MQTT_CA_MAX, &caLen,
                                      nullptr) != HAUS_STORE_OK || caLen == 0U) {
            std::free(caBuf);
            return nullptr;
        }
    }
    haus_tls_client_cfg_t tcfg{};
    tcfg.sni_host = h.mqtt_cfg.tls_hostname[0] ? h.mqtt_cfg.tls_hostname : nullptr;
    tcfg.ca_pem = caBuf;
    tcfg.ca_pem_len = caLen;
    tcfg.has_sha256_pin = h.mqtt_cfg.has_tls_pin;
    std::memcpy(tcfg.sha256_pin, h.mqtt_cfg.tls_pin, 32U);
    tcfg.timeout_ms = 2000U;
    haus_tls_ops_t *ops = h.tls_client_create(h.tls_client_ctx, &tcfg);
    std::free(caBuf);
    return ops;
}

inline std::uint64_t fnv1a64(std::string_view a, std::string_view b) {
    std::uint64_t h = 14695981039346656037ULL;
    for (const char c : a) { h ^= static_cast<std::uint8_t>(c); h *= 1099511628211ULL; }
    h ^= 0xFFU; h *= 1099511628211ULL;
    for (const char c : b) { h ^= static_cast<std::uint8_t>(c); h *= 1099511628211ULL; }
    return h ? h : 1ULL;
}

inline bool extractMqttOpId(std::string_view pl, char out[40]) {
    if (pl.empty() || pl.front() != '{') return false;
    struct OpVis {
        char id[40]{};
        std::size_t depth = 0U;
        bool found = false;
        void open(std::string_view, bool) { ++depth; }
        void close(bool) { if (depth) --depth; }
        void scalar(std::string_view k, json::Scalar kind, std::string_view v, bool cut) {
            if (depth != 1U || kind != json::Scalar::String || cut || v.empty() || v.size() >= sizeof id) return;
            if (!found && (k == "op_id" || k == "operation_id" || k == "operationId")) {
                bool hasNonWs = false;
                for (const char ch : v) {
                    if (ch != ' ' && ch != '\t' && ch != '\r' && ch != '\n') { hasNonWs = true; break; }
                }
                if (!hasNonWs) return;
                std::memcpy(id, v.data(), v.size());
                id[v.size()] = '\0';
                found = true;
            }
        }
    };
    OpVis vis{};
    json::Reader<4U, 96U> jr{};
    const auto span = std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(pl.data()), pl.size());
    if (jr.feed(span, vis) == json::Status::Malformed || jr.status() == json::Status::TooDeep ||
        jr.finish(vis) != json::Status::Done || !vis.found) return false;
    std::memcpy(out, vis.id, sizeof vis.id);
    return true;
}

inline bool hasMqttOpId(const haus_hub_mqtt_cfg_t &cfg, std::uint64_t hash) {
    for (std::uint8_t i = 0U; i < cfg.op_count && i < HAUS_MQTT_OP_RING_CAP; ++i)
        if (cfg.op_ring[i] == hash) return true;
    return false;
}

inline void recordMqttOpId(haus_hub_mqtt_cfg_t &cfg, std::uint64_t hash) {
    cfg.op_ring[cfg.op_head] = hash;
    cfg.op_head = static_cast<std::uint8_t>((cfg.op_head + 1U) % HAUS_MQTT_OP_RING_CAP);
    if (cfg.op_count < HAUS_MQTT_OP_RING_CAP) ++cfg.op_count;
}

template <typename ApplyFn> inline void dispatchMqttMsg(haus_hub_t &h, const haus_mqtt_message_t &msg, std::uint64_t nowMs, ApplyFn apply) {
    const std::string_view topic(msg.topic);
    const std::string_view pl(reinterpret_cast<const char *>(msg.payload), msg.payload_len);
    // Per OASIS MQTT 3.1.1 §4.3.2, PUBACK was already sent by poll/await; any subsequent PUBLISH
    // with the same packet_id MUST be treated as a new publication regardless of DUP. Deduplicate
    // only explicit, session-scoped application operation IDs (never packet_id, DUP, or payload).
    // Record op_id & count delivery ONLY after topic relevance and payload validation succeed.
    char opId[40]{};
    const bool hasOp = extractMqttOpId(pl, opId);
    const std::uint64_t opHash = hasOp ? fnv1a64(topic, opId) : 0ULL;
    if (hasOp && hasMqttOpId(h.mqtt_cfg, opHash)) {
        ++h.mqtt_cfg.dropped_dup;
        return;
    }
    const std::string_view dpfx(h.mqtt_cfg.discovery_prefix[0] ? h.mqtt_cfg.discovery_prefix : "homeassistant");
    if (h.mqtt_cfg.discovery_enabled && topic.size() > dpfx.size() + 8U && topic.substr(0U, dpfx.size()) == dpfx &&
        topic[dpfx.size()] == '/' && topic.substr(topic.size() - 7U) == "/config") {
        const std::uint32_t rejBefore = h.mqtt_cfg.discovery_rejected;
        handleMqttDiscovery(h, topic, pl, nowMs);
        if (h.mqtt_cfg.discovery_rejected == rejBefore) {
            if (hasOp) recordMqttOpId(h.mqtt_cfg, opHash);
            ++h.mqtt_cfg.pub_delivered;
        }
        return;
    }
    bool anyValid = false;
    for (const auto *m : h.device_meta) {
        if (!m || !m->in_use || !m->mqtt_topics) continue;
        const auto &t = *m->mqtt_topics;
        if (t.avail_topic[0] && topic == t.avail_topic) {
            bool onl = false;
            if (parseStrictAvail(pl, onl)) {
                anyValid = true;
                if (auto *d = findDevice(h, m->device_id)) d->online = onl ? 1U : 0U;
                if (auto *sl = haus_state_find_or_alloc(&h.state, m->device_id)) {
                    const std::uint8_t nextAv = onl ? 1U : 0U;
                    if (sl->available != nextAv) {
                        sl->available = nextAv; sl->rev = ++h.state.home_revision;
                        if (h.on_live) h.on_live(h.live_ctx, HAUS_LIVE_STATE_DELTA, m->device_id, onl ? "online" : "offline");
                    }
                }
            } else ++h.mqtt_cfg.dropped_malformed;
        }
        if (t.level_state_topic[0] && topic == t.level_state_topic) {
            if (const auto iv = wire::integer(pl)) { anyValid = true; apply(h, m->device_id, HAUS_PROP_LEVEL, static_cast<std::int32_t>(*iv), 1U, nowMs); }
            else ++h.mqtt_cfg.dropped_malformed;
        }
        if (t.state_topic[0] && topic == t.state_topic) {
            bool on = false;
            if (parseStrictOnOff(pl, on)) { anyValid = true; apply(h, m->device_id, HAUS_PROP_ON_OFF, on ? 1 : 0, 1U, nowMs); }
            else if (!pl.empty() && pl.front() == '{') {
                bool any = false; std::int32_t val = 0;
                if (parseBoolField(pl, "state", on) || parseBoolField(pl, "on", on)) { apply(h, m->device_id, HAUS_PROP_ON_OFF, on ? 1 : 0, 1U, nowMs); any = true; }
                else if (wire::find(pl, "\"state\":\"ON\"") != wire::npos) { apply(h, m->device_id, HAUS_PROP_ON_OFF, 1, 1U, nowMs); any = true; }
                else if (wire::find(pl, "\"state\":\"OFF\"") != wire::npos) { apply(h, m->device_id, HAUS_PROP_ON_OFF, 0, 1U, nowMs); any = true; }
                if (parseIntField(pl, "brightness", val) || parseIntField(pl, "level", val)) { apply(h, m->device_id, HAUS_PROP_LEVEL, val, 1U, nowMs); any = true; }
                if (parseIntField(pl, "power", val)) { apply(h, m->device_id, HAUS_PROP_POWER_W, val, 1U, nowMs); any = true; }
                if (parseIntField(pl, "color_temp", val)) { apply(h, m->device_id, HAUS_PROP_COLOR_K, val, 1U, nowMs); any = true; }
                if (any) anyValid = true;
                else ++h.mqtt_cfg.dropped_malformed;
            } else if (const auto iv = wire::integer(pl); iv && (t.cap_mask & matter::kCapPowerW) != 0U) {
                anyValid = true;
                apply(h, m->device_id, HAUS_PROP_POWER_W, static_cast<std::int32_t>(*iv), 1U, nowMs);
            } else ++h.mqtt_cfg.dropped_malformed;
        }
    }
    if (anyValid) {
        if (hasOp) recordMqttOpId(h.mqtt_cfg, opHash);
        ++h.mqtt_cfg.pub_delivered;
    }
}

template <typename ApplyFn> inline void pumpMqtt(haus_hub_t &h, std::uint64_t nowMs, ApplyFn apply) {
    if (h.mqtt_busy || !h.mqtt_cfg.configured || !haus_wifi_rec_lan_ready(&h.wifi_rec)) return;
    if (h.mqtt == nullptr || !h.mqtt->connected) {
        if (nowMs < h.mqtt_cfg.next_reconnect_ms) return;
        auto *cli = ensureMqtt(h);
        if (!cli) return;
        cli->keepalive_s = h.mqtt_cfg.keepalive_s >= 5U ? h.mqtt_cfg.keepalive_s : 30U;
        MqttRecord config;
        struct CfgScrub { MqttRecord &c; ~CfgScrub() { crypto::zeroize(c.data); } } cfgScrub{config};
        if (h.store.mounted && config.read(h) != HAUS_STORE_OK) { scheduleMqttReconnect(h, nowMs); return; }
        if (h.mqtt_tls != nullptr) {
            if (h.tls_client_destroy != nullptr) h.tls_client_destroy(h.tls_client_ctx, h.mqtt_tls);
            h.mqtt_tls = nullptr;
        }
        haus_tls_ops_t *tlsOps = prepareMqttTls(h);
        if (h.mqtt_cfg.use_tls && !tlsOps) { scheduleMqttReconnect(h, nowMs); return; }
        h.mqtt_tls = tlsOps;
        cli->tls_pending = tlsOps ? h.tls_client_pending : nullptr;

        char willTopic[HAUS_HUB_MQTT_TOPIC_MAX]{};
        const char *pfx = h.mqtt_cfg.topic_prefix[0] ? h.mqtt_cfg.topic_prefix : "haus";
        std::snprintf(willTopic, sizeof willTopic, "%s/%s/status", pfx, h.auth.identity.hub_id);
        const haus_mqtt_will_t will = {willTopic, reinterpret_cast<const std::uint8_t *>("offline"), 7U, 1U, true};
        const char *sni = h.mqtt_cfg.tls_hostname[0] ? h.mqtt_cfg.tls_hostname : nullptr;

        h.mqtt_busy = true;
        if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
        const bool ok = haus_mqtt_connect_ex(cli, &h.policy, &h.mqtt_cfg.broker, sni, h.auth.identity.hub_id,
                                             h.mqtt_cfg.username[0] ? h.mqtt_cfg.username : nullptr,
                                             *config.password() ? config.password() : nullptr, &will, true, tlsOps, 1500U);
        crypto::zeroize(config.data);
        if (ok) (void)haus_mqtt_publish(cli, willTopic, reinterpret_cast<const std::uint8_t *>("online"), 6U, 1U, true);
        if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
        if (ok) {
            auto subTopic = [&](const char *tp) {
                if (!tp || !tp[0] || h.mqtt_reset) return;
                char copy[HAUS_HUB_MQTT_TOPIC_MAX]{}; copyStr(copy, sizeof copy, tp);
                if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
                const bool s = haus_mqtt_subscribe(cli, copy, 1U);
                if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
                if (!s) h.mqtt_reset = true;
            };
            for (std::size_t idx = 0U; idx < std::size(h.device_meta); ++idx) {
                if (h.mqtt_reset) break;
                const auto *m = h.device_meta[idx];
                if (!m || !m->in_use || !m->mqtt_topics) continue;
                char copies[3][HAUS_HUB_MQTT_TOPIC_MAX]{};
                copyStr(copies[0], sizeof copies[0], m->mqtt_topics->state_topic);
                copyStr(copies[1], sizeof copies[1], m->mqtt_topics->avail_topic);
                copyStr(copies[2], sizeof copies[2], m->mqtt_topics->level_state_topic);
                for (unsigned j = 0U; j < 3U && !h.mqtt_reset; ++j) subTopic(copies[j]);
            }
            if (h.mqtt_cfg.discovery_enabled && !h.mqtt_reset) {
                char df1[48]{}, df2[48]{};
                const char *dp = h.mqtt_cfg.discovery_prefix[0] ? h.mqtt_cfg.discovery_prefix : "homeassistant";
                std::snprintf(df1, sizeof df1, "%s/+/+/config", dp);
                std::snprintf(df2, sizeof df2, "%s/+/+/+/config", dp);
                subTopic(df1); subTopic(df2);
            }
        }
        h.mqtt_busy = false;
        if (!ok || h.mqtt_reset) { releaseMqtt(h); scheduleMqttReconnect(h, nowMs); }
        else {
            h.mqtt_cfg.connected = true;
            h.mqtt_cfg.backoff_failures = 0U;
            h.mqtt_cfg.last_activity_ms = nowMs;
            h.mqtt_cfg.next_ping_ms = nowMs + (static_cast<std::uint64_t>(cli->keepalive_s) * 500ULL);
            setMqttPushHealthAll(h, true);
        }
        return;
    }
    h.mqtt_cfg.in_drain = true;
    for (unsigned i = 0U; i < 8U; ++i) {
        haus_mqtt_message_t msg{};
        h.mqtt_busy = true;
        if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
        const int rc = haus_mqtt_poll_nonblock(h.mqtt, &msg);
        if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
        h.mqtt_busy = false;
        if (h.mqtt_reset || rc < 0) { h.mqtt_cfg.in_drain = false; releaseMqtt(h); scheduleMqttReconnect(h, nowMs); return; }
        if (rc == 0) break;
        h.mqtt_cfg.last_activity_ms = nowMs;
        dispatchMqttMsg(h, msg, nowMs, apply);
    }
    h.mqtt_cfg.in_drain = false;
    if (h.mqtt_cfg.resub_pending && h.mqtt && h.mqtt->connected) {
        h.mqtt_cfg.resub_pending = false;
        for (const auto *m : h.device_meta) {
            if (!h.mqtt || !h.mqtt->connected) break;
            if (m && m->in_use && m->mqtt_topics) mqttSubscribeNewDevice(h, *m);
        }
    }
    if (h.mqtt && h.mqtt->connected && nowMs >= h.mqtt_cfg.next_ping_ms) {
        h.mqtt_busy = true;
        if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
        const bool pong = haus_mqtt_ping(h.mqtt);
        if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
        h.mqtt_busy = false;
        if (!pong || h.mqtt_reset) { releaseMqtt(h); scheduleMqttReconnect(h, nowMs); return; }
        h.mqtt_cfg.last_activity_ms = nowMs;
        h.mqtt_cfg.next_ping_ms = nowMs + (static_cast<std::uint64_t>(h.mqtt->keepalive_s) * 500ULL);
    }
}

} // namespace haus::hub_detail
