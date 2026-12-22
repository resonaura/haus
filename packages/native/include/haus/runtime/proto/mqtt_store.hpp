/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Persistent MQTT broker configuration (v1 156 B + companion TLS/discovery ext) and
 * per-device extended topic persistence ("mq:<id>") for haus_hub_t.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/net/mqtt.hpp"
#include "haus/runtime/alloc.hpp"
#include "haus/runtime/hub.hpp"

#include <array>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::hub_detail {

// v1 156-byte encrypted broker+password record (keeps full OTA rollback & legacy 92-byte compat).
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
        const auto st = haus_domain_get(&h.store, HAUS_REC_CREDENTIAL, "mqtt", data.data() + legacy, 63U, &n, nullptr);
        return st == HAUS_STORE_ERR_NOT_FOUND ? HAUS_STORE_OK : st;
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
        h.mqtt_cfg.connected = false;
        h.mqtt_cfg.backoff_failures = 0U;
        h.mqtt_cfg.next_reconnect_ms = now;
        if (h.mqtt_cfg.keepalive_s == 0U) h.mqtt_cfg.keepalive_s = 30U;
    }
};

// Companion TLS/discovery metadata bound to broker identity (family+port+bytes+user).
struct MqttExtRecord {
    static constexpr std::size_t kSize = 180U; // 'M','Q',1,flags(1),ka(2),bind(54),host(64),pin(32),dpfx(24)
    static bool bindMatches(const haus_hub_mqtt_cfg_t &c, const std::uint8_t *b) {
        if (b[0] != c.broker.family || wire::get16(std::span<const std::uint8_t>(b, 54U), 2U) != c.broker.port)
            return false;
        return std::memcmp(b + 4U, c.broker.bytes, 16U) == 0 && std::memcmp(b + 20U, c.username, 32U) == 0;
    }
    static void writeBind(const haus_hub_mqtt_cfg_t &c, std::uint8_t *b) {
        std::memset(b, 0, 54U);
        b[0] = c.broker.family;
        wire::put16(std::span<std::uint8_t>(b, 54U), 2U, c.broker.port);
        std::memcpy(b + 4U, c.broker.bytes, 16U);
        std::memcpy(b + 20U, c.username, 32U);
    }
    static void load(haus_hub_t &h) {
        if (!h.store.mounted || !h.mqtt_cfg.configured) return;
        std::array<std::uint8_t, kSize> buf{};
        std::size_t n = 0U;
        if (haus_domain_get(&h.store, HAUS_REC_INTEGRATION, "mqtt_ext", buf.data(), buf.size(), &n, nullptr) !=
                HAUS_STORE_OK ||
            n != kSize || buf[0] != 'M' || buf[1] != 'Q' || buf[2] != 1U || !bindMatches(h.mqtt_cfg, buf.data() + 6U))
            return;
        const std::uint8_t flags = buf[3];
        h.mqtt_cfg.use_tls = (flags & 0x01U) != 0U;
        h.mqtt_cfg.has_tls_pin = (flags & 0x02U) != 0U;
        h.mqtt_cfg.has_ca_pem = (flags & 0x04U) != 0U;
        h.mqtt_cfg.discovery_enabled = (flags & 0x08U) != 0U;
        const std::uint16_t ka = wire::get16(buf, 4U);
        h.mqtt_cfg.keepalive_s = ka >= 5U ? ka : 30U;
        std::memcpy(h.mqtt_cfg.tls_hostname, buf.data() + 60U, HAUS_HUB_MQTT_HOST_MAX);
        h.mqtt_cfg.tls_hostname[HAUS_HUB_MQTT_HOST_MAX - 1U] = '\0';
        std::memcpy(h.mqtt_cfg.tls_pin, buf.data() + 124U, 32U);
        std::memcpy(h.mqtt_cfg.discovery_prefix, buf.data() + 156U, HAUS_HUB_MQTT_DISC_PFX_MAX);
        h.mqtt_cfg.discovery_prefix[HAUS_HUB_MQTT_DISC_PFX_MAX - 1U] = '\0';
    }
    static bool save(haus_hub_t &h, const haus_hub_mqtt_cfg_t &c) {
        if (!h.store.mounted) return true;
        std::array<std::uint8_t, kSize> buf{};
        buf[0] = 'M'; buf[1] = 'Q'; buf[2] = 1U;
        buf[3] = static_cast<std::uint8_t>((c.use_tls ? 1U : 0U) | (c.has_tls_pin ? 2U : 0U) |
                                           (c.has_ca_pem ? 4U : 0U) | (c.discovery_enabled ? 8U : 0U));
        wire::put16(buf, 4U, c.keepalive_s ? c.keepalive_s : 30U);
        writeBind(c, buf.data() + 6U);
        std::memcpy(buf.data() + 60U, c.tls_hostname, HAUS_HUB_MQTT_HOST_MAX);
        std::memcpy(buf.data() + 124U, c.tls_pin, 32U);
        std::memcpy(buf.data() + 156U, c.discovery_prefix, HAUS_HUB_MQTT_DISC_PFX_MAX);
        return haus_domain_put(&h.store, HAUS_REC_INTEGRATION, "mqtt_ext", buf.data(), buf.size(), false, nullptr) ==
               HAUS_STORE_OK;
    }
    static bool save(haus_hub_t &h) { return save(h, h.mqtt_cfg); }
};

