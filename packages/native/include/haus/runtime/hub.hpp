/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal C++23 helpers for haus_hub_t persistence serialization and real device polling/control.
 * Header-only, no exceptions, no RTTI, no heap allocation in serialization paths.
 */

#pragma once

#include "haus/runtime/hub.h"

#include "haus/crypto/secure.hpp"
#include "haus/net/esphome.h"
#include "haus/net/http.h"
#include "haus/net/lan.h"
#include "haus/net/tuya.h"
#include "haus/wire/le.hpp"
#include "haus/wire/text.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::hub_detail {

inline std::size_t boundedLen(const char *s, std::size_t max) {
    if (s == nullptr) return 0U;
    std::size_t n = 0U;
    while (n < max && s[n] != '\0') ++n;
    return n;
}

inline void copyStr(char *dst, std::size_t cap, const char *src) {
    std::memset(dst, 0, cap);
    if (src == nullptr || cap == 0U) return;
    const std::size_t n = boundedLen(src, cap - 1U);
    std::memcpy(dst, src, n);
}

inline void makeIdKey(char out[24], const char *prefix, std::uint32_t id) {
    std::snprintf(out, 24U, "%s%lu", prefix, static_cast<unsigned long>(id));
}

inline bool isAllZero(const std::uint8_t *p, std::size_t n) {
    std::uint8_t acc = 0U;
    for (std::size_t i = 0U; i < n; ++i) acc |= p[i];
    return acc == 0U;
}

inline bool loadCredential(const haus_hub_t &hub, std::uint32_t devId, std::uint8_t *out, std::size_t cap,
                           std::size_t &outLen) {
    char key[24];
    makeIdKey(key, "dev:", devId);
    return haus_domain_get(&hub.store, HAUS_REC_CREDENTIAL, key, out, cap, &outLen, nullptr) == HAUS_STORE_OK;
}

/* Compact binary encoding for a persisted device record (224 bytes). */
inline constexpr std::size_t kDevRecBytes = 224U;

inline bool isMatterProto(std::uint8_t proto) {
    return proto == HAUS_PROTO_MATTER_WIFI || proto == HAUS_PROTO_MATTER_EXT_THREAD;
}

inline void encodeDevice(const haus_local_device_t &d, const haus_hub_device_meta_t &m,
                         std::array<std::uint8_t, kDevRecBytes> &buf) {
    buf.fill(0U);
    wire::put32(buf, 0U, d.device_id);
    buf[4] = d.proto;
    buf[5] = d.addr.family;
    wire::put16(buf, 6U, d.addr.port);
    std::memcpy(buf.data() + 8U, d.addr.bytes, 16U);
    wire::put32(buf, 24U, d.addr.scope_id);
    std::memcpy(buf.data() + 28U, d.stable_id, HAUS_STABLE_ID_BYTES); // 28..51
    std::memcpy(buf.data() + 52U, m.name, HAUS_HUB_NAME_MAX);         // 52..83
    std::memcpy(buf.data() + 84U, m.room_id, HAUS_HUB_ROOM_ID_MAX);   // 84..107
    buf[108] = m.channel;
    buf[109] = m.proto_ver;
    buf[110] = m.has_credential ? 1U : 0U;
    if (isMatterProto(d.proto)) {
        wire::put32(buf, 112U, m.matter_device_type);
        wire::put32(buf, 116U, m.matter_cap_mask);
        wire::put16(buf, 120U, m.matter_endpoint_id);
        wire::put64(buf, 128U, m.matter_node_id);
    } else {
        wire::put64(buf, 112U, m.hap_aid);
        wire::put64(buf, 120U, m.hap_iid);
    }
    if (m.mqtt_topics != nullptr) {
        std::memcpy(buf.data() + 136U, m.mqtt_topics->cmd_topic, 44U);
        std::memcpy(buf.data() + 180U, m.mqtt_topics->state_topic, 44U);
    }
}

