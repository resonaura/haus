/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Runtime state-apply, execution-commit, and device-lifecycle helpers for haus_hub_t (Wave 2D).
 */

#pragma once

#include "haus/runtime/crud.hpp"
#include "haus/runtime/events.hpp"
#include "haus/runtime/hap_pool.hpp"
#include "haus/runtime/io.hpp"
#include "haus/runtime/store.hpp"
#include "haus/runtime/scenes.hpp"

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

    // The state codec counts individual endpoint changes. Sync cursors advance
    // on the Hub sequence, including reachability and optimistic reconciliation.
    bool notify = !slot->available;
    slot->available = 1U;
    if (auto *meta = findMeta(h, devId)) {
        notify = notify || (propId < 4U && (meta->optimistic_mask & (1U << propId)));
        if (propId < 4U) meta->optimistic_mask &= static_cast<std::uint8_t>(~(1U << propId));
    }
    if (auto *dev = findDevice(h, devId)) {
        dev->online = 1U;
        if (propId == HAUS_PROP_ON_OFF) {
            const auto *m = findMetaConst(h, devId);
            const bool isSensorOrCover =
                (isMatterProto(dev->proto) && m != nullptr && m->matter_cap_mask != 0U &&
                 (m->matter_cap_mask & matter::kCapOnOff) == 0U && (m->matter_cap_mask & matter::kCapLock) == 0U) ||
                (dev->proto == HAUS_PROTO_HAP_IP && m != nullptr && m->hap_bindings != nullptr &&
                 (m->hap_bindings->cap_mask & (matter::kCapOnOff | matter::kCapLock)) == 0U);
            if (!isSensorOrCover) dev->last_on_off = val != 0 ? 1U : 0U;
        }
    }
    const auto trace = matchReport(h, devId, propId, val, eventTsMs, nowMs);
    if (changed) slot->rev = h.state.home_revision;
    if (!changed && had) {
        if (notify) {
            slot->rev = ++h.state.home_revision;
            emitLive(h, HAUS_LIVE_STATE_DELTA, devId, "availability");
        }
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
        const auto saved = h.automations.current_cascade_depth;
        h.automations.current_cascade_depth = trace.depth;
        const auto seq = trace.depth ? trace.cause : ++h.next_trigger_seq;
        const std::uint32_t fired = dispatchStateIndexed(h, devId, propId, prev, val, seq);
        h.automations.current_cascade_depth = saved;
        h.event_stats.triggers_fired += fired;
        if (fired > 0U) emitLive(h, HAUS_LIVE_AUTOMATION_RUN, devId, "triggered");
    }
    h.draining_events = prevDraining;
    return true;
}

inline bool reportMatterAttrDirect(haus_hub_t &h, std::uint64_t nodeId, std::uint16_t endpointId, std::uint16_t propId,
                                   std::int32_t value, std::uint64_t eventTsMs, std::uint64_t nowMs) {
    if (nodeId == 0U || propId >= HAUS_STATE_FIELDS_PER_EP) return false;
    for (const auto *m : h.device_meta) {
        if (m == nullptr || !m->in_use || m->matter_node_id != nodeId) continue;
        const auto *dev = findDevice(h, m->device_id);
        if (!dev || !isMatterProto(dev->proto)) continue;
        const std::uint16_t ep = m->matter_endpoint_id ? m->matter_endpoint_id : (m->channel ? m->channel : 1U);
        if (endpointId && ep != endpointId) continue;
        std::int32_t eff = value;
        if ((eff & matter::kColorHsvPatchMask) != 0 &&
            propId == matter::propSlotForCap(m->matter_cap_mask, matter::kCapColorHsv)) {
            const auto *s = haus_state_find_or_alloc(&h.state, m->device_id);
            eff = matter::mergeMatterColorHsv(s ? s->reported[propId] : 0, eff);
        }
        return applyStateDirect(h, m->device_id, propId, eff, 2U, eventTsMs, nowMs);
    }
    return false;
}

