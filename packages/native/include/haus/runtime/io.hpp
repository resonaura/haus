/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Two-phase lock-free-I/O snapshot & protocol execution helpers for haus_hub_t (Wave 2D §7/§15).
 * Phase 1 (brief hub lock): snapshot immutable target fields & credentials into haus_hub_io_target_t.
 * Phase 2 (UNLOCKED): execute blocking LAN/HAP/Matter/Tuya/ESPHome I/O on bounded worker lanes.
 * Phase 3 (brief hub lock): commit completion, state updates, adaptive poll metrics, and live events.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/matter/caps.hpp"
#include "haus/runtime/alloc.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/runtime/hap_io.hpp"
#include "haus/runtime/proto/esphome.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>

namespace haus::hub_detail {

inline bool snapshotIoTarget(const haus_hub_t &hub, std::uint32_t devId, haus_hub_io_target_t &out) {
    std::memset(&out, 0, sizeof out);
    const haus_local_device_t *dev = nullptr;
    for (const auto &d : hub.devices.slots) {
        if (d.in_use != 0U && d.device_id == devId) {
            dev = &d;
            break;
        }
    }
    const auto *meta = findMetaConst(hub, devId);
    if (dev == nullptr || meta == nullptr) return false;

    out.valid = true;
    out.device_id = devId;
    out.proto = dev->proto;
    out.channel = meta->channel;
    out.proto_ver = meta->proto_ver;
    out.last_on_off = dev->last_on_off;
    if (meta->optimistic_mask & (1U << HAUS_PROP_ON_OFF))
        for (const auto &slot : hub.state.slots)
            if (slot.in_use && slot.endpoint_id == devId) out.last_on_off = slot.desired[HAUS_PROP_ON_OFF] != 0;
    out.policy = hub.policy;
    out.addr = dev->addr;
    std::memcpy(out.stable_id, dev->stable_id, sizeof out.stable_id);
    if (isMatterProto(dev->proto)) {
        out.matter_node_id = meta->matter_node_id;
        out.matter_device_type = meta->matter_device_type;
        out.matter_cap_mask = meta->matter_cap_mask != 0U ? meta->matter_cap_mask : haus::matter::kCapOnOff;
        out.matter_endpoint_id =
            meta->matter_endpoint_id != 0U ? meta->matter_endpoint_id : (meta->channel != 0U ? meta->channel : 1U);
        out.matter = hub.matter;
    } else {
        out.hap_aid = meta->hap_aid;
        out.hap_iid = meta->hap_iid;
    }
    if (meta->has_credential && (dev->proto == HAUS_PROTO_TUYA_LAN || dev->proto == HAUS_PROTO_ESPHOME)) {
        std::size_t clen = 0U;
        if (loadCredential(hub, devId, out.credential, sizeof out.credential, clen)) {
            out.has_credential = true;
            out.credential_len = clen;
        }
    }
    if (dev->proto == HAUS_PROTO_HAP_IP && hub.hap_id_ready && hub.hap_peers != nullptr) {
        const int peerIdx = findHapPeerIndex(hub, devId);
        if (peerIdx >= 0) {
            out.has_hap = true;
            out.hap_peer_idx = static_cast<std::uint8_t>(peerIdx);
            out.hap_needs_db_refresh = hub.hap_peers[peerIdx].needs_db_refresh;
            out.hap_subscribed = hub.hap_peers[peerIdx].subscribed;
            out.hap_id = hub.hap_id;
            out.hap_peer = hub.hap_peers[peerIdx].peer;
            out.hap_session = hub.hap_peers[peerIdx].session;
            if (meta->hap_bindings != nullptr) {
                out.hap_bindings = *meta->hap_bindings;
                out.has_hap_bindings = true;
            }
        }
    }
    if (dev->proto == HAUS_PROTO_MQTT && meta->mqtt_topics != nullptr) {
        if (meta->mqtt_topics->cmd_topic[0] != '\0' || meta->mqtt_topics->level_cmd_topic[0] != '\0') {
            out.has_mqtt_topic = true;
            copyStr(out.mqtt_cmd_topic, sizeof out.mqtt_cmd_topic, meta->mqtt_topics->cmd_topic);
            copyStr(out.mqtt_level_cmd_topic, sizeof out.mqtt_level_cmd_topic, meta->mqtt_topics->level_cmd_topic);
        }
        out.mqtt_cap_mask = meta->mqtt_topics->cap_mask;
    }
    if (dev->proto == HAUS_PROTO_ESPHOME && meta->esphome_binding != nullptr && hub.esphome_peers != nullptr) {
        const int pidx = findEsphomePeerIndex(hub, devId);
        if (pidx >= 0) {
            const auto &ps = hub.esphome_peers[pidx];
            out.has_esphome = true;
            out.esphome_peer_idx = static_cast<std::uint8_t>(pidx);
            out.esphome_kind = meta->esphome_binding->entity_kind;
            out.esphome_key = meta->esphome_binding->entity_key;
            out.esphome_cap_mask = meta->esphome_binding->cap_mask;
            out.esphome_has_psk = ps.has_psk;
            if (ps.has_psk) { std::memcpy(out.credential, ps.psk, 32U); out.has_credential = true; out.credential_len = 32U; }
            if (ps.has_password) copyStr(out.esphome_password, sizeof out.esphome_password, ps.password);
            out.esphome_session = ps.session;
        }
    }
    return true;
}

inline void zeroizeIoTarget(haus_hub_io_target_t &t) {
    crypto::zeroize(std::span<std::uint8_t>(t.credential, sizeof t.credential));
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(t.esphome_password), sizeof t.esphome_password));
    crypto::zeroize(std::span<std::uint8_t>(t.hap_id.seed, sizeof t.hap_id.seed));
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(&t.hap_peer), sizeof t.hap_peer));
    t.valid = false;
}

