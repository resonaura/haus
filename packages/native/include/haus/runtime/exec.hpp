/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Runtime state-apply, execution-commit, and device-lifecycle helpers for haus_hub_t (Wave 2D).
 */

#pragma once

#include "haus/runtime/crud.hpp"
#include "haus/runtime/events.hpp"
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

inline bool applyStateDirect(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t val,
                             std::uint8_t originKind, std::uint64_t eventTsMs, std::uint64_t nowMs) {
    (void)haus_clock_advance_mono(&h.clock, nowMs);
    auto *slot = haus_state_find_or_alloc(&h.state, devId);
    if (slot == nullptr || propId >= HAUS_STATE_FIELDS_PER_EP) return false;
    const bool had = slot->rev != 0U;
    const std::int32_t prev = slot->reported[propId];
    const std::uint32_t staleBefore = h.state.rejected_stale;
    const bool changed =
        haus_state_apply_field(&h.state, devId, static_cast<std::uint8_t>(propId), val, false, eventTsMs);
    if (h.state.rejected_stale != staleBefore) {
        ++h.event_stats.rejected_stale;
        return false;
    }

    slot->available = 1U;
    if (auto *meta = findMeta(h, devId)) {
        if (propId < 4U) meta->optimistic_mask &= static_cast<std::uint8_t>(~(1U << propId));
    }
    if (auto *dev = findDevice(h, devId)) {
        dev->online = 1U;
        if (propId == HAUS_PROP_ON_OFF) dev->last_on_off = val != 0 ? 1U : 0U;
    }
    if (h.exec != nullptr) (void)haus_exec_confirm_device(h.exec, devId, nowMs);
    if (!changed && had) {
        ++h.event_stats.skipped_unchanged;
        return false;
    }

    std::int64_t wallS = 0;
    (void)haus_clock_wall_utc(&h.clock, &wallS);
    if (h.journal.mounted) {
        (void)haus_journal_append(&h.journal, nowMs, wallS > 0 ? static_cast<std::uint32_t>(wallS) : 0U, devId, propId,
                                  propId == HAUS_PROP_ON_OFF ? 1U : 2U, originKind, val, nullptr);
    }
    const bool prevDraining = h.draining_events;
    h.draining_events = true;
    emitLive(h, HAUS_LIVE_STATE_DELTA, devId, propId == HAUS_PROP_ON_OFF ? (val != 0 ? "on" : "off") : "val");
    if (had && prev != val) {
        ++h.next_trigger_seq;
        const std::uint32_t fired = dispatchStateIndexed(h, devId, propId, prev, val, h.next_trigger_seq);
        h.event_stats.triggers_fired += fired;
        if (fired > 0U) emitLive(h, HAUS_LIVE_AUTOMATION_RUN, devId, "triggered");
    }
    h.draining_events = prevDraining;
    return true;
}

inline bool reportMatterOnOffDirect(haus_hub_t &h, std::uint64_t nodeId, std::uint16_t endpointId, bool on,
                                    std::uint64_t eventTsMs, std::uint64_t nowMs) {
    if (nodeId == 0U) return false;
    for (const auto *m : h.device_meta) {
        if (m == nullptr || !m->in_use || m->matter_node_id != nodeId) continue;
        const auto *dev = findDevice(h, m->device_id);
        if (dev == nullptr || !isMatterProto(dev->proto)) continue;
        const std::uint16_t ep = m->channel == 0U ? 1U : m->channel;
        if (endpointId != 0U && ep != endpointId) continue;
        return applyStateDirect(h, m->device_id, HAUS_PROP_ON_OFF, on ? 1 : 0, 2U, eventTsMs, nowMs);
    }
    return false;
}

inline std::uint32_t drainEventsImpl(haus_hub_t &h, std::uint64_t nowMs) {
    if (h.draining_events) {
        ++h.event_stats.recursion_deferred;
        return 0U;
    }
    auto *ring = h.event_ring;
    if (ring == nullptr) return 0U;
    (void)haus_clock_advance_mono(&h.clock, nowMs);
    std::uint32_t processed = 0U;
    while (ring->count > 0U && processed < kMaxDrainBatch) {
        const haus_state_event_t ev = ring->items[ring->head];
        ring->head = static_cast<std::uint16_t>((ring->head + 1U) % HAUS_EVENT_QUEUE_CAP);
        --ring->count;
        h.event_stats.depth = ring->count;
        const std::uint64_t ts = ev.event_ts_ms != 0U ? ev.event_ts_ms : nowMs;
        if (ev.kind == HAUS_STATE_EV_MATTER_ON_OFF) {
            (void)reportMatterOnOffDirect(h, ev.matter_node_id, ev.property_id, ev.value != 0, ts, nowMs);
        } else if (ev.kind == HAUS_STATE_EV_DEVICE) {
            (void)applyStateDirect(h, ev.device_id, ev.property_id, ev.value, ev.origin_kind, ts, nowMs);
        }
        ++processed;
        ++h.event_stats.processed;
        ring = h.event_ring;
        if (ring == nullptr) break;
    }
    if (ring != nullptr &&
        (ring->overflow_dev_count > 0U || ring->overflow_all_devices || ring->overflow_matter)) {
        const bool all = ring->overflow_all_devices;
        const bool matter = ring->overflow_matter;
        const std::uint8_t n = ring->overflow_dev_count;
        std::array<std::uint32_t, HAUS_EVENT_OVERFLOW_DEVS> devs{};
        for (std::uint8_t i = 0U; i < n; ++i) devs[i] = ring->overflow_dev_ids[i];
        ring->overflow_all_devices = false;
        ring->overflow_matter = false;
        ring->overflow_dev_count = 0U;
        if (all) {
            scheduleOverflowReconcileImpl(h, h.event_stats.queue_overflows, 0U, false, true, nowMs);
        } else {
            if (matter) scheduleOverflowReconcileImpl(h, h.event_stats.queue_overflows, 0U, true, false, nowMs);
            for (std::uint8_t i = 0U; i < n; ++i) {
                scheduleOverflowReconcileImpl(h, i == 0U && !matter ? h.event_stats.queue_overflows : 0U, devs[i],
                                              false, false, nowMs);
            }
        }
    }
    maybeFreeEventRing(h);
    return processed;
}

