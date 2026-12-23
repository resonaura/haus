/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome persistent encrypted session I/O, non-blocking state & FoxyIR event pump,
 * mDNS IP-change recovery, and executor ownership helpers (Wave 2G.2 §7).
 */

#pragma once

#include "haus/runtime/proto/esphome_store.hpp"

namespace haus::hub_detail {

inline haus_io_outcome_t execEsphomeCommandUnlocked(const haus_hub_io_target_t &t, std::uint16_t cmdId,
                                                    std::int32_t arg, std::uint32_t ioMs, haus_hub_io_result_t *res) {
    if (!t.has_esphome) {
        if (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) return HAUS_IO_FAIL_PERMANENT;
        const bool on = cmdId == HAUS_CMD_TOGGLE ? (t.last_on_off == 0U) : (arg != 0);
        haus_esphome_client_t cli{};
        haus_esphome_init(&cli);
        const std::uint8_t *psk = (t.has_credential && t.credential_len == 32U) ? t.credential : nullptr;
        if (!haus_esphome_connect(&cli, &t.policy, &t.addr, "haus-hub", psk, ioMs)) return HAUS_IO_FAIL_BEFORE_SEND;
        const bool ok = haus_esphome_switch_cmd(&cli, static_cast<std::uint32_t>(t.channel), on);
        haus_esphome_close(&cli);
        return ok ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    if (res) { res->has_esphome_peer_idx = true; res->esphome_peer_idx = t.esphome_peer_idx; }
    auto *cli = t.esphome_session;
    if (!cli) return HAUS_IO_ALLOC_FAILED;
    if (!cli->connected) {
        const std::uint8_t *psk = t.esphome_has_psk ? t.credential : nullptr;
        const char *pw = t.esphome_password[0] ? t.esphome_password : nullptr;
        if (!haus_esphome_connect_ex(cli, &t.policy, &t.addr, "haus-hub", psk, pw, ioMs))
            return cli->auth_failed ? HAUS_IO_FAIL_PERMANENT : HAUS_IO_FAIL_BEFORE_SEND;
        (void)haus_esphome_subscribe_states(cli);
        if (res) res->esphome_session_opened = true;
    }
    const bool on = cmdId == HAUS_CMD_TOGGLE ? (t.last_on_off == 0U) : (arg != 0);
    const auto lvl = static_cast<std::uint8_t>(arg < 0 ? 0 : (arg > 255 ? 255 : arg));
    bool sent = false;
    switch (t.esphome_kind) {
    case HAUS_ESPHOME_ENT_SWITCH:
        if (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) return HAUS_IO_FAIL_PERMANENT;
        sent = haus_esphome_switch_cmd(cli, t.esphome_key, on);
        break;
    case HAUS_ESPHOME_ENT_LIGHT:
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE) sent = haus_esphome_light_cmd(cli, t.esphome_key, on, on ? 255U : 0U);
        else if (cmdId == HAUS_CMD_SET_LEVEL) sent = haus_esphome_light_cmd(cli, t.esphome_key, lvl > 0U, lvl);
        else if (cmdId == HAUS_CMD_SET_COLOR_TEMP) sent = haus_esphome_light_ct_cmd(cli, t.esphome_key, static_cast<std::uint16_t>(arg));
        else return HAUS_IO_FAIL_PERMANENT;
        break;
    case HAUS_ESPHOME_ENT_COVER:
        if (cmdId != HAUS_CMD_SET_COVER_POS) return HAUS_IO_FAIL_PERMANENT;
        sent = haus_esphome_cover_cmd(cli, t.esphome_key, arg);
        break;
    case HAUS_ESPHOME_ENT_FAN:
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE) sent = haus_esphome_fan_cmd(cli, t.esphome_key, on, on ? 100U : 0U);
        else if (cmdId == HAUS_CMD_SET_FAN_SPEED) sent = haus_esphome_fan_cmd(cli, t.esphome_key, arg > 0, static_cast<std::uint8_t>(arg < 0 ? 0 : (arg > 100 ? 100 : arg)));
        else return HAUS_IO_FAIL_PERMANENT;
        break;
    case HAUS_ESPHOME_ENT_CLIMATE:
        if (cmdId == HAUS_CMD_SET_THERMOSTAT_MODE) sent = haus_esphome_climate_cmd(cli, t.esphome_key, true, arg, false, 0);
        else if (cmdId == HAUS_CMD_SET_THERMOSTAT_TEMP) sent = haus_esphome_climate_cmd(cli, t.esphome_key, false, 0, true, arg);
        else return HAUS_IO_FAIL_PERMANENT;
        break;
    case HAUS_ESPHOME_ENT_LOCK:
        if (cmdId != HAUS_CMD_SET_LOCK) return HAUS_IO_FAIL_PERMANENT;
        sent = haus_esphome_lock_cmd(cli, t.esphome_key, arg != 0);
        break;
    case HAUS_ESPHOME_ENT_BUTTON:
        if (cmdId != HAUS_CMD_BUTTON_PRESS) return HAUS_IO_FAIL_PERMANENT;
        sent = haus_esphome_button_cmd(cli, t.esphome_key);
        break;
    case HAUS_ESPHOME_ENT_TEXT:
        if (cmdId != HAUS_CMD_IR_TRANSMIT || !haus_esphome_valid_ir_code(t.ir_code)) return HAUS_IO_FAIL_PERMANENT;
        sent = haus_esphome_foxyir_tx(cli, t.esphome_key, t.ir_code);
        break;
    default: return HAUS_IO_FAIL_PERMANENT;
    }
    if (!sent) {
        haus_esphome_close(cli);
        if (res) res->esphome_session_dropped = true;
        return HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
    return HAUS_IO_ACK;
}

inline haus_io_outcome_t pollEsphomeTargetUnlocked(const haus_hub_io_target_t &t, haus_hub_io_result_t &res) {
    if (!t.has_esphome) return HAUS_IO_FAIL_PERMANENT;
    res.has_esphome_peer_idx = true;
    res.esphome_peer_idx = t.esphome_peer_idx;
    auto *cli = t.esphome_session;
    if (!cli) return HAUS_IO_ALLOC_FAILED;
    if (cli->connected) return HAUS_IO_ACK;
    const std::uint8_t *psk = t.esphome_has_psk ? t.credential : nullptr;
    const char *pw = t.esphome_password[0] ? t.esphome_password : nullptr;
    if (!haus_esphome_connect_ex(cli, &t.policy, &t.addr, "haus-hub", psk, pw, 1500U))
        return HAUS_IO_FAIL_BEFORE_SEND;
    (void)haus_esphome_subscribe_states(cli);
    res.esphome_session_opened = true;
    return HAUS_IO_ACK;
}

inline void handleFoxyIrText(haus_hub_t &h, std::size_t peerIdx, std::uint32_t devId, const char *text) {
    if (!text || !text[0] || !h.esphome_peers) return;
    std::int32_t seq = 0;
    std::string_view sv(text);
    const bool hasSeq = parseIntField(sv, "seq", seq);
    const std::size_t cp = wire::find(sv, "\"code\":\"");
    if (cp == wire::npos) return;
    const std::size_t start = cp + 8U;
    std::size_t end = start;
    while (end < sv.size() && sv[end] != '"') ++end;
    if (end <= start || end - start >= HAUS_ESPHOME_IR_CODE_MAX) return;
    char code[HAUS_ESPHOME_IR_CODE_MAX]{};
    std::memcpy(code, sv.data() + start, end - start);
    if (!haus_esphome_valid_ir_code(code)) return;
    auto &slot = h.esphome_peers[peerIdx];
    if (hasSeq && seq > 0 && static_cast<std::uint32_t>(seq) <= slot.last_ir_seq) return;
    if (hasSeq && seq > 0) slot.last_ir_seq = static_cast<std::uint32_t>(seq);
    copyStr(slot.last_ir_code, sizeof slot.last_ir_code, code);
    char detail[80]{};
    std::snprintf(detail, sizeof detail, "ir:%s", code);
    if (h.on_live) h.on_live(h.live_ctx, HAUS_LIVE_STATE_DELTA, devId, detail);
    std::uint32_t evHash = 2166136261U;
    for (const char *p = code; *p; ++p) { evHash ^= static_cast<std::uint8_t>(*p); evHash *= 16777619U; }
    const std::uint32_t fired = haus_auto_dispatch_event(&h.automations, evHash, devId, ++h.next_trigger_seq);
    h.event_stats.triggers_fired += fired;
    if (fired > 0U && h.on_live) h.on_live(h.live_ctx, HAUS_LIVE_AUTOMATION_RUN, devId, "ir_triggered");
}

template <typename ApplyFn>
inline std::uint32_t pumpEsphome(haus_hub_t &h, std::uint64_t nowMs, ApplyFn &&applyFn) {
    if (h.esphome_peers == nullptr || h.commissioning_busy) return 0U;
    std::uint32_t total = 0U;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i) {
        auto &slot = h.esphome_peers[i];
        if (!slot.in_use || slot.io_busy) continue;
        if (slot.session == nullptr || !slot.session->connected) {
            if (nowMs < slot.next_retry_ms) continue;
            if (slot.session == nullptr) {
                slot.session = static_cast<haus_esphome_client_t *>(std::calloc(1U, sizeof(haus_esphome_client_t)));
                if (!slot.session) continue;
                haus_esphome_init(slot.session);
            }
            auto *cli = slot.session;
            const haus_net_policy_t pol = h.policy;
            const haus_net_addr_t addr = slot.addr;
            std::array<std::uint8_t, 32> psk{};
            const bool hasPsk = slot.has_psk;
            if (hasPsk) std::memcpy(psk.data(), slot.psk, 32U);
            std::array<char, 32> pw{};
            const bool hasPw = slot.has_password;
            if (hasPw) std::memcpy(pw.data(), slot.password, pw.size());
            slot.io_busy = true;
            if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
            const bool connOk = haus_esphome_connect_ex(cli, &pol, &addr, "haus-hub", hasPsk ? psk.data() : nullptr,
                                                        hasPw ? pw.data() : nullptr, 1500U);
            if (connOk) (void)haus_esphome_subscribe_states(cli);
            if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
            crypto::zeroize(psk);
            crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(pw.data()), pw.size()));
            if (!h.booted || h.esphome_peers == nullptr) return total;
            slot.io_busy = false;
            if (slot.close_after_io || !connOk) {
                closeEsphomeSlotSession(slot);
                setEsphomePeerPushHealth(h, i, false);
                const std::uint32_t cur = slot.backoff_ms ? slot.backoff_ms : 2000U;
                const std::uint32_t jitter = static_cast<std::uint32_t>((nowMs ^ (i * 2654435761U)) % 500U);
                slot.next_retry_ms = nowMs + cur + jitter;
                slot.backoff_ms = cur < 30000U ? cur * 2U : 60000U;
            } else {
                slot.subscribed = true;
                slot.last_ir_seq = 0U;
                slot.backoff_ms = 2000U;
                slot.next_ping_ms = nowMs + 30000U;
                setEsphomePeerPushHealth(h, i, true);
                if (slot.has_pending_addr) {
                    slot.addr = slot.pending_addr;
                    slot.has_pending_addr = false;
                    (void)persistEsphomePeerSlot(h, slot);
                }
            }
            continue;
        }
        bool dropped = false;
        for (int b = 0; b < 8; ++b) {
            haus_esphome_event_t ev{};
            auto *cli = slot.session;
            slot.io_busy = true;
            if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
            const int rc = haus_esphome_poll_nonblock(cli, &ev);
            if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
            if (!h.booted || h.esphome_peers == nullptr) return total;
            slot.io_busy = false;
            if (slot.close_after_io || rc < 0) { dropped = true; break; }
            if (rc == 0) break;
            ++total;
            for (const auto *m : h.device_meta) {
                if (!m || !m->in_use || !m->esphome_binding) continue;
                const auto &eb = *m->esphome_binding;
                if (eb.entity_key != ev.entity_key || findEsphomePeerIndex(h, m->device_id) != static_cast<int>(i)) continue;
                const std::uint32_t id = m->device_id;
                const std::uint32_t caps = eb.cap_mask;
                switch (ev.msg_type) {
                case HAUS_ESPHOME_MSG_SWITCH_STATE:
                case HAUS_ESPHOME_MSG_BINARY_SENSOR_STATE:
                    (void)applyFn(h, id, HAUS_PROP_ON_OFF, ev.state_bool ? 1 : 0, 2U, nowMs);
                    break;
                case HAUS_ESPHOME_MSG_LIGHT_STATE:
                    (void)applyFn(h, id, HAUS_PROP_ON_OFF, ev.state_bool ? 1 : 0, 2U, nowMs);
                    if (ev.has_value) (void)applyFn(h, id, HAUS_PROP_LEVEL, ev.value_i32, 2U, nowMs);
                    if (ev.has_value2) (void)applyFn(h, id, HAUS_PROP_COLOR_K, ev.value2_i32, 2U, nowMs);
                    break;
                case HAUS_ESPHOME_MSG_COVER_STATE:
                    if (ev.has_value) (void)applyFn(h, id, matter::propSlotForCap(caps, matter::kCapCover), ev.value_i32, 2U, nowMs);
                    break;
                case HAUS_ESPHOME_MSG_FAN_STATE:
                    (void)applyFn(h, id, HAUS_PROP_ON_OFF, ev.state_bool ? 1 : 0, 2U, nowMs);
                    if (ev.has_value) (void)applyFn(h, id, matter::propSlotForCap(caps, matter::kCapFan), ev.value_i32, 2U, nowMs);
                    break;
                case HAUS_ESPHOME_MSG_SENSOR_STATE:
                    if (ev.has_value) (void)applyFn(h, id, matter::propSlotForCap(caps, matter::kCapTemp), ev.value_i32, 2U, nowMs);
                    break;
                case HAUS_ESPHOME_MSG_CLIMATE_STATE:
                    if (ev.has_value) (void)applyFn(h, id, 0U, ev.value_i32, 2U, nowMs);
                    if (ev.has_value2) (void)applyFn(h, id, 1U, ev.value2_i32, 2U, nowMs);
                    (void)applyFn(h, id, 2U, ev.mode_i32, 2U, nowMs);
                    break;
                case HAUS_ESPHOME_MSG_LOCK_STATE:
                    (void)applyFn(h, id, matter::propSlotForCap(caps, matter::kCapLock), ev.state_bool ? 1 : 0, 2U, nowMs);
                    break;
                case HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE:
                    if (slot.is_foxyir) handleFoxyIrText(h, i, id, ev.text);
                    break;
                default: break;
                }
                break;
            }
        }
        if (dropped) {
            closeEsphomeSlotSession(slot);
            setEsphomePeerPushHealth(h, i, false);
            slot.next_retry_ms = nowMs + 1000U;
            continue;
        }
        if (slot.session && slot.session->connected && nowMs >= slot.next_ping_ms) {
            auto *cli = slot.session;
            slot.io_busy = true;
            if (h.io_unlock_fn) h.io_unlock_fn(h.io_lock_ctx);
            const bool pok = haus_esphome_ping(cli);
            if (h.io_lock_fn) h.io_lock_fn(h.io_lock_ctx);
            if (!h.booted || h.esphome_peers == nullptr) return total;
            slot.io_busy = false;
            if (!pok || slot.close_after_io) {
                closeEsphomeSlotSession(slot);
                setEsphomePeerPushHealth(h, i, false);
                slot.next_retry_ms = nowMs + 1000U;
            } else {
                slot.next_ping_ms = nowMs + 30000U;
            }
        }
    }
    return total;
}