inline bool reportMatterOnOffDirect(haus_hub_t &h, std::uint64_t nodeId, std::uint16_t endpointId, bool on,
                                    std::uint64_t eventTsMs, std::uint64_t nowMs) {
    return reportMatterAttrDirect(h, nodeId, endpointId, HAUS_PROP_ON_OFF, on ? 1 : 0, eventTsMs, nowMs);
}

inline void setMatterSubHealthImpl(haus_hub_t &h, std::uint64_t nodeId, bool healthy, std::uint64_t nowMs) {
    if (nodeId == 0U) return;
    for (const auto *m : h.device_meta) {
        if (m == nullptr || !m->in_use || m->matter_node_id != nodeId) continue;
        auto *dev = findDevice(h, m->device_id);
        if (dev == nullptr || !isMatterProto(dev->proto)) continue;
        haus_poll_set_push_health(&h.sched, m->device_id, healthy);
        if (!healthy && dev->online != 0U) {
            (void)enqueuePollOp(h, m->device_id, HAUS_PRIO_EVENT, HAUS_EXEC_OP_RECONCILE,
                                HAUS_ACTOR_SYSTEM_RECOVERY, nowMs);
        }
    }
}

inline bool updateMatterPeerAddrImpl(haus_hub_t &h, std::uint64_t nodeId, const haus_net_addr_t &addr) {
    if (nodeId == 0U || addr.family == HAUS_ADDR_NONE || addr.port == 0U) return false;
    bool updated = false;
    for (auto *m : h.device_meta) {
        if (m == nullptr || !m->in_use || m->matter_node_id != nodeId) continue;
        auto *dev = findDevice(h, m->device_id);
        if (dev == nullptr || !isMatterProto(dev->proto)) continue;
        if (dev->addr.family == addr.family && dev->addr.port == addr.port &&
            dev->addr.scope_id == addr.scope_id && std::memcmp(dev->addr.bytes, addr.bytes, 16U) == 0)
            continue;
        dev->addr = addr;
        if (h.store.mounted) {
            char key[24];
            makeIdKey(key, "dev:", dev->device_id);
            std::array<std::uint8_t, kDevRecBytes> enc{};
            encodeDevice(*dev, *m, enc);
            (void)haus_domain_put(&h.store, HAUS_REC_DEVICE, key, enc.data(), enc.size(), false, &m->config_seq);
        }
        updated = true;
    }
    return updated;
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
        } else if (ev.kind == HAUS_STATE_EV_MATTER_ATTR) {
            const std::uint16_t ep = static_cast<std::uint16_t>(ev.device_id & 0xFFFFU);
            (void)reportMatterAttrDirect(h, ev.matter_node_id, ep, ev.property_id, ev.value, ts, nowMs);
        } else if (ev.kind == HAUS_STATE_EV_MATTER_SUB_HEALTH) {
            setMatterSubHealthImpl(h, ev.matter_node_id, ev.value != 0, nowMs);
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
    for (std::size_t i = 0U; i < n; ++i) devs[i] = ring->overflow_dev_ids[i];
    ring->overflow_all_devices = false; ring->overflow_matter = false; ring->overflow_dev_count = 0U;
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
                       std::uint8_t originKind, std::uint64_t nowMs) { return applyState(h, devId, propId, val, originKind, nowMs, nowMs); }