inline bool decodeDevice(std::span<const std::uint8_t> in, haus_local_device_t &d, haus_hub_device_meta_t &m) {
    if (in.size() != kDevRecBytes) return false;
    std::memset(&d, 0, sizeof d);
    std::memset(&m, 0, sizeof m);
    d.in_use = 1U;
    d.device_id = wire::get32(in, 0U);
    d.proto = in[4];
    d.addr.family = in[5];
    d.addr.port = wire::get16(in, 6U);
    std::memcpy(d.addr.bytes, in.data() + 8U, 16U);
    d.addr.scope_id = wire::get32(in, 24U);
    std::memcpy(d.stable_id, in.data() + 28U, HAUS_STABLE_ID_BYTES);
    d.stable_id[HAUS_STABLE_ID_BYTES - 1U] = '\0';
    m.in_use = true;
    m.device_id = d.device_id;
    std::memcpy(m.name, in.data() + 52U, HAUS_HUB_NAME_MAX);
    m.name[HAUS_HUB_NAME_MAX - 1U] = '\0';
    std::memcpy(m.room_id, in.data() + 84U, HAUS_HUB_ROOM_ID_MAX);
    m.room_id[HAUS_HUB_ROOM_ID_MAX - 1U] = '\0';
    m.channel = in[108];
    m.proto_ver = in[109];
    m.has_credential = in[110] != 0U;
    if (isMatterProto(d.proto)) {
        m.matter_device_type = wire::get32(in, 112U);
        m.matter_cap_mask = wire::get32(in, 116U);
        m.matter_endpoint_id = wire::get16(in, 120U);
        if (m.matter_endpoint_id == 0U) m.matter_endpoint_id = m.channel != 0U ? m.channel : 1U;
        m.matter_node_id = wire::get64(in, 128U);
    } else {
        m.hap_aid = wire::get64(in, 112U);
        m.hap_iid = wire::get64(in, 120U);
    }
    if (in[136] != 0U || in[180] != 0U) {
        m.mqtt_topics = static_cast<haus_hub_mqtt_topics_t *>(std::calloc(1U, sizeof(haus_hub_mqtt_topics_t)));
        if (m.mqtt_topics == nullptr) return false;
        std::memcpy(m.mqtt_topics->cmd_topic, in.data() + 136U, 44U);
        m.mqtt_topics->cmd_topic[44] = '\0';
        std::memcpy(m.mqtt_topics->state_topic, in.data() + 180U, 44U);
        m.mqtt_topics->state_topic[44] = '\0';
    }
    if (d.device_id == 0U) {
        std::free(m.mqtt_topics);
        m.mqtt_topics = nullptr;
        return false;
    }
    return true;
}

inline bool parseBoolField(std::string_view body, std::string_view key, bool &out) {
    char pat[32];
    const int n = std::snprintf(pat, sizeof pat, "\"%.*s\":", static_cast<int>(key.size()), key.data());
    if (n <= 0 || static_cast<std::size_t>(n) >= sizeof pat) return false;
    const std::size_t pos = wire::find(body, std::string_view(pat, static_cast<std::size_t>(n)));
    if (pos == wire::npos) return false;
    std::size_t i = pos + static_cast<std::size_t>(n);
    while (i < body.size() && (body[i] == ' ' || body[i] == '\t')) ++i;
    if (i + 4U <= body.size() && body[i] == 't' && body[i + 1U] == 'r' && body[i + 2U] == 'u' && body[i + 3U] == 'e') {
        out = true;
        return true;
    }
    if (i + 5U <= body.size() && body[i] == 'f' && body[i + 1U] == 'a' && body[i + 2U] == 'l' && body[i + 3U] == 's' &&
        body[i + 4U] == 'e') {
        out = false;
        return true;
    }
    if (i < body.size() && (body[i] == '1' || body[i] == '0')) {
        out = body[i] == '1';
        return true;
    }
    return false;
}

inline bool parseIntField(std::string_view body, std::string_view key, std::int32_t &out) {
    char pat[32];
    const int n = std::snprintf(pat, sizeof pat, "\"%.*s\":", static_cast<int>(key.size()), key.data());
    if (n <= 0 || static_cast<std::size_t>(n) >= sizeof pat) return false;
    const std::size_t pos = wire::find(body, std::string_view(pat, static_cast<std::size_t>(n)));
    if (pos == wire::npos) return false;
    const std::size_t i = pos + static_cast<std::size_t>(n);
    const auto v = wire::integer(std::string_view(body.data() + i, body.size() - i));
    if (!v.has_value()) return false;
    out = static_cast<std::int32_t>(*v);
    return true;
}

inline haus_sched_lane_t laneForProto(haus_local_proto_t proto) {
    switch (proto) {
    case HAUS_PROTO_MATTER_WIFI:
    case HAUS_PROTO_MATTER_EXT_THREAD: return HAUS_LANE_MATTER;
    case HAUS_PROTO_HAP_IP: return HAUS_LANE_HAP;
    case HAUS_PROTO_MQTT: return HAUS_LANE_MQTT;
    default: return HAUS_LANE_LAN;
    }
}

