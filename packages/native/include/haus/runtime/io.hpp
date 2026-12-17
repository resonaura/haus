/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Two-phase lock-free-I/O snapshot & protocol execution helpers for haus_hub_t (Wave 2D §7/§15).
 * Phase 1 (brief hub lock): snapshot immutable target fields & credentials into haus_hub_io_target_t.
 * Phase 2 (UNLOCKED): execute blocking LAN/HAP/Matter/Tuya/ESPHome I/O on bounded worker lanes.
 * Phase 3 (brief hub lock): commit completion, state updates, adaptive poll metrics, and live events.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/runtime/alloc.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/runtime/store.hpp"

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
    out.policy = hub.policy;
    out.addr = dev->addr;
    std::memcpy(out.stable_id, dev->stable_id, sizeof out.stable_id);
    if (isMatterProto(dev->proto)) {
        out.matter_node_id = meta->matter_node_id;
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
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
            if (hub.hap_peers[i].in_use && hub.hap_peers[i].device_id == devId) {
                out.has_hap = true;
                out.hap_id = hub.hap_id;
                out.hap_peer = hub.hap_peers[i].peer;
                break;
            }
        }
    }
    if (dev->proto == HAUS_PROTO_MQTT && meta->mqtt_topics != nullptr && meta->mqtt_topics->cmd_topic[0] != '\0') {
        out.has_mqtt_topic = true;
        copyStr(out.mqtt_cmd_topic, sizeof out.mqtt_cmd_topic, meta->mqtt_topics->cmd_topic);
    }
    return true;
}

inline void zeroizeIoTarget(haus_hub_io_target_t &t) {
    crypto::zeroize(std::span<std::uint8_t>(t.credential, sizeof t.credential));
    crypto::zeroize(std::span<std::uint8_t>(t.hap_id.seed, sizeof t.hap_id.seed));
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(&t.hap_peer), sizeof t.hap_peer));
    t.valid = false;
}