inline bool applyPollOutcome(haus_hub_t &h, std::uint32_t devId, const haus_hub_io_result_t &res,
                             const haus_local_device_t *dev, const haus_hub_device_meta_t *meta,
                             std::uint64_t nowMs) {
    bool changed = false;
    const std::uint64_t pollTs = res.started_ms ? res.started_ms : nowMs;
    if (res.extra_count > 0U) {
        for (std::uint8_t i = 0U, cnt = res.extra_count <= 4U ? res.extra_count : 4U; i < cnt; ++i) {
            std::int32_t ev = res.extra_vals[i];
            if ((ev & matter::kColorHsvPatchMask) != 0 && dev && meta && isMatterProto(dev->proto) &&
                res.extra_props[i] == matter::propSlotForCap(meta->matter_cap_mask, matter::kCapColorHsv)) {
                const auto *s = haus_state_find_or_alloc(&h.state, devId);
                ev = matter::mergeMatterColorHsv(s ? s->reported[res.extra_props[i]] : 0, ev);
            }
            changed = applyState(h, devId, res.extra_props[i], ev, 1U, nowMs, pollTs) || changed;
        }
    } else if (res.has_power) {
        changed = applyState(h, devId, HAUS_PROP_POWER_W, res.power, 1U, nowMs, pollTs);
    } else {
        changed = applyState(h, devId, HAUS_PROP_ON_OFF, res.on ? 1 : 0, 1U, nowMs, pollTs);
        if (res.has_level) changed = applyState(h, devId, HAUS_PROP_LEVEL, res.level, 1U, nowMs, pollTs) || changed;
    }
    return changed;
}

inline bool commitExecResultImpl(haus_hub_t &h, const haus_exec_dispatch_t &job, const haus_hub_io_result_t &res,
                                 std::uint64_t nowMs) {
    haus_io_outcome_t outcome = res.outcome;
    auto *dev = findDevice(h, job.device_id);
    auto *meta = findMeta(h, job.device_id);
    const bool accepted = haus_exec_complete(h.exec, job.action_id, job.attempt_token, outcome, res.rtt_ms, nowMs);
    if (accepted) {
        haus_action_t snap{};
        const bool found = haus_exec_find(h.exec, job.action_id, &snap);
        if (job.op_kind == HAUS_EXEC_OP_COMMAND) {
            if (found && (snap.state == HAUS_ACT_ACKNOWLEDGED || snap.state == HAUS_ACT_CONFIRMED)) {
                ++h.cmd_ok_count;
                haus_poll_notify_command(&h.sched, job.device_id, nowMs);
                if (dev && meta && job.command_id != HAUS_CMD_IR_TRANSMIT && job.command_id != HAUS_CMD_BUTTON_PRESS) {
                    recordDesiredOptimistic(h, *dev, *meta, job.command_id == HAUS_CMD_TOGGLE ? HAUS_CMD_SET_ON_OFF : job.command_id, job.arg_i32, nowMs);
                    emitLive(h, HAUS_LIVE_STATE_DELTA, job.device_id, "optimistic");
                }
            } else if (found && snap.state != HAUS_ACT_QUEUED) {
                ++h.cmd_err_count;
                if (snap.state == HAUS_ACT_UNKNOWN)
                    (void)enqueuePollOp(h, job.device_id, HAUS_PRIO_EVENT, HAUS_EXEC_OP_RECONCILE, HAUS_ACTOR_SYSTEM_RECOVERY, nowMs);
            }
            if (found) emitLive(h, HAUS_LIVE_ACTION_UPDATE, job.device_id, haus_exec_state_name(static_cast<haus_action_state_t>(snap.state)));
        } else if (!(found && snap.state == HAUS_ACT_CANCELLED)) {
            const bool ok = outcome == HAUS_IO_CONFIRMED || outcome == HAUS_IO_ACK;
            bool changed = false;
            if (ok) {
                ++h.poll_ok_count;
                if (outcome == HAUS_IO_CONFIRMED) changed = applyPollOutcome(h, job.device_id, res, dev, meta, nowMs);
            } else {
                ++h.poll_err_count;
                if (dev) {
                    dev->online = 0U;
                    for (auto &s : h.state.slots)
                        if (s.in_use && s.endpoint_id == job.device_id && s.available) {
                            s.available = 0U; s.rev = ++h.state.home_revision;
                            emitLive(h, HAUS_LIVE_STATE_DELTA, job.device_id, "offline");
                            break;
                        }
                }
            }
            (void)haus_poll_record_result(&h.sched, job.device_id, nowMs, ok, changed);
            if (!ok) applyPollUnavailableJitter(h, job.device_id, nowMs);
        }
    }
    // Always release lane/peer busy flags even when completion was rejected/stale.
    if (job.lane == HAUS_LANE_HAP && h.hap_peers != nullptr) {
        const int pidx = res.has_hap_peer_idx && res.hap_peer_idx < HAUS_HUB_MAX_HAP_PEERS
                             ? static_cast<int>(res.hap_peer_idx)
                             : findHapPeerIndex(h, job.device_id);
        if (pidx >= 0 && h.hap_peers[pidx].in_use) {
            auto &slot = h.hap_peers[pidx];
            slot.io_busy = false;
            if (res.hap_db_refreshed) slot.needs_db_refresh = false;
            if (res.hap_session_opened && slot.session != nullptr && haus_hap_session_alive(slot.session)) {
                slot.subscribed = true;
                slot.backoff_ms = 2000U;
                setHapPeerPushHealth(h, static_cast<std::size_t>(pidx), true);
                if (slot.has_pending_addr) {
                    slot.has_pending_addr = false;
                    (void)persistHapPeerSlot(h, slot);
                }
            }
            if (res.hap_ev_count > 0U) {
                dispatchHapStagedEvents(h, static_cast<std::size_t>(pidx), res.hap_evs, res.hap_ev_count, nowMs);
            }
            if (slot.close_after_io || res.hap_session_dropped) {
                closeHapSlotSession(slot);
                setHapPeerPushHealth(h, static_cast<std::size_t>(pidx), false);
            }
        }
    }
    // A reset can unlock for disconnect. Finish using device metadata first.
    if (job.lane == HAUS_LANE_MQTT) {
        h.mqtt_busy = false;
        if (h.mqtt_reset || (h.mqtt != nullptr && !h.mqtt->connected)) releaseMqtt(h);
    }
    finishEsphomeExecIo(h, res, nowMs);
    return accepted;
}