inline void onEsphomeAdvertImpl(haus_hub_t &h, const char *mac, const char *name, const haus_net_addr_t &addr,
                                std::uint64_t nowMs) {
    if (!h.esphome_peers || addr.family == HAUS_ADDR_NONE || addr.port == 0U) return;
    int pidx = findEsphomePeerByMac(h, mac);
    if (pidx < 0 && name && name[0]) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
            if (h.esphome_peers[i].in_use && std::strcmp(h.esphome_peers[i].name, name) == 0) { pidx = static_cast<int>(i); break; }
    }
    if (pidx < 0) return;
    auto &slot = h.esphome_peers[pidx];
    if (slot.addr.family == addr.family && slot.addr.port == addr.port &&
        std::memcmp(slot.addr.bytes, addr.bytes, 16U) == 0) return;
    // Stage unauthenticated mDNS IP change; never tear down an active verified session before reconnect auth.
    slot.pending_addr = addr;
    slot.has_pending_addr = true;
    if (slot.session && slot.session->connected) return;
    slot.addr = addr;
    slot.has_pending_addr = false;
    slot.backoff_ms = 2000U;
    slot.next_retry_ms = nowMs;
    if (slot.io_busy) slot.close_after_io = true;
    else closeEsphomeSlotSession(slot);
    setEsphomePeerPushHealth(h, static_cast<std::size_t>(pidx), false);
    for (auto &d : h.devices.slots) {
        if (!d.in_use || d.proto != HAUS_PROTO_ESPHOME) continue;
        if (findEsphomePeerIndex(h, d.device_id) != pidx) continue;
        d.addr = addr;
        if (h.store.mounted) {
            if (auto *m = findMeta(h, d.device_id)) {
                char key[24]{};
                makeIdKey(key, "dev:", d.device_id);
                std::array<std::uint8_t, kDevRecBytes> enc{};
                encodeDevice(d, *m, enc);
                (void)haus_domain_put(&h.store, HAUS_REC_DEVICE, key, enc.data(), enc.size(), false, &m->config_seq);
            }
        }
    }
    (void)persistEsphomePeerSlot(h, slot);
}