inline haus_io_outcome_t execTargetCommandUnlocked(const haus_hub_io_target_t &t, std::uint16_t cmdId,
                                                   std::int32_t arg, std::uint32_t timeoutMs) {
    if (!t.valid) return HAUS_IO_FAIL_PERMANENT;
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
        return ok ? HAUS_IO_FAIL_BEFORE_SEND : HAUS_IO_TIMEOUT_AMBIGUOUS;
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
        return ok ? HAUS_IO_FAIL_BEFORE_SEND : HAUS_IO_TIMEOUT_AMBIGUOUS;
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
        return ok ? HAUS_IO_FAIL_BEFORE_SEND : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_MATTER_WIFI:
    case HAUS_PROTO_MATTER_EXT_THREAD:
        if (t.matter.write_on_off == nullptr) return HAUS_IO_FAIL_PERMANENT;
        return t.matter.write_on_off(t.matter.ctx, t.matter_node_id, t.channel == 0U ? 1U : t.channel, on)
                   ? HAUS_IO_ACK
                   : HAUS_IO_TIMEOUT_AMBIGUOUS;
    case HAUS_PROTO_HAP_IP: {
        if (!t.has_hap) return HAUS_IO_FAIL_PERMANENT;
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        auto *sess = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        if (work == nullptr || sess == nullptr) {
            std::free(work);
            std::free(sess);
            return HAUS_IO_ALLOC_FAILED;
        }
        haus_hap_error_t err{};
        haus_io_outcome_t out = HAUS_IO_FAIL_BEFORE_SEND;
        if (haus_hap_pair_verify(&t.policy, &t.addr, &t.hap_id, &t.hap_peer, work, HAUS_HAP_WORK_BYTES, nullptr,
                                 nullptr, sess, &err)) {
            haus_hap_value_t val{};
            val.kind = HAUS_HAP_VALUE_BOOL;
            val.flag = on;
            out = haus_hap_write(sess, t.hap_aid == 0U ? 1U : t.hap_aid, t.hap_iid == 0U ? 10U : t.hap_iid, &val, &err)
                      ? HAUS_IO_ACK
                      : HAUS_IO_TIMEOUT_AMBIGUOUS;
            haus_hap_session_close(sess);
        }
        crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
        crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
        std::free(work);
        std::free(sess);
        return out;
    }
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
    case HAUS_PROTO_ESPHOME: {
        haus_esphome_client_t cli{};
        haus_esphome_init(&cli);
        const std::uint8_t *psk = (t.has_credential && t.credential_len == 32U) ? t.credential : nullptr;
        if (!haus_esphome_connect(&cli, &t.policy, &t.addr, "haus-hub", psk, ioMs)) return HAUS_IO_FAIL_BEFORE_SEND;
        const bool ok = haus_esphome_switch_cmd(&cli, static_cast<std::uint32_t>(t.channel), on);
        haus_esphome_close(&cli);
        return ok ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    case HAUS_PROTO_MQTT:
        // MQTT shares the hub's broker socket; executed under short lock during commit phase.
        return t.has_mqtt_topic ? HAUS_IO_ACK : HAUS_IO_FAIL_PERMANENT;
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
    case HAUS_PROTO_MATTER_EXT_THREAD:
        ok = t.matter.read_on_off != nullptr &&
             t.matter.read_on_off(t.matter.ctx, t.matter_node_id, t.channel == 0U ? 1U : t.channel, &res.on);
        break;
    case HAUS_PROTO_HAP_IP: {
        if (!t.has_hap) return HAUS_IO_FAIL_PERMANENT;
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        auto *sess = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        if (work == nullptr || sess == nullptr) {
            std::free(work);
            std::free(sess);
            return HAUS_IO_ALLOC_FAILED;
        }
        struct RC {
            bool got = false;
            bool on = false;
        } rctx{};
        haus_hap_error_t err{};
        if (haus_hap_pair_verify(&t.policy, &t.addr, &t.hap_id, &t.hap_peer, work, HAUS_HAP_WORK_BYTES, nullptr,
                                 nullptr, sess, &err)) {
            const std::uint64_t ids[1][2] = {{t.hap_aid == 0U ? 1U : t.hap_aid, t.hap_iid == 0U ? 10U : t.hap_iid}};
            ok = haus_hap_read(
                     sess, ids, 1U,
                     [](void *c, const haus_hap_item_t *item) {
                         auto *rc = static_cast<RC *>(c);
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
        crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
        crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
        std::free(work);
        std::free(sess);
        if (ok) res.on = rctx.on;
        break;
    }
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
    if (cmdId == HAUS_CMD_SET_LEVEL) {
        meta.desired_mask |= (1U << HAUS_PROP_LEVEL) | (1U << HAUS_PROP_ON_OFF);
        meta.optimistic_mask |= (1U << HAUS_PROP_LEVEL) | (1U << HAUS_PROP_ON_OFF);
        if (slot != nullptr) {
            slot->desired[HAUS_PROP_LEVEL] = arg;
            slot->desired[HAUS_PROP_ON_OFF] = arg > 0 ? 1 : 0;
        }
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
                                  cmdId == HAUS_CMD_SET_LEVEL ? HAUS_PROP_LEVEL : HAUS_PROP_ON_OFF,
                                  cmdId == HAUS_CMD_SET_LEVEL ? 2U : 1U, 2U,
                                  cmdId == HAUS_CMD_SET_LEVEL ? arg : nextOn, nullptr);
    }
}

inline bool publishMqttCommandLocked(haus_hub_t &h, const haus_local_device_t &dev, const haus_hub_device_meta_t &meta,
                                     std::uint16_t cmdId, std::int32_t arg) {
    if (h.mqtt == nullptr || !h.mqtt->connected || meta.mqtt_topics == nullptr ||
        meta.mqtt_topics->cmd_topic[0] == '\0')
        return false;
    const bool on = cmdId == HAUS_CMD_TOGGLE ? (dev.last_on_off == 0U) : (arg != 0);
    const char *pl = on ? "ON" : "OFF";
    return haus_mqtt_publish(h.mqtt, meta.mqtt_topics->cmd_topic, reinterpret_cast<const std::uint8_t *>(pl),
                             on ? 2U : 3U, 1U, false);
}

} // namespace haus::hub_detail