inline haus_admit_result_t deviceAddImpl(haus_hub_t &h, const haus_hub_device_spec_t &spec, std::uint64_t nowMs,
                                         std::uint32_t *outId, std::uint32_t *outCamSignals) {
    const std::uint32_t id = spec.device_id != 0U ? spec.device_id : h.next_device_id;
    if (deviceHasDuplicateIdentity(h, spec, id)) return HAUS_ADMIT_INVALID;
    const haus_admit_result_t adm =
        haus_local_registry_admit(&h.devices, &h.policy, h.caps.design_mask, id, spec.proto, &spec.addr,
                                  spec.stable_id, spec.camera_evidence, outCamSignals);
    if (adm != HAUS_ADMIT_OK) return adm;

    auto *dev = findDevice(h, id);
    auto *meta = allocMeta(h, id);
    if (dev == nullptr) return HAUS_ADMIT_INVALID;
    const auto rollback = [&]() {
        freeMetaById(h, id);
        *dev = {};
        if (h.devices.count) --h.devices.count;
        return HAUS_ADMIT_INVALID;
    };
    if (meta == nullptr) return rollback();
    copyStr(meta->name, sizeof meta->name, spec.name != nullptr ? spec.name : "Device");
    copyStr(meta->room_id, sizeof meta->room_id, spec.room_id);
    meta->channel = spec.channel;
    meta->proto_ver = spec.proto_ver;
    if (isMatterProto(static_cast<std::uint8_t>(spec.proto))) {
        meta->matter_node_id = spec.matter_node_id; meta->matter_device_type = spec.matter_device_type;
        meta->matter_cap_mask = spec.matter_cap_mask != 0U ? spec.matter_cap_mask : haus::matter::kCapOnOff;
        meta->matter_endpoint_id = spec.matter_endpoint_id ? spec.matter_endpoint_id : (spec.channel ? spec.channel : 1U);
    } else { meta->hap_aid = spec.hap_aid; meta->hap_iid = spec.hap_iid; }
    if (!setMqttTopics(*meta, spec.mqtt_cmd_topic, spec.mqtt_state_topic, spec.mqtt_avail_topic,
                       spec.mqtt_level_cmd_topic, spec.mqtt_level_state_topic, spec.mqtt_cap_mask)) return rollback();
    meta->has_credential = spec.credential != nullptr && spec.credential_len > 0U;
    if (id >= h.next_device_id) h.next_device_id = id + 1U;
    if (h.store.mounted) {
        char key[24]; makeIdKey(key, "dev:", id);
        std::array<std::uint8_t, kDevRecBytes> enc{}; encodeDevice(*dev, *meta, enc);
        if (meta->has_credential &&
            haus_domain_put(&h.store, HAUS_REC_CREDENTIAL, key, spec.credential, spec.credential_len, true, nullptr) != HAUS_STORE_OK)
            return rollback();
        if (haus_domain_put(&h.store, HAUS_REC_DEVICE, key, enc.data(), enc.size(), false, &meta->config_seq) != HAUS_STORE_OK) {
            if (meta->has_credential) (void)haus_domain_delete(&h.store, HAUS_REC_CREDENTIAL, key, nullptr);
            return rollback();
        }
        if (spec.proto == HAUS_PROTO_MQTT && meta->mqtt_topics != nullptr)
            (void)saveMqttDeviceExt(h, id, *meta->mqtt_topics);
    }
    const bool mqttPush = spec.proto == HAUS_PROTO_MQTT && h.mqtt != nullptr && h.mqtt->connected;
    (void)haus_poll_register(&h.sched, id, laneForProto(spec.proto), false, mqttPush, nowMs);
    if (spec.proto == HAUS_PROTO_MQTT) mqttSubscribeNewDevice(h, *meta);
    if (outId != nullptr) *outId = id;
    emitLive(h, HAUS_LIVE_DEVICE_CHANGE, id, "added");
    return HAUS_ADMIT_OK;
}