inline bool claimEsphomeExecIo(haus_hub_t &h, const haus_exec_dispatch_t &job, haus_hub_io_target_t &target) {
    if (job.command_id == HAUS_CMD_IR_TRANSMIT) (void)resolveIrCodeForCommand(h, job.device_id, job.arg_i32, target.ir_code);
    if (!target.has_esphome || h.esphome_peers == nullptr || target.esphome_peer_idx >= HAUS_HUB_MAX_ESPHOME_PEERS) return true;
    auto &slot = h.esphome_peers[target.esphome_peer_idx];
    if (slot.io_busy) return false;
    if (slot.session == nullptr) {
        slot.session = static_cast<haus_esphome_client_t *>(std::calloc(1U, sizeof(haus_esphome_client_t)));
        if (slot.session) haus_esphome_init(slot.session);
    }
    slot.io_busy = true;
    target.esphome_session = slot.session;
    return true;
}

inline void finishEsphomeExecIo(haus_hub_t &h, const haus_hub_io_result_t &res, std::uint64_t nowMs) {
    if (!res.has_esphome_peer_idx || !h.esphome_peers || res.esphome_peer_idx >= HAUS_HUB_MAX_ESPHOME_PEERS) return;
    auto &slot = h.esphome_peers[res.esphome_peer_idx];
    if (!slot.in_use) return;
    slot.io_busy = false;
    if (res.esphome_session_opened && slot.session && slot.session->connected) {
        slot.subscribed = true; slot.last_ir_seq = 0U; slot.backoff_ms = 2000U; slot.next_ping_ms = nowMs + 30000U;
        setEsphomePeerPushHealth(h, res.esphome_peer_idx, true);
        if (slot.has_pending_addr) {
            slot.addr = slot.pending_addr;
            slot.has_pending_addr = false;
            (void)persistEsphomePeerSlot(h, slot);
        }
    }
    if (slot.close_after_io || res.esphome_session_dropped) {
        closeEsphomeSlotSession(slot);
        setEsphomePeerPushHealth(h, res.esphome_peer_idx, false);
    }
}

inline void wifiEsphomeReset(haus_hub_t &h, std::uint64_t nowMs, bool lost) {
    if (!h.esphome_peers) return;
    if (lost) closeAllEsphomeSessions(h);
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i) {
        if (!h.esphome_peers[i].in_use) continue;
        if (lost) setEsphomePeerPushHealth(h, i, false);
        else { h.esphome_peers[i].backoff_ms = 2000U; h.esphome_peers[i].next_retry_ms = nowMs + i * 500U; }
    }
}

} // namespace haus::hub_detail