inline bool matterSupportsCommand(std::uint32_t capMask, std::uint16_t cmdId) {
    const std::uint32_t m = capMask != 0U ? capMask : haus::matter::kCapOnOff;
    switch (cmdId) {
    case HAUS_CMD_SET_ON_OFF:
    case HAUS_CMD_TOGGLE: return (m & haus::matter::kCapOnOff) != 0U;
    case HAUS_CMD_SET_LEVEL: return (m & haus::matter::kCapLevel) != 0U;
    case HAUS_CMD_SET_COLOR_TEMP: return (m & haus::matter::kCapColorTemp) != 0U;
    case HAUS_CMD_SET_COLOR_HSV: return (m & haus::matter::kCapColorHsv) != 0U;
    case HAUS_CMD_SET_COVER_POS: return (m & haus::matter::kCapCover) != 0U;
    case HAUS_CMD_SET_THERMOSTAT_TEMP:
    case HAUS_CMD_SET_THERMOSTAT_MODE: return (m & haus::matter::kCapThermostat) != 0U;
    case HAUS_CMD_SET_FAN_SPEED: return (m & haus::matter::kCapFan) != 0U;
    default: return false;
    }
}

inline haus_io_outcome_t execTargetCommandUnlocked(const haus_hub_io_target_t &t, std::uint16_t cmdId,
                                                   std::int32_t arg, std::uint32_t timeoutMs,
                                                   haus_hub_io_result_t *res = nullptr) {
    if (!t.valid) return HAUS_IO_FAIL_PERMANENT;
    const bool isMatter = isMatterProto(t.proto);
    if (!isMatter && t.proto != HAUS_PROTO_HAP_IP && t.proto != HAUS_PROTO_MQTT && t.proto != HAUS_PROTO_ESPHOME &&
        ((cmdId == HAUS_CMD_SET_LEVEL && t.proto != HAUS_PROTO_WLED_HTTP) ||
         (cmdId != HAUS_CMD_SET_LEVEL && cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE)))
        return HAUS_IO_FAIL_PERMANENT;
    const bool on = cmdId == HAUS_CMD_TOGGLE ? (t.last_on_off == 0U) : (arg != 0);
    const auto level = static_cast<std::uint8_t>(arg < 0 ? 0 : (arg > 255 ? 255 : arg));
    const std::uint32_t ioMs = timeoutMs > 0U && timeoutMs < 1500U ? timeoutMs : 1500U;

    switch (static_cast<haus_local_proto_t>(t.proto)) {
    case HAUS_PROTO_WLED_HTTP: {
        char body[64];
        const int blen = std::snprintf(body, sizeof body, "{\"on\":%s,\"bri\":%u}",
                                       (cmdId == HAUS_CMD_SET_LEVEL ? (level > 0U) : on) ? "true" : "false",
                                       static_cast<unsigned>(cmdId == HAUS_CMD_SET_LEVEL ? level : 255U));
        if (blen <= 0 || static_cast<std::size_t>(blen) >= sizeof body) return HAUS_IO_FAIL_PERMANENT;
        auto *resp = static_cast<haus_http_response_t *>(std::calloc(1U, sizeof(haus_http_response_t)));
        if (resp == nullptr) return HAUS_IO_ALLOC_FAILED;
        const bool ok = haus_http_request(&t.policy, &t.addr, "POST", "/json/state", "application/json", body,
                                          static_cast<std::size_t>(blen), nullptr, ioMs, resp);
        const int code = resp->status_code;
        std::free(resp);
        if (ok && code >= 200 && code < 300) return HAUS_IO_ACK;
        if (ok && code >= 400 && code < 500) return HAUS_IO_FAIL_PERMANENT;
        return HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_SHELLY_GEN1: {
        char path[64];
        std::snprintf(path, sizeof path, "/relay/%u?turn=%s", static_cast<unsigned>(t.channel), on ? "on" : "off");
        auto *resp = static_cast<haus_http_response_t *>(std::calloc(1U, sizeof(haus_http_response_t)));
        if (resp == nullptr) return HAUS_IO_ALLOC_FAILED;
        const bool ok = haus_http_request(&t.policy, &t.addr, "GET", path, nullptr, nullptr, 0U, nullptr, ioMs, resp);
        const int code = resp->status_code;
        std::free(resp);
        if (ok && code >= 200 && code < 300) return HAUS_IO_ACK;
        if (ok && code >= 400 && code < 500) return HAUS_IO_FAIL_PERMANENT;
        return HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_SHELLY_GEN2: {
        char body[64];
        const int blen = std::snprintf(body, sizeof body, "{\"id\":%u,\"on\":%s}", static_cast<unsigned>(t.channel),
                                       on ? "true" : "false");
        if (blen <= 0 || static_cast<std::size_t>(blen) >= sizeof body) return HAUS_IO_FAIL_PERMANENT;
        auto *resp = static_cast<haus_http_response_t *>(std::calloc(1U, sizeof(haus_http_response_t)));
        if (resp == nullptr) return HAUS_IO_ALLOC_FAILED;
        const bool ok = haus_http_request(&t.policy, &t.addr, "POST", "/rpc/Switch.Set", "application/json", body,
                                          static_cast<std::size_t>(blen), nullptr, ioMs, resp);
        const int code = resp->status_code;
        std::free(resp);
        if (ok && code >= 200 && code < 300) return HAUS_IO_ACK;
        if (ok && code >= 400 && code < 500) return HAUS_IO_FAIL_PERMANENT;
        return HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_MATTER_WIFI:
    case HAUS_PROTO_MATTER_EXT_THREAD: {
        if (!matterSupportsCommand(t.matter_cap_mask, cmdId)) return HAUS_IO_FAIL_PERMANENT;
        const std::uint16_t ep = t.matter_endpoint_id != 0U ? t.matter_endpoint_id : (t.channel == 0U ? 1U : t.channel);
        if (t.matter.write_cmd != nullptr) {
            const std::uint16_t effCmd = cmdId == HAUS_CMD_TOGGLE ? HAUS_CMD_SET_ON_OFF : cmdId;
            const std::int32_t effArg = cmdId == HAUS_CMD_TOGGLE ? (on ? 1 : 0) : arg;
            return t.matter.write_cmd(t.matter.ctx, t.matter_node_id, ep, effCmd, effArg) ? HAUS_IO_ACK
                                                                                           : HAUS_IO_TIMEOUT_AMBIGUOUS;
        }
        if ((cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) || t.matter.write_on_off == nullptr)
            return HAUS_IO_FAIL_PERMANENT;
        return t.matter.write_on_off(t.matter.ctx, t.matter_node_id, ep, on) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_HAP_IP: return execHapCommandUnlocked(t, cmdId, arg, on, res);
    case HAUS_PROTO_TUYA_LAN: {
        if (!t.has_credential || t.credential_len != 16U || isAllZero(t.credential, 16U)) return HAUS_IO_FAIL_PERMANENT;
        const haus_tuya_ver_t ver = t.proto_ver == 34U ? HAUS_TUYA_V34 : HAUS_TUYA_V33;
        return haus_tuya_lan_send_dps(&t.policy, &t.addr, t.stable_id, t.credential, ver,
                                      on ? "{\"1\":true}" : "{\"1\":false}", ioMs)
                   ? HAUS_IO_ACK
                   : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_GOVEE_LAN:
        return haus_govee_lan_set_power(&t.policy, &t.addr, on) ? HAUS_IO_ACK : HAUS_IO_FAIL_BEFORE_SEND;
    case HAUS_PROTO_TPLINK_KASA: {
        char reply[128];
        return haus_tplink_kasa_cmd(&t.policy, &t.addr,
                                    on ? "{\"system\":{\"set_relay_state\":{\"state\":1}}}"
                                       : "{\"system\":{\"set_relay_state\":{\"state\":0}}}",
                                    ioMs, reply, sizeof reply)
                   ? HAUS_IO_ACK
                   : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_SONOFF_LAN:
        return haus_sonoff_lan_switch(&t.policy, &t.addr, t.stable_id, on, ioMs) ? HAUS_IO_ACK
                                                                                 : HAUS_IO_TIMEOUT_AMBIGUOUS;
    case HAUS_PROTO_WIZ_UDP:
        return haus_wiz_set_pilot(&t.policy, &t.addr, on, 100U, ioMs) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    case HAUS_PROTO_YEELIGHT:
        return haus_yeelight_set_power(&t.policy, &t.addr, on, ioMs) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    case HAUS_PROTO_LIFX: return haus_lifx_set_power(&t.policy, &t.addr, on) ? HAUS_IO_ACK : HAUS_IO_FAIL_BEFORE_SEND;
    case HAUS_PROTO_BLEBOX:
        return haus_blebox_set_state(&t.policy, &t.addr, on, ioMs) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    case HAUS_PROTO_ECHONET: {
        const std::uint8_t ac[3] = {0x01U, 0x30U, 0x01U};
        return haus_echonet_set_power(&t.policy, &t.addr, ac, on, ioMs) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_ESPHOME: return execEsphomeCommandUnlocked(t, cmdId, arg, ioMs, res);
    case HAUS_PROTO_MQTT: {
        if (!t.has_mqtt_topic) return HAUS_IO_FAIL_PERMANENT;
        if (!t.mqtt_session || !t.mqtt_session->connected) return HAUS_IO_FAIL_BEFORE_SEND;
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE) {
            if (!t.mqtt_cmd_topic[0]) return HAUS_IO_FAIL_PERMANENT;
            const auto *data = reinterpret_cast<const std::uint8_t *>(on ? "ON" : "OFF");
            return haus_mqtt_publish(t.mqtt_session, t.mqtt_cmd_topic, data, on ? 2U : 3U, 1U, false)
                       ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
        }
        if (cmdId == HAUS_CMD_SET_LEVEL || cmdId == HAUS_CMD_SET_COVER_POS || cmdId == HAUS_CMD_SET_FAN_SPEED ||
            cmdId == HAUS_CMD_SET_COLOR_TEMP) {
            char buf[64]{};
            const char *topic = (cmdId == HAUS_CMD_SET_LEVEL && t.mqtt_level_cmd_topic[0]) ? t.mqtt_level_cmd_topic
                                                                                           : t.mqtt_cmd_topic;
            if (!topic[0]) return HAUS_IO_FAIL_PERMANENT;
            int n = 0;
            if (topic == t.mqtt_level_cmd_topic) {
                n = std::snprintf(buf, sizeof buf, "%u", static_cast<unsigned>(level));
            } else if (cmdId == HAUS_CMD_SET_LEVEL) {
                n = std::snprintf(buf, sizeof buf, "{\"state\":\"%s\",\"brightness\":%u}", level > 0U ? "ON" : "OFF",
                                  static_cast<unsigned>(level));
            } else if (cmdId == HAUS_CMD_SET_COLOR_TEMP) {
                n = std::snprintf(buf, sizeof buf, "{\"color_temp\":%ld}", static_cast<long>(arg));
            } else if (cmdId == HAUS_CMD_SET_COVER_POS) {
                n = std::snprintf(buf, sizeof buf, "{\"position\":%ld}", static_cast<long>(arg));
            } else {
                n = std::snprintf(buf, sizeof buf, "{\"speed\":%ld}", static_cast<long>(arg));
            }
            if (n <= 0 || static_cast<std::size_t>(n) >= sizeof buf) return HAUS_IO_FAIL_PERMANENT;
            return haus_mqtt_publish(t.mqtt_session, topic, reinterpret_cast<const std::uint8_t *>(buf),
                                     static_cast<std::size_t>(n), 1U, false)
                       ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
        }
        return HAUS_IO_FAIL_PERMANENT;
    }
    default: return HAUS_IO_FAIL_PERMANENT;
    }
}

inline haus_io_outcome_t pollTargetUnlocked(const haus_hub_io_target_t &t, haus_hub_io_result_t &res) {
    if (!t.valid) return HAUS_IO_FAIL_PERMANENT;
    char path[48];
    bool ok = false;
    switch (static_cast<haus_local_proto_t>(t.proto)) {
    case HAUS_PROTO_WLED_HTTP:
        ok = pollHttpOnOff(t.policy, t.addr, "/json/state", "on", "bri", res.on, res.has_level, res.level);
        break;
    case HAUS_PROTO_SHELLY_GEN1:
        std::snprintf(path, sizeof path, "/relay/%u", static_cast<unsigned>(t.channel));
        ok = pollHttpOnOff(t.policy, t.addr, path, "ison", "", res.on, res.has_level, res.level);
        break;
    case HAUS_PROTO_SHELLY_GEN2:
        std::snprintf(path, sizeof path, "/rpc/Switch.GetStatus?id=%u", static_cast<unsigned>(t.channel));
        ok = pollHttpOnOff(t.policy, t.addr, path, "output", "", res.on, res.has_level, res.level);
        break;
    case HAUS_PROTO_MATTER_WIFI:
    case HAUS_PROTO_MATTER_EXT_THREAD: {
        const std::uint16_t ep = t.matter_endpoint_id != 0U ? t.matter_endpoint_id : (t.channel == 0U ? 1U : t.channel);
        if (t.matter.read_state != nullptr) {
            haus_matter_read_result_t mr{};
            ok = t.matter.read_state(t.matter.ctx, t.matter_node_id, ep, t.matter_cap_mask, &mr) && mr.count > 0U;
            if (ok) {
                const std::uint8_t cnt = mr.count <= 4U ? mr.count : 4U;
                res.extra_count = cnt;
                for (std::uint8_t i = 0U; i < cnt; ++i) {
                    res.extra_props[i] = mr.props[i];
                    res.extra_vals[i] = mr.vals[i];
                    if (mr.props[i] == HAUS_PROP_ON_OFF) res.on = mr.vals[i] != 0;
                    else if (mr.props[i] == HAUS_PROP_LEVEL) {
                        res.has_level = true;
                        res.level = mr.vals[i];
                    } else if (mr.props[i] == HAUS_PROP_POWER_W) {
                        res.has_power = true;
                        res.power = mr.vals[i];
                    }
                }
            }
        } else {
            ok = t.matter.read_on_off != nullptr && t.matter.read_on_off(t.matter.ctx, t.matter_node_id, ep, &res.on);
        }
        break;
    }
    case HAUS_PROTO_HAP_IP:
        if (!t.has_hap) return HAUS_IO_FAIL_PERMANENT;
        ok = pollHapTargetUnlocked(t, res);
        break;
    case HAUS_PROTO_GOVEE_LAN: {
        haus_govee_status_t st{};
        ok = haus_govee_lan_query_status(&t.policy, &t.addr, 1500U, &st);
        if (ok) {
            res.on = st.on;
            res.has_level = true;
            res.level = st.brightness;
        }
        break;
    }
    case HAUS_PROTO_TUYA_LAN: {
        char body[256];
        if (t.has_credential && t.credential_len == 16U && !isAllZero(t.credential, 16U)) {
            const haus_tuya_ver_t ver = t.proto_ver == 34U ? HAUS_TUYA_V34 : HAUS_TUYA_V33;
            if (haus_tuya_lan_query_dps(&t.policy, &t.addr, t.stable_id, t.credential, ver, 1500U, body, sizeof body))
                ok = parseBoolField(body, "1", res.on);
        }
        break;
    }
    case HAUS_PROTO_HOMEWIZARD:
        if (haus_homewizard_read_power(&t.policy, &t.addr, 1500U, &res.power)) {
            res.has_power = true;
            ok = true;
        }
        break;
    case HAUS_PROTO_MQTT:
        return (t.mqtt_session != nullptr && t.mqtt_session->connected) ? HAUS_IO_ACK : HAUS_IO_FAIL_BEFORE_SEND;
    case HAUS_PROTO_ESPHOME: return pollEsphomeTargetUnlocked(t, res);
    default: return HAUS_IO_FAIL_PERMANENT;
    }
    return ok ? HAUS_IO_CONFIRMED : HAUS_IO_TIMEOUT_AMBIGUOUS;
}

inline bool hasActivePollForDevice(const haus_exec_t *ex, std::uint32_t devId) {
    if (ex == nullptr || devId == 0U) return false;
    for (const auto &a : ex->actions) {
        if (a.in_use != 0U && a.device_id == devId &&
            (a.op_kind == HAUS_EXEC_OP_POLL || a.op_kind == HAUS_EXEC_OP_RECONCILE) &&
            (a.state == HAUS_ACT_QUEUED || a.state == HAUS_ACT_EXECUTING))
            return true;
    }
    return false;
}

inline bool enqueuePollOp(haus_hub_t &h, std::uint32_t devId, std::uint8_t priority, haus_exec_op_kind_t kind,
                          std::uint32_t actorId, std::uint64_t nowMs) {
    if (h.exec == nullptr || hasActivePollForDevice(h.exec, devId)) return false;
    const auto *dev = findDevice(h, devId);
    if (dev == nullptr) return false;
    haus_action_submit_t s{};
    s.op_kind = kind;
    s.lane = laneForProto(static_cast<haus_local_proto_t>(dev->proto));
    s.priority = priority;
    s.idempotency = HAUS_IDEMP_SAFE_REPEAT;
    s.flags = 0U;
    s.device_id = devId;
    s.actor_id = actorId;
    s.deadline_ms = 6000U;
    s.max_retries = 0U;
    const bool ok = haus_exec_submit(h.exec, &s, nowMs, nullptr, nullptr) == HAUS_ACT_QUEUED;
    if (ok && h.on_exec_wake != nullptr) h.on_exec_wake(h.exec_wake_ctx);
    return ok;
}

inline void recordDesiredOptimistic(haus_hub_t &h, const haus_local_device_t &dev, haus_hub_device_meta_t &meta,
                                    std::uint16_t cmdId, std::int32_t arg, std::uint64_t nowMs) {
    const std::int32_t nextOn = cmdId == HAUS_CMD_TOGGLE ? (dev.last_on_off == 0U ? 1 : 0) : (arg != 0 ? 1 : 0);
    auto *slot = haus_state_find_or_alloc(&h.state, dev.device_id);
    std::uint16_t jProp = HAUS_PROP_ON_OFF;
    std::int32_t jVal = nextOn;
    if (cmdId == HAUS_CMD_SET_LEVEL) {
        meta.desired_mask |= (1U << HAUS_PROP_LEVEL) | (1U << HAUS_PROP_ON_OFF);
        meta.optimistic_mask |= (1U << HAUS_PROP_LEVEL) | (1U << HAUS_PROP_ON_OFF);
        if (slot != nullptr) {
            slot->desired[HAUS_PROP_LEVEL] = arg;
            slot->desired[HAUS_PROP_ON_OFF] = arg > 0 ? 1 : 0;
        }
        jProp = HAUS_PROP_LEVEL;
        jVal = arg;
    } else if (cmdId == HAUS_CMD_SET_COLOR_TEMP) {
        meta.desired_mask |= (1U << HAUS_PROP_COLOR_K);
        meta.optimistic_mask |= (1U << HAUS_PROP_COLOR_K);
        if (slot != nullptr) slot->desired[HAUS_PROP_COLOR_K] = arg;
        jProp = HAUS_PROP_COLOR_K;
        jVal = arg;
    } else if (cmdId == HAUS_CMD_SET_COLOR_HSV) {
        meta.desired_mask |= (1U << 2U);
        meta.optimistic_mask |= (1U << 2U);
        if (slot != nullptr) slot->desired[2] = arg;
        jProp = 2U;
        jVal = arg;
    } else if (cmdId == HAUS_CMD_SET_COVER_POS) {
        meta.desired_mask |= (1U << 0U);
        meta.optimistic_mask |= (1U << 0U);
        if (slot != nullptr) slot->desired[0] = arg;
        jProp = 0U;
        jVal = arg;
    } else if (cmdId == HAUS_CMD_SET_THERMOSTAT_TEMP || cmdId == HAUS_CMD_SET_FAN_SPEED) {
        meta.desired_mask |= (1U << 1U);
        meta.optimistic_mask |= (1U << 1U);
        if (slot != nullptr) slot->desired[1] = arg;
        jProp = 1U;
        jVal = arg;
    } else if (cmdId == HAUS_CMD_SET_THERMOSTAT_MODE) {
        meta.desired_mask |= (1U << 2U);
        meta.optimistic_mask |= (1U << 2U);
        if (slot != nullptr) slot->desired[2] = arg;
        jProp = 2U;
        jVal = arg;
    } else {
        meta.desired_mask |= (1U << HAUS_PROP_ON_OFF);
        meta.optimistic_mask |= (1U << HAUS_PROP_ON_OFF);
        if (slot != nullptr) slot->desired[HAUS_PROP_ON_OFF] = nextOn;
    }
    ++h.state.home_revision;
    if (slot != nullptr) slot->rev = h.state.home_revision;
    if (h.journal.mounted) {
        std::int64_t wallS = 0;
        (void)haus_clock_wall_utc(&h.clock, &wallS);
        (void)haus_journal_append(&h.journal, nowMs, wallS > 0 ? static_cast<std::uint32_t>(wallS) : 0U, dev.device_id,
                                  jProp, jProp == HAUS_PROP_ON_OFF ? 1U : 2U, 2U, jVal, nullptr);
    }
}

} // namespace haus::hub_detail