inline bool deviceRemoveImpl(haus_hub_t &h, std::uint32_t devId) {
    auto *dev = findDevice(h, devId);
    if (!dev || (h.commissioning_busy && isMatterProto(dev->proto))) return false;
    const bool isHap = dev->proto == HAUS_PROTO_HAP_IP, isEsp = dev->proto == HAUS_PROTO_ESPHOME;
    const int hapPeerIdx = isHap ? findHapPeerIndex(h, devId) : -1;
    const int espPeerIdx = isEsp ? findEsphomePeerIndex(h, devId) : -1;
    if ((isHap && (h.commissioning_busy || (hapPeerIdx >= 0 && h.hap_peers && h.hap_peers[hapPeerIdx].io_busy))) ||
        (isEsp && (h.commissioning_busy || (espPeerIdx >= 0 && h.esphome_peers && h.esphome_peers[espPeerIdx].io_busy))))
        return false; // Refuse removal while peer session I/O or commissioning holds this peer.
    char key[24];
    makeIdKey(key, "dev:", devId);
    if (h.store.mounted && haus_domain_delete(&h.store, HAUS_REC_DEVICE, key, nullptr) != HAUS_STORE_OK)
        return false;
    if (h.exec != nullptr) (void)haus_exec_on_device_removed(h.exec, devId, h.clock.mono_ms);
    const auto *meta = findMeta(h, devId);
    const bool isMqtt = dev->proto == HAUS_PROTO_MQTT;
    haus_hub_mqtt_topics_t mqttCopy{};
    const bool hadMqttTopics = isMqtt && meta != nullptr && meta->mqtt_topics != nullptr;
    if (hadMqttTopics) mqttCopy = *meta->mqtt_topics;
    const auto node = meta && isMatterProto(dev->proto) ? meta->matter_node_id : 0U;
    const bool credential = meta && meta->has_credential;
    std::memset(dev, 0, sizeof *dev);
    if (h.devices.count > 0U) --h.devices.count;
    removeDeviceStateAndPeers(h, devId);
    bool clean = true;
    if (h.store.mounted) {
        if (credential && haus_domain_delete(&h.store, HAUS_REC_CREDENTIAL, key, nullptr) != HAUS_STORE_OK)
            clean = false;
        if (isHap) { makeIdKey(key, "hap:", devId); (void)haus_domain_delete(&h.store, HAUS_REC_ENDPOINT, key, nullptr); }
        if (isMqtt) { makeIdKey(key, "mq:", devId); (void)haus_domain_delete(&h.store, HAUS_REC_ENDPOINT, key, nullptr); }
    }
    if (hadMqttTopics) mqttUnsubscribeDeviceTopics(h, devId, mqttCopy);
    if (isHap) {
        const bool prevBusy = h.commissioning_busy; h.commissioning_busy = true;
        if (!unpairHapDeviceOnRemove(h, devId, hapPeerIdx)) clean = false;
        h.commissioning_busy = prevBusy;
    }
    if (isEsp) cleanupEsphomeDeviceOnRemove(h, devId, espPeerIdx);
    emitLive(h, HAUS_LIVE_DEVICE_CHANGE, devId, "removed");
    bool nodeStillUsed = false;
    if (node != 0U) {
        for (const auto *om : h.device_meta) {
            if (om != nullptr && om->in_use && om->matter_node_id == node) {
                const auto *od = findDevice(h, om->device_id);
                if (od != nullptr && isMatterProto(od->proto)) {
                    nodeStillUsed = true;
                    break;
                }
            }
        }
    }
    const auto port = h.matter;
    if (node && !nodeStillUsed && port.remove_node) {
        const auto lock = h.io_lock_fn;
        auto *ctx = h.io_lock_ctx;
        const bool busy = h.commissioning_busy;
        h.commissioning_busy = true;
        if (h.io_unlock_fn) h.io_unlock_fn(ctx);
        const bool removed = port.remove_node(port.ctx, node);
        if (lock) lock(ctx);
        h.commissioning_busy = busy;
        if (!removed) clean = false;
    }
    if (!clean) haus_diag_record(&h.diag, h.clock.mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                                 HAUS_DIAG_DEVICE_CLEANUP_FAILED, static_cast<std::int32_t>(devId));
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
        changed = applyPollOutcome(h, devId, res, findDevice(h, devId), findMetaConst(h, devId), nowMs);
    } else {
        ++h.poll_err_count;
        if (auto *d = findDevice(h, devId)) d->online = 0U;
    }
    (void)haus_poll_record_result(&h.sched, devId, nowMs, ok, changed);
    return ok;
}

