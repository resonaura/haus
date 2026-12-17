/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Runtime state-apply, execution-commit, and device-lifecycle helpers for haus_hub_t (Wave 2D).
 */

#pragma once

#include "haus/runtime/crud.hpp"
#include "haus/runtime/io.hpp"
#include "haus/runtime/store.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>

namespace haus::hub_detail {

inline void emitLive(haus_hub_t &h, haus_live_event_kind_t kind, std::uint32_t id, const char *detail) {
    if (h.on_live != nullptr) h.on_live(h.live_ctx, kind, id, detail != nullptr ? detail : "");
}

inline bool applyState(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t val,
                       std::uint8_t originKind, std::uint64_t nowMs) {
    auto *slot = haus_state_find_or_alloc(&h.state, devId);
    if (slot == nullptr || propId >= HAUS_STATE_FIELDS_PER_EP) return false;
    const bool had = slot->rev != 0U;
    const std::int32_t prev = slot->reported[propId];
    slot->available = 1U;
    if (auto *meta = findMeta(h, devId)) {
        if (propId < 4U) meta->optimistic_mask &= static_cast<std::uint8_t>(~(1U << propId));
    }
    if (auto *dev = findDevice(h, devId)) {
        dev->online = 1U;
        if (propId == HAUS_PROP_ON_OFF) dev->last_on_off = val != 0 ? 1U : 0U;
    }
    if (h.exec != nullptr) (void)haus_exec_confirm_device(h.exec, devId, nowMs);
    const bool changed = haus_state_apply_field(&h.state, devId, static_cast<std::uint8_t>(propId), val, false, nowMs);
    if (!changed && had) return false;

    std::int64_t wallS = 0;
    (void)haus_clock_wall_utc(&h.clock, &wallS);
    if (h.journal.mounted) {
        (void)haus_journal_append(&h.journal, nowMs, wallS > 0 ? static_cast<std::uint32_t>(wallS) : 0U, devId, propId,
                                  propId == HAUS_PROP_ON_OFF ? 1U : 2U, originKind, val, nullptr);
    }
    emitLive(h, HAUS_LIVE_STATE_DELTA, devId, propId == HAUS_PROP_ON_OFF ? (val != 0 ? "on" : "off") : "val");
    if (had && prev != val) {
        ++h.next_trigger_seq;
        const std::uint32_t fired =
            haus_auto_dispatch_state(&h.automations, devId, propId, prev, val, h.next_trigger_seq);
        if (fired > 0U) emitLive(h, HAUS_LIVE_AUTOMATION_RUN, devId, "triggered");
    }
    return true;
}

inline bool commitExecResultImpl(haus_hub_t &h, const haus_exec_dispatch_t &job, const haus_hub_io_result_t &res,
                                 std::uint64_t nowMs) {
    haus_io_outcome_t outcome = res.outcome;
    auto *dev = findDevice(h, job.device_id);
    auto *meta = findMeta(h, job.device_id);
    if (job.op_kind == HAUS_EXEC_OP_COMMAND && dev != nullptr && meta != nullptr && dev->proto == HAUS_PROTO_MQTT &&
        outcome == HAUS_IO_ACK) {
        if (!publishMqttCommandLocked(h, *dev, *meta, job.command_id, job.arg_i32))
            outcome = HAUS_IO_FAIL_BEFORE_SEND;
    }
    const bool accepted = haus_exec_complete(h.exec, job.action_id, job.attempt_token, outcome, res.rtt_ms, nowMs);
    if (!accepted) return false;

    haus_action_t snap{};
    const bool found = haus_exec_find(h.exec, job.action_id, &snap);
    if (job.op_kind == HAUS_EXEC_OP_COMMAND) {
        if (outcome == HAUS_IO_ACK || outcome == HAUS_IO_CONFIRMED) {
            ++h.cmd_ok_count;
            haus_poll_notify_command(&h.sched, job.device_id, nowMs);
            if (dev != nullptr && meta != nullptr) {
                recordDesiredOptimistic(h, *dev, *meta, job.command_id, job.arg_i32, nowMs);
                emitLive(h, HAUS_LIVE_STATE_DELTA, job.device_id, "optimistic");
            }
        } else if (found && snap.state != HAUS_ACT_QUEUED) {
            ++h.cmd_err_count;
            if (snap.state == HAUS_ACT_UNKNOWN) {
                (void)enqueuePollOp(h, job.device_id, HAUS_PRIO_EVENT, HAUS_EXEC_OP_RECONCILE,
                                    HAUS_ACTOR_SYSTEM_RECOVERY, nowMs);
            }
        }
        if (found)
            emitLive(h, HAUS_LIVE_ACTION_UPDATE, job.device_id,
                     haus_exec_state_name(static_cast<haus_action_state_t>(snap.state)));
    } else {
        const bool ok = outcome == HAUS_IO_CONFIRMED || outcome == HAUS_IO_ACK;
        bool changed = false;
        if (ok) {
            ++h.poll_ok_count;
            if (res.has_power) changed = applyState(h, job.device_id, HAUS_PROP_POWER_W, res.power, 1U, nowMs);
            else {
                changed = applyState(h, job.device_id, HAUS_PROP_ON_OFF, res.on ? 1 : 0, 1U, nowMs);
                if (res.has_level)
                    changed = applyState(h, job.device_id, HAUS_PROP_LEVEL, res.level, 1U, nowMs) || changed;
            }
        } else {
            ++h.poll_err_count;
            if (dev != nullptr) dev->online = 0U;
        }
        (void)haus_poll_record_result(&h.sched, job.device_id, nowMs, ok, changed);
    }
    return true;
}

inline haus_admit_result_t deviceAddImpl(haus_hub_t &h, const haus_hub_device_spec_t &spec, std::uint64_t nowMs,
                                         std::uint32_t *outId, std::uint32_t *outCamSignals) {
    const std::uint32_t id = spec.device_id != 0U ? spec.device_id : h.next_device_id;
    const haus_admit_result_t adm =
        haus_local_registry_admit(&h.devices, &h.policy, h.caps.design_mask, id, spec.proto, &spec.addr,
                                  spec.stable_id, spec.camera_evidence, outCamSignals);
    if (adm != HAUS_ADMIT_OK) return adm;

    auto *dev = findDevice(h, id);
    auto *meta = allocMeta(h, id);
    if (dev == nullptr || meta == nullptr) return HAUS_ADMIT_INVALID;
    copyStr(meta->name, sizeof meta->name, spec.name != nullptr ? spec.name : "Device");
    copyStr(meta->room_id, sizeof meta->room_id, spec.room_id);
    meta->channel = spec.channel;
    meta->proto_ver = spec.proto_ver;
    if (isMatterProto(static_cast<std::uint8_t>(spec.proto))) {
        meta->matter_node_id = spec.matter_node_id;
    } else {
        meta->hap_aid = spec.hap_aid;
        meta->hap_iid = spec.hap_iid;
    }
    if (!setMqttTopics(*meta, spec.mqtt_cmd_topic, spec.mqtt_state_topic)) {
        freeMetaById(h, id);
        std::memset(dev, 0, sizeof *dev);
        if (h.devices.count > 0U) --h.devices.count;
        return HAUS_ADMIT_INVALID;
    }
    meta->has_credential = spec.credential != nullptr && spec.credential_len > 0U;
    if (id >= h.next_device_id) h.next_device_id = id + 1U;
    if (h.store.mounted) {
        char key[24];
        makeIdKey(key, "dev:", id);
        std::array<std::uint8_t, kDevRecBytes> enc{};
        encodeDevice(*dev, *meta, enc);
        (void)haus_domain_put(&h.store, HAUS_REC_DEVICE, key, enc.data(), enc.size(), false, &meta->config_seq);
        if (meta->has_credential) {
            (void)haus_domain_put(&h.store, HAUS_REC_CREDENTIAL, key, spec.credential, spec.credential_len, true,
                                  nullptr);
        }
    }
    (void)haus_poll_register(&h.sched, id, laneForProto(spec.proto), false, spec.proto == HAUS_PROTO_MQTT, nowMs);
    if (spec.proto == HAUS_PROTO_MQTT && h.mqtt != nullptr && h.mqtt->connected && meta->mqtt_topics != nullptr &&
        meta->mqtt_topics->state_topic[0] != '\0')
        (void)haus_mqtt_subscribe(h.mqtt, meta->mqtt_topics->state_topic, 1U);
    if (outId != nullptr) *outId = id;
    emitLive(h, HAUS_LIVE_DEVICE_CHANGE, id, "added");
    return HAUS_ADMIT_OK;
}

inline bool deviceRemoveImpl(haus_hub_t &h, std::uint32_t devId) {
    auto *dev = findDevice(h, devId);
    if (dev == nullptr) return false;
    if (h.exec != nullptr) (void)haus_exec_on_device_removed(h.exec, devId, h.clock.mono_ms);
    const auto *meta = findMeta(h, devId);
    if (meta != nullptr && isMatterProto(dev->proto) && h.matter.remove_node != nullptr &&
        meta->matter_node_id != 0U) {
        (void)h.matter.remove_node(h.matter.ctx, meta->matter_node_id);
    }
    std::memset(dev, 0, sizeof *dev);
    if (h.devices.count > 0U) --h.devices.count;
    removeDeviceStateAndPeers(h, devId);
    if (h.store.mounted) {
        char key[24];
        makeIdKey(key, "dev:", devId);
        (void)haus_domain_delete(&h.store, HAUS_REC_DEVICE, key, nullptr);
        (void)haus_domain_delete(&h.store, HAUS_REC_CREDENTIAL, key, nullptr);
        char hkey[24];
        std::snprintf(hkey, sizeof hkey, "%lu", static_cast<unsigned long>(devId));
        (void)haus_domain_delete(&h.store, HAUS_REC_HAP_PEER, hkey, nullptr);
    }
    emitLive(h, HAUS_LIVE_DEVICE_CHANGE, devId, "removed");
    return true;
}

inline bool pollDeviceInlineImpl(haus_hub_t &h, std::uint32_t devId, std::uint64_t nowMs) {
    haus_hub_io_target_t target{};
    if (!snapshotIoTarget(h, devId, target)) return false;
    haus_hub_io_result_t res{};
    res.outcome = pollTargetUnlocked(target, res);
    zeroizeIoTarget(target);
    const bool ok = res.outcome == HAUS_IO_CONFIRMED;
    bool changed = false;
    if (ok) {
        ++h.poll_ok_count;
        if (res.has_power) changed = applyState(h, devId, HAUS_PROP_POWER_W, res.power, 1U, nowMs);
        else {
            changed = applyState(h, devId, HAUS_PROP_ON_OFF, res.on ? 1 : 0, 1U, nowMs);
            if (res.has_level) changed = applyState(h, devId, HAUS_PROP_LEVEL, res.level, 1U, nowMs) || changed;
        }
    } else {
        ++h.poll_err_count;
        if (auto *d = findDevice(h, devId)) d->online = 0U;
    }
    (void)haus_poll_record_result(&h.sched, devId, nowMs, ok, changed);
    return ok;
}

} // namespace haus::hub_detail