// Extended per-device MQTT topic & capability record in HAUS_REC_ENDPOINT ("mq:<id>").
inline bool saveMqttDeviceExt(haus_hub_t &h, std::uint32_t devId, const haus_hub_mqtt_topics_t &t) {
    if (!h.store.mounted) return true;
    std::array<std::uint8_t, 8U + 5U * HAUS_HUB_MQTT_TOPIC_MAX> rec{};
    rec[0] = 'M'; rec[1] = 'D'; rec[2] = 1U; rec[3] = t.qos <= 1U ? t.qos : 1U;
    wire::put32(rec, 4U, t.cap_mask);
    std::memcpy(rec.data() + 8U, t.cmd_topic, HAUS_HUB_MQTT_TOPIC_MAX);
    std::memcpy(rec.data() + 8U + HAUS_HUB_MQTT_TOPIC_MAX, t.state_topic, HAUS_HUB_MQTT_TOPIC_MAX);
    std::memcpy(rec.data() + 8U + 2U * HAUS_HUB_MQTT_TOPIC_MAX, t.avail_topic, HAUS_HUB_MQTT_TOPIC_MAX);
    std::memcpy(rec.data() + 8U + 3U * HAUS_HUB_MQTT_TOPIC_MAX, t.level_cmd_topic, HAUS_HUB_MQTT_TOPIC_MAX);
    std::memcpy(rec.data() + 8U + 4U * HAUS_HUB_MQTT_TOPIC_MAX, t.level_state_topic, HAUS_HUB_MQTT_TOPIC_MAX);
    char key[24]{};
    makeIdKey(key, "mq:", devId);
    return haus_domain_put(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), false, nullptr) == HAUS_STORE_OK;
}

inline void loadMqttDeviceExt(haus_hub_t &h, std::uint32_t devId, haus_hub_device_meta_t &meta) {
    if (!h.store.mounted) return;
    std::array<std::uint8_t, 8U + 5U * HAUS_HUB_MQTT_TOPIC_MAX> rec{};
    std::size_t n = 0U;
    char key[24]{};
    makeIdKey(key, "mq:", devId);
    if (haus_domain_get(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), &n, nullptr) != HAUS_STORE_OK ||
        n != rec.size() || rec[0] != 'M' || rec[1] != 'D' || rec[2] != 1U)
        return;
    if (meta.mqtt_topics == nullptr) {
        meta.mqtt_topics = static_cast<haus_hub_mqtt_topics_t *>(std::calloc(1U, sizeof(haus_hub_mqtt_topics_t)));
        if (meta.mqtt_topics == nullptr) return;
    }
    auto &t = *meta.mqtt_topics;
    t.qos = rec[3] <= 1U ? rec[3] : 1U;
    t.cap_mask = wire::get32(rec, 4U);
    auto cp = [&](char dst[HAUS_HUB_MQTT_TOPIC_MAX], std::size_t off) {
        std::memcpy(dst, rec.data() + off, HAUS_HUB_MQTT_TOPIC_MAX);
        dst[HAUS_HUB_MQTT_TOPIC_MAX - 1U] = '\0';
    };
    cp(t.cmd_topic, 8U);
    cp(t.state_topic, 8U + HAUS_HUB_MQTT_TOPIC_MAX);
    cp(t.avail_topic, 8U + 2U * HAUS_HUB_MQTT_TOPIC_MAX);
    cp(t.level_cmd_topic, 8U + 3U * HAUS_HUB_MQTT_TOPIC_MAX);
    cp(t.level_state_topic, 8U + 4U * HAUS_HUB_MQTT_TOPIC_MAX);
}

inline void setMqttPushHealthAll(haus_hub_t &h, bool healthy) {
    for (const auto &d : h.devices.slots)
        if (d.in_use != 0U && d.proto == HAUS_PROTO_MQTT) haus_poll_set_push_health(&h.sched, d.device_id, healthy);
}