inline bool applyState(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t val,
                       std::uint8_t originKind, std::uint64_t nowMs, std::uint64_t eventTsMs) {
    if (h.draining_events) {
        ++h.event_stats.recursion_deferred;
        haus_state_event_t ev{};
        ev.kind = HAUS_STATE_EV_DEVICE;
        ev.origin_kind = originKind;
        ev.property_id = propId;
        ev.device_id = devId;
        ev.value = val;
        ev.event_ts_ms = eventTsMs != 0U ? eventTsMs : nowMs;
        return enqueueStateEventImpl(h, ev);
    }
    const bool applied = applyStateDirect(h, devId, propId, val, originKind, eventTsMs, nowMs);
    if (h.event_ring != nullptr && h.event_ring->count > 0U) (void)drainEventsImpl(h, nowMs);
    return applied;
}

inline bool applyState(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t val,
                       std::uint8_t originKind, std::uint64_t nowMs) {
    return applyState(h, devId, propId, val, originKind, nowMs, nowMs);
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

inline bool applyStateCb(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t val,
                         std::uint8_t originKind, std::uint64_t nowMs) {
    return applyState(h, devId, propId, val, originKind, nowMs, nowMs);
}

inline bool runInlineOnceImpl(haus_hub_t &h, std::uint64_t nowMs) {
    haus_exec_dispatch_t job{};
    haus_hub_io_target_t target{};
    if (!haus_hub_exec_claim(&h, nowMs, &job, &target)) return false;
    haus_hub_io_result_t res{};
    haus_hub_exec_run_unlocked(&job, &target, &res);
    haus_hub_exec_zeroize_target(&target);
    return haus_hub_exec_commit(&h, &job, &res, nowMs);
}

inline bool sceneActivateInlineImpl(haus_hub_t &h, std::uint32_t sceneId, std::uint64_t nowMs) {
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
        if (h.automations.scene_used[i] == 0U || h.automations.scenes[i].scene_id != sceneId) continue;
        const auto &sc = h.automations.scenes[i];
        bool allOk = true;
        for (std::uint8_t a = 0U; a < sc.action_count && a < HAUS_MAX_SCENE_ACTIONS; ++a) {
            if (haus_hub_device_command(&h, sc.actions[a].endpoint_id, sc.actions[a].command_id, sc.actions[a].arg_i32,
                                        nowMs) != HAUS_CMD_OK)
                allOk = false;
        }
        return allOk;
    }
    return false;
}

inline size_t sceneEnqueueImpl(haus_hub_t &h, std::uint32_t sceneId, std::uint32_t actorId, std::uint64_t nowMs,
                               std::uint64_t *outIds, std::size_t maxIds) {
    if (h.exec == nullptr) return 0U;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
        if (h.automations.scene_used[i] == 0U || h.automations.scenes[i].scene_id != sceneId) continue;
        const auto &sc = h.automations.scenes[i];
        std::size_t queued = 0U;
        for (std::uint8_t a = 0U; a < sc.action_count && a < HAUS_MAX_SCENE_ACTIONS; ++a) {
            haus_hub_cmd_req_t req{};
            req.device_id = sc.actions[a].endpoint_id;
            req.command_id = sc.actions[a].command_id;
            req.arg_i32 = sc.actions[a].arg_i32;
            req.actor_id = actorId != 0U ? actorId : HAUS_ACTOR_SYSTEM_SCENE;
            req.scene_id = sceneId;
            req.priority = HAUS_PRIO_SCENE;
            req.deadline_ms = 10000U;
            req.max_retries = 1U;
            std::uint64_t aid = 0U;
            if (haus_hub_action_submit(&h, &req, nowMs, &aid, nullptr) == HAUS_ACT_QUEUED) {
                if (outIds != nullptr && queued < maxIds) outIds[queued] = aid;
                ++queued;
            }
        }
        return queued;
    }
    return 0U;
}

} // namespace haus::hub_detail