inline bool applyStateCb(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t val,
                         std::uint8_t originKind, std::uint64_t nowMs) { return applyState(h, devId, propId, val, originKind, nowMs, nowMs); }
inline bool sceneActivateImpl(haus_hub_t &h, std::uint32_t scene, std::uint64_t now) {
    haus_action_reason_t error{};
    auto *r = startScene(h, scene, HAUS_ACTOR_SYSTEM_SCENE, now, nullptr, error);
    if (!r) return false;
    if (h.on_exec_wake) return r->admitted == r->count;
    drainInline(h, now);
    for (unsigned i = 0; i < r->count; ++i)
        if (r->members[i].state != HAUS_ACT_ACKNOWLEDGED && r->members[i].state != HAUS_ACT_CONFIRMED) return false;
    return true;
}

inline size_t sceneEnqueueImpl(haus_hub_t &h, std::uint32_t sceneId, std::uint32_t actorId, std::uint64_t nowMs,
                               std::uint64_t *outIds, std::size_t maxIds) {
    haus_action_reason_t error{};
    auto *r = startScene(h, sceneId, actorId ? actorId : HAUS_ACTOR_SYSTEM_SCENE, nowMs, nullptr, error);
    if (!r) return 0U;
    std::size_t n = 0;
    for (unsigned i = 0; outIds && i < r->count && n < maxIds; ++i)
        if (r->members[i].id) outIds[n++] = r->members[i].id;
    return r->admitted;
}

} // namespace haus::hub_detail