inline bool persistMqttConfig(haus_hub_t &h, const haus_net_addr_t &broker, const char *username, const char *password,
                              const char *topicPrefix, bool keepExt = false) {
    if (h.mqtt_busy || broker.port == 0U || boundedLen(username, 32U) >= 32U ||
        boundedLen(topicPrefix, 32U) >= 32U || boundedLen(password, 64U) >= 64U ||
        (!h.store.mounted && password && *password))
        return false;
#if defined(HAUS_PROD_BUILD) && HAUS_PROD_BUILD
    // Protected builds must never persist or send MQTT passwords over plaintext.
    if (!keepExt && password && *password) return false;
#endif
    MqttRecord next;
    auto &buf = next.data;
    buf[0] = broker.family; buf[1] = 1U;
    wire::put16(buf, 2U, broker.port);
    std::memcpy(buf.data() + 4U, broker.bytes, 16U);
    wire::put32(buf, 20U, broker.scope_id);
    copyStr(reinterpret_cast<char *>(buf.data() + 24U), 32U, username);
    copyStr(reinterpret_cast<char *>(buf.data() + 56U), 32U, topicPrefix);
    bool sameBrokerUser = false;
    if (!password && h.mqtt_cfg.configured && h.store.mounted) {
        MqttRecord prev;
        if (prev.read(h) != HAUS_STORE_OK) return false;
        sameBrokerUser = buf[0] == prev.data[0] && !std::memcmp(buf.data() + 2U, prev.data.data() + 2U, 54U);
        if (sameBrokerUser) copyStr(next.password(), 64U, prev.password());
    } else copyStr(next.password(), 64U, password);
    if (h.store.mounted &&
        haus_domain_put(&h.store, HAUS_REC_INTEGRATION, "mqtt", buf.data(), buf.size(), true, nullptr) != HAUS_STORE_OK)
        return false;
    releaseMqtt(h);
    if (!sameBrokerUser && !keepExt) {
        if (h.store.mounted) {
            (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt_ext", nullptr);
            (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca", nullptr);
        }
        h.mqtt_cfg.use_tls = h.mqtt_cfg.has_tls_pin = h.mqtt_cfg.has_ca_pem = false;
        std::memset(h.mqtt_cfg.tls_hostname, 0, sizeof h.mqtt_cfg.tls_hostname);
        std::memset(h.mqtt_cfg.tls_pin, 0, sizeof h.mqtt_cfg.tls_pin);
    }
    next.publish(h, h.clock.mono_ms);
    return true;
}

inline bool persistMqttConfigEx(haus_hub_t &h, const haus_hub_mqtt_ext_t &cfg) {
    if (h.mqtt_busy || cfg.broker.port == 0U || boundedLen(cfg.username, 32U) >= 32U ||
        boundedLen(cfg.topic_prefix, 32U) >= 32U || boundedLen(cfg.password, 64U) >= 64U ||
        (!h.store.mounted && cfg.password && *cfg.password) ||
        boundedLen(cfg.tls_hostname, HAUS_HUB_MQTT_HOST_MAX) >= HAUS_HUB_MQTT_HOST_MAX ||
        boundedLen(cfg.discovery_prefix, HAUS_HUB_MQTT_DISC_PFX_MAX) >= HAUS_HUB_MQTT_DISC_PFX_MAX ||
        cfg.ca_pem_len > HAUS_HUB_MQTT_CA_MAX)
        return false;
    if (cfg.discovery_enabled) {
        const char *dp = (cfg.discovery_prefix && cfg.discovery_prefix[0]) ? cfg.discovery_prefix : "homeassistant";
        if (!mqtt::topicName(dp)) return false;
    }
    const bool hasCa = cfg.ca_pem != nullptr && cfg.ca_pem_len > 0U;
    if (cfg.use_tls && !cfg.has_tls_pin && !hasCa) return false;
#if defined(HAUS_PROD_BUILD) && HAUS_PROD_BUILD
    // Protected builds prohibit MQTT credentials over non-TLS transport.
    if (!cfg.use_tls && cfg.password && *cfg.password) return false;
#endif
    // Prepare next TLS/discovery metadata and back up existing flash records so any partial
    // failure rolls back cleanly without downgrading the prior broker to plaintext.
    haus_hub_mqtt_cfg_t nextCfg = h.mqtt_cfg;
    nextCfg.broker = cfg.broker;
    copyStr(nextCfg.username, sizeof nextCfg.username, cfg.username);
    copyStr(nextCfg.topic_prefix, sizeof nextCfg.topic_prefix, cfg.topic_prefix);
    nextCfg.use_tls = cfg.use_tls;
    nextCfg.has_tls_pin = cfg.use_tls && cfg.has_tls_pin;
    nextCfg.has_ca_pem = cfg.use_tls && hasCa;
    nextCfg.discovery_enabled = cfg.discovery_enabled;
    nextCfg.keepalive_s = cfg.keepalive_s >= 5U ? cfg.keepalive_s : 30U;
    copyStr(nextCfg.tls_hostname, sizeof nextCfg.tls_hostname, cfg.use_tls ? cfg.tls_hostname : "");
    if (nextCfg.has_tls_pin) std::memcpy(nextCfg.tls_pin, cfg.tls_pin, 32U);
    else std::memset(nextCfg.tls_pin, 0, sizeof nextCfg.tls_pin);
    copyStr(nextCfg.discovery_prefix, sizeof nextCfg.discovery_prefix,
            (cfg.discovery_prefix && cfg.discovery_prefix[0]) ? cfg.discovery_prefix : "homeassistant");
    const bool savedHasCa = h.mqtt_cfg.has_ca_pem;
    std::array<std::uint8_t, MqttExtRecord::kSize> prevExt{};
    std::size_t prevExtLen = 0U;
    bool hadPrevExt = false, hadPrevCa = false;
    std::uint8_t *prevCa = nullptr;
    std::size_t prevCaLen = 0U;
    auto restorePrev = [&]() {
        if (!h.store.mounted) return;
        if (hadPrevExt) (void)haus_domain_put(&h.store, HAUS_REC_INTEGRATION, "mqtt_ext", prevExt.data(), prevExtLen, false, nullptr);
        else (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt_ext", nullptr);
        if (hadPrevCa && prevCa) (void)haus_domain_put(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca", prevCa, prevCaLen, false, nullptr);
        else if (hasCa) (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca", nullptr);
    };
    if (h.store.mounted) {
        hadPrevExt = haus_domain_get(&h.store, HAUS_REC_INTEGRATION, "mqtt_ext", prevExt.data(), prevExt.size(),
                                     &prevExtLen, nullptr) == HAUS_STORE_OK && prevExtLen == prevExt.size();
        if (savedHasCa) {
            prevCa = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HUB_MQTT_CA_MAX));
            if (prevCa == nullptr) return false; // Fail closed: cannot guarantee CA rollback without backup buffer.
            hadPrevCa = haus_domain_get(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca", prevCa, HAUS_HUB_MQTT_CA_MAX,
                                        &prevCaLen, nullptr) == HAUS_STORE_OK && prevCaLen > 0U;
        }
        if (hasCa && haus_domain_put(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca",
                                     reinterpret_cast<const std::uint8_t *>(cfg.ca_pem), cfg.ca_pem_len, false,
                                     nullptr) != HAUS_STORE_OK) {
            std::free(prevCa);
            return false;
        }
        if (!MqttExtRecord::save(h, nextCfg)) {
            restorePrev();
            std::free(prevCa);
            return false;
        }
    }
    if (!persistMqttConfig(h, cfg.broker, cfg.username, cfg.password, cfg.topic_prefix, true)) {
        restorePrev();
        std::free(prevCa);
        return false;
    }
    std::free(prevCa);
    if (h.store.mounted && !hasCa) {
        (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca", nullptr);
    }
    // Preserve session_gen increment and cleared op_ring performed by releaseMqtt() inside persistMqttConfig().
    nextCfg.session_gen = h.mqtt_cfg.session_gen;
    std::memset(nextCfg.op_ring, 0, sizeof nextCfg.op_ring);
    nextCfg.op_head = 0U;
    nextCfg.op_count = 0U;
    h.mqtt_cfg = nextCfg;
    h.mqtt_cfg.configured = true;
    h.mqtt_cfg.connected = false;
    h.mqtt_cfg.backoff_failures = 0U;
    h.mqtt_cfg.next_reconnect_ms = h.clock.mono_ms;
    return true;
}

inline bool clearMqttConfig(haus_hub_t &h) {
    if (h.mqtt_busy) return false;
    releaseMqtt(h);
    if (h.store.mounted) {
        (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt", nullptr);
        (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt_ext", nullptr);
        (void)haus_domain_delete(&h.store, HAUS_REC_INTEGRATION, "mqtt_ca", nullptr);
        (void)haus_domain_delete(&h.store, HAUS_REC_CREDENTIAL, "mqtt", nullptr);
    }
    setMqttPushHealthAll(h, false);
    std::memset(&h.mqtt_cfg, 0, sizeof h.mqtt_cfg);
    return true;
}

} // namespace haus::hub_detail