inline bool pollHttpOnOff(const haus_net_policy_t &policy, const haus_net_addr_t &addr, const char *path,
                          std::string_view boolKey, std::string_view levelKey, bool &outOn, bool &hasLevel,
                          std::int32_t &outLevel) {
    // Heap-allocate response (~4.1 KB) to stay within ESP32 4 KB main task stack.
    auto *resp = static_cast<haus_http_response_t *>(std::calloc(1U, sizeof(haus_http_response_t)));
    if (resp == nullptr) return false;
    bool ok = false;
    if (haus_http_request(&policy, &addr, "GET", path, nullptr, nullptr, 0U, nullptr, 1500U, resp) &&
        resp->status_code == 200) {
        const std::string_view body(resp->body, resp->body_len);
        if (parseBoolField(body, boolKey, outOn)) {
            hasLevel = !levelKey.empty() && parseIntField(body, levelKey, outLevel);
            ok = true;
        }
    }
    std::free(resp);
    return ok;
}

inline bool pollHapOnOff(const haus_hub_t &hub, const haus_local_device_t &dev, const haus_hub_device_meta_t &meta,
                         bool &outOn) {
    const haus_hap_peer_t *peer = nullptr;
    if (hub.hap_peers != nullptr) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i)
            if (hub.hap_peers[i].in_use && hub.hap_peers[i].device_id == dev.device_id) peer = &hub.hap_peers[i].peer;
    }
    if (!hub.hap_id_ready || peer == nullptr) return false;
    auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
    auto *sess = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
    struct ReadCtx {
        bool got = false;
        bool on = false;
    } rctx{};
    bool ok = false;
    if (work != nullptr && sess != nullptr) {
        haus_hap_error_t err{};
        if (haus_hap_pair_verify(&hub.policy, &dev.addr, &hub.hap_id, peer, work, HAUS_HAP_WORK_BYTES, nullptr, nullptr,
                                 sess, &err)) {
            const std::uint64_t ids[1][2] = {
                {meta.hap_aid == 0U ? 1U : meta.hap_aid, meta.hap_iid == 0U ? 10U : meta.hap_iid}};
            ok = haus_hap_read(
                     sess, ids, 1U,
                     [](void *c, const haus_hap_item_t *item) {
                         auto *rc = static_cast<ReadCtx *>(c);
                         if (item == nullptr || item->status != 0 || !item->has_value) return;
                         if (item->value.kind == HAUS_HAP_VALUE_BOOL) {
                             rc->on = item->value.flag;
                             rc->got = true;
                         } else if (item->value.kind == HAUS_HAP_VALUE_INT) {
                             rc->on = item->value.integer != 0;
                             rc->got = true;
                         }
                     },
                     &rctx, &err) &&
                 rctx.got;
            haus_hap_session_close(sess);
        }
    }
    if (work != nullptr) {
        crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
        std::free(work);
    }
    if (sess != nullptr) {
        crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
        std::free(sess);
    }
    if (ok) outOn = rctx.on;
    return ok;
}

inline bool execProtoCommand(haus_hub_t &hub, const haus_local_device_t &dev, const haus_hub_device_meta_t &meta,
                             std::uint16_t cmdId, std::int32_t arg) {
    const bool on = cmdId == HAUS_CMD_TOGGLE ? (dev.last_on_off == 0U) : (arg != 0);
    const auto level = static_cast<std::uint8_t>(arg < 0 ? 0 : (arg > 255 ? 255 : arg));
    switch (static_cast<haus_local_proto_t>(dev.proto)) {
    case HAUS_PROTO_WLED_HTTP:
        return haus_wled_set_state(&hub.policy, &dev.addr, cmdId == HAUS_CMD_SET_LEVEL ? (level > 0U) : on,
                                   cmdId == HAUS_CMD_SET_LEVEL ? level : 255U, nullptr);
    case HAUS_PROTO_SHELLY_GEN1:
        return haus_shelly_gen1_set_relay(&hub.policy, &dev.addr, meta.channel, on, nullptr);
    case HAUS_PROTO_SHELLY_GEN2:
        return haus_shelly_gen2_set_switch(&hub.policy, &dev.addr, meta.channel, on, nullptr);
    case HAUS_PROTO_MATTER_WIFI:
    case HAUS_PROTO_MATTER_EXT_THREAD: {
        const std::uint16_t ep = meta.matter_endpoint_id != 0U ? meta.matter_endpoint_id
                                                               : (meta.channel == 0U ? 1U : meta.channel);
        if (hub.matter.write_cmd != nullptr) {
            return hub.matter.write_cmd(hub.matter.ctx, meta.matter_node_id, ep,
                                        cmdId == HAUS_CMD_TOGGLE ? HAUS_CMD_SET_ON_OFF : cmdId,
                                        cmdId == HAUS_CMD_TOGGLE ? (on ? 1 : 0) : arg);
        }
        return hub.matter.write_on_off != nullptr &&
               hub.matter.write_on_off(hub.matter.ctx, meta.matter_node_id, ep, on);
    }
    case HAUS_PROTO_MQTT: {
        if (hub.mqtt == nullptr || !hub.mqtt->connected || meta.mqtt_topics == nullptr ||
            meta.mqtt_topics->cmd_topic[0] == '\0')
            return false;
        const char *pl = on ? "ON" : "OFF";
        return haus_mqtt_publish(hub.mqtt, meta.mqtt_topics->cmd_topic, reinterpret_cast<const std::uint8_t *>(pl),
                                 on ? 2U : 3U, 1U, false);
    }
    case HAUS_PROTO_HAP_IP: {
        const haus_hap_peer_t *peer = nullptr;
        if (hub.hap_peers != nullptr) {
            for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i)
                if (hub.hap_peers[i].in_use && hub.hap_peers[i].device_id == dev.device_id)
                    peer = &hub.hap_peers[i].peer;
        }
        if (!hub.hap_id_ready || peer == nullptr) return false;
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        auto *sess = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        bool ok = false;
        if (work != nullptr && sess != nullptr) {
            haus_hap_error_t err{};
            if (haus_hap_pair_verify(&hub.policy, &dev.addr, &hub.hap_id, peer, work, HAUS_HAP_WORK_BYTES, nullptr,
                                     nullptr, sess, &err)) {
                haus_hap_value_t val{};
                val.kind = HAUS_HAP_VALUE_BOOL;
                val.flag = on;
                ok = haus_hap_write(sess, meta.hap_aid == 0U ? 1U : meta.hap_aid,
                                    meta.hap_iid == 0U ? 10U : meta.hap_iid, &val, &err);
                haus_hap_session_close(sess);
            }
        }
        if (work != nullptr) {
            crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
            std::free(work);
        }
        if (sess != nullptr) {
            crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
            std::free(sess);
        }
        return ok;
    }
    case HAUS_PROTO_TUYA_LAN: {
        // Security invariant (§12): NEVER use a hardcoded all-zero key in production.
        std::array<std::uint8_t, 16> key{};
        std::size_t klen = 0U;
        if (!loadCredential(hub, dev.device_id, key.data(), key.size(), klen) || klen != 16U ||
            isAllZero(key.data(), 16U)) {
            crypto::zeroize(key);
            return false;
        }
        const haus_tuya_ver_t ver = meta.proto_ver == 34U ? HAUS_TUYA_V34 : HAUS_TUYA_V33;
        const bool ok = haus_tuya_lan_send_dps(&hub.policy, &dev.addr, dev.stable_id, key.data(), ver,
                                               on ? "{\"1\":true}" : "{\"1\":false}", 1500U);
        crypto::zeroize(key);
        return ok;
    }
    case HAUS_PROTO_GOVEE_LAN: return haus_govee_lan_set_power(&hub.policy, &dev.addr, on);
    case HAUS_PROTO_TPLINK_KASA: {
        char reply[128];
        return haus_tplink_kasa_cmd(&hub.policy, &dev.addr,
                                    on ? "{\"system\":{\"set_relay_state\":{\"state\":1}}}"
                                       : "{\"system\":{\"set_relay_state\":{\"state\":0}}}",
                                    1500U, reply, sizeof reply);
    }
    case HAUS_PROTO_SONOFF_LAN: return haus_sonoff_lan_switch(&hub.policy, &dev.addr, dev.stable_id, on, 1500U);
    case HAUS_PROTO_WIZ_UDP: return haus_wiz_set_pilot(&hub.policy, &dev.addr, on, 100U, 1500U);
    case HAUS_PROTO_YEELIGHT: return haus_yeelight_set_power(&hub.policy, &dev.addr, on, 1500U);
    case HAUS_PROTO_LIFX: return haus_lifx_set_power(&hub.policy, &dev.addr, on);
    case HAUS_PROTO_BLEBOX: return haus_blebox_set_state(&hub.policy, &dev.addr, on, 1500U);
    case HAUS_PROTO_ECHONET: {
        const std::uint8_t ac[3] = {0x01U, 0x30U, 0x01U};
        return haus_echonet_set_power(&hub.policy, &dev.addr, ac, on, 1500U);
    }
    case HAUS_PROTO_ESPHOME: {
        std::array<std::uint8_t, 32> psk{};
        std::size_t plen = 0U;
        const bool hasPsk = loadCredential(hub, dev.device_id, psk.data(), psk.size(), plen) && plen == 32U;
        haus_esphome_client_t cli{};
        haus_esphome_init(&cli);
        bool ok = false;
        if (haus_esphome_connect(&cli, &hub.policy, &dev.addr, "haus-hub", hasPsk ? psk.data() : nullptr, 1500U)) {
            ok = haus_esphome_switch_cmd(&cli, static_cast<std::uint32_t>(meta.channel), on);
            haus_esphome_close(&cli);
        }
        crypto::zeroize(psk);
        return ok;
    }
    default: return false;
    }
}

} // namespace haus::hub_detail
