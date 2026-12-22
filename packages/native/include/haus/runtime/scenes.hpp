/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/runtime/hap_io.hpp"
#include "haus/runtime/hub.h"
#include "haus/runtime/proto/esphome.hpp"
#include "haus/sched/policy.hpp"

#include <cstdint>
#include <cstdlib>
#include <cstring>

// Lazy fixed arena. The action ring may recycle completed children while another child
// is still in flight. Retain the ordered results independently until the run is evictable.
struct haus_scene_runtime {
    struct Member {
        std::uint64_t id;
        std::uint32_t device;
        std::uint16_t command;
        std::uint8_t state, reason;
    };
    struct Run {
        std::uint64_t id, cause;
        std::uint32_t scene, rule, automationRun;
        std::uint8_t count, admitted, pending;
        bool waiting;
        Member members[HAUS_MAX_SCENE_ACTIONS];
    };
    struct Trace {
        std::uint64_t cause;
        std::uint32_t rule;
        std::uint8_t depth;
    };
    Run runs[HAUS_EXEC_QUEUE_CAP / 4U];
    Trace traces[HAUS_EXEC_QUEUE_CAP]; // indexed by scheduler slot, cleared on every new command
};

namespace haus::hub_detail {
using SceneRun = haus_scene_runtime::Run;
using Trace = haus_scene_runtime::Trace;

inline bool runInlineOnceImpl(haus_hub_t &h, std::uint64_t nowMs) {
    haus_exec_dispatch_t job{};
    haus_hub_io_target_t target{};
    if (!haus_hub_exec_claim(&h, nowMs, &job, &target)) return false;
    haus_hub_io_result_t res{};
    res.started_ms = nowMs;
    haus_hub_exec_run_unlocked(&job, &target, &res);
    haus_hub_exec_zeroize_target(&target);
    return haus_hub_exec_commit(&h, &job, &res, nowMs);
}

inline void drainInline(haus_hub_t &h, std::uint64_t nowMs) {
    if (h.on_exec_wake) return;
    for (unsigned i = 0; i < HAUS_EXEC_QUEUE_CAP && runInlineOnceImpl(h, nowMs); ++i) {}
}

inline haus_scene_runtime *ensureRuntime(haus_hub_t &h) {
    if (!h.scene_runtime)
        h.scene_runtime = static_cast<haus_scene_runtime *>(std::calloc(1U, sizeof(haus_scene_runtime)));
    return h.scene_runtime;
}

inline SceneRun *findRun(haus_hub_t &h, std::uint64_t id) {
    if (h.scene_runtime && id != 0U)
        for (auto &r : h.scene_runtime->runs)
            if (r.id == id) return &r;
    return nullptr;
}

inline void observeAction(void *ctx, const haus_action_t *a) {
    auto &h = *static_cast<haus_hub_t *>(ctx);
    if (!h.scene_runtime || !a->scene_id) return;
    for (auto &r : h.scene_runtime->runs) {
        if (r.scene != a->scene_id) continue;
        for (unsigned i = 0; i < r.count; ++i) {
            auto &m = r.members[i];
            if (m.id != a->action_id) continue;
            if (sched_detail::isActive(m.state)) --r.pending;
            m.state = a->state;
            m.reason = a->reason;
            return;
        }
    }
}

inline void setTrace(haus_hub_t &h, std::uint64_t id, const haus_active_run_t *run) {
    if (!h.scene_runtime) return;
    for (auto &a : h.exec->actions) {
        if (a.action_id != id) continue;
        auto &trace = h.scene_runtime->traces[&a - h.exec->actions];
        trace = run ? Trace{run->trigger_seq, run->rule_id, static_cast<std::uint8_t>(run->cascade_depth + 1U)}
                    : Trace{};
        break;
    }
}

inline bool cmdMatchesProp(std::uint16_t cmdId, std::uint16_t prop) {
    if (prop == HAUS_PROP_ON_OFF)
        return cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE || cmdId == HAUS_CMD_SET_LOCK ||
               cmdId == HAUS_CMD_SET_COVER_POS || cmdId == HAUS_CMD_SET_LEVEL;
    if (prop == HAUS_PROP_LEVEL)
        return cmdId == HAUS_CMD_SET_LEVEL || cmdId == HAUS_CMD_SET_FAN_SPEED || cmdId == HAUS_CMD_SET_THERMOSTAT_TEMP;
    if (prop == HAUS_PROP_POWER_W) // slot 2 is overloaded for color HSV / thermostat mode on non-power devices
        return cmdId == HAUS_CMD_SET_COLOR_HSV || cmdId == HAUS_CMD_SET_THERMOSTAT_MODE;
    if (prop == HAUS_PROP_COLOR_K)
        return cmdId == HAUS_CMD_SET_COLOR_TEMP;
    return false;
}

// Only the latest applicable write can explain a fresh observation. Never promote all
// acknowledgements on a device (e.g. a power reading does not confirm a brightness write).
inline Trace matchReport(haus_hub_t &h, std::uint32_t device, std::uint16_t prop, std::int32_t value,
                         std::uint64_t eventMs, std::uint64_t now) {
    if (!h.exec || prop > HAUS_PROP_COLOR_K) return {};
    const auto *meta = findMetaConst(h, device);
    const std::uint32_t caps = meta ? (meta->matter_cap_mask | (meta->hap_bindings ? meta->hap_bindings->cap_mask : 0U) |
                                       (meta->mqtt_topics ? meta->mqtt_topics->cap_mask : 0U) |
                                       (meta->esphome_binding ? meta->esphome_binding->cap_mask : 0U)) : 0U;
    haus_action_t *last = nullptr;
    for (auto &a : h.exec->actions) {
        if (!a.in_use || a.device_id != device || a.op_kind != HAUS_EXEC_OP_COMMAND || !a.attempts ||
            (last && last->action_id > a.action_id)) continue;
        if (!cmdMatchesProp(a.command_id, prop)) continue;
        if (prop == HAUS_PROP_POWER_W && (caps & matter::kCapPowerW) != 0U) continue;
        last = &a;
    }
    if (!last || (last->state != HAUS_ACT_ACKNOWLEDGED && last->state != HAUS_ACT_EXECUTING &&
                  last->state != HAUS_ACT_UNKNOWN && last->state != HAUS_ACT_CONFIRMED) ||
        eventMs < last->created_ms + last->started_rel_ms ||
        eventMs > sched_detail::deadlineAbs(*last) + 5000U) return {};
    const bool boolProp = (prop == HAUS_PROP_ON_OFF && last->command_id != HAUS_CMD_SET_COVER_POS);
    const auto expected = boolProp ? (last->arg_i32 != 0 ? 1 : 0) : last->arg_i32;
    if (expected != value) return {};
    if (last->state == HAUS_ACT_ACKNOWLEDGED && (prop != HAUS_PROP_ON_OFF || last->command_id != HAUS_CMD_SET_LEVEL)) {
        last->state = HAUS_ACT_CONFIRMED;
        last->finished_rel_ms = sched_detail::clampRelMs(now, last->created_ms);
        ++h.exec->stats.confirmed;
        observeAction(&h, last);
    }
    if (!h.scene_runtime) return {};
    auto &trace = h.scene_runtime->traces[last - h.exec->actions];
    const auto result = trace;
    if (last->command_id != HAUS_CMD_SET_LEVEL || prop == HAUS_PROP_LEVEL) trace.depth = 0;
    return result;
}

inline bool sessionReady(void *ctx, const haus_action_t *a) {
    auto &h = *static_cast<haus_hub_t *>(ctx);
    // Single MQTT broker socket and one outstanding controller operation in the IDF adapter.
    if (a->lane == HAUS_LANE_MQTT) return !h.mqtt_busy;
    if (a->lane == HAUS_LANE_LAN && h.esphome_peers != nullptr) {
        const int ep = findEsphomePeerIndex(h, a->device_id);
        if (ep >= 0 && h.esphome_peers[ep].io_busy) return false;
    }
    if (a->lane == HAUS_LANE_HAP) {
        if (h.hap_peers != nullptr) {
            const int pidx = findHapPeerIndex(h, a->device_id);
            if (pidx >= 0 && h.hap_peers[pidx].io_busy) return false;
        }
        // Paired bridges can expose multiple logical devices at one address.
        const haus_local_device_t *dev = nullptr;
        for (auto &d : h.devices.slots) if (d.in_use && d.device_id == a->device_id) dev = &d;
        if (dev) for (auto &other : h.exec->actions) {
            if (other.lane != HAUS_LANE_HAP || other.device_id == a->device_id ||
                (other.state != HAUS_ACT_EXECUTING &&
                 (other.state != HAUS_ACT_QUEUED || other.action_id >= a->action_id ||
                  other.not_before_rel_ms > 0U))) continue;
            for (auto &d : h.devices.slots)
                if (d.in_use && d.device_id == other.device_id && d.addr.port == dev->addr.port &&
                    d.addr.family == dev->addr.family && !std::memcmp(d.addr.bytes, dev->addr.bytes, sizeof d.addr.bytes))
                    return false;
        }
    }
    return a->lane != HAUS_LANE_MATTER || (!h.commissioning_busy && !h.exec->lane_active[HAUS_LANE_MATTER]);
}

inline bool admitCommand(haus_hub_t &h, const haus_device_cmd_t &cmd, const haus_active_run_t *run,
                         std::uint32_t actor, std::uint32_t scene, std::uint64_t now,
                         haus_scene_runtime::Member &member) {
    haus_hub_cmd_req_t req{};
    req.device_id = cmd.endpoint_id;
    req.command_id = cmd.command_id;
    req.arg_i32 = cmd.arg_i32;
    req.actor_id = actor;
    req.scene_id = scene;
    req.priority = scene ? HAUS_PRIO_SCENE : HAUS_PRIO_AUTOMATION;
    req.flags = HAUS_EXEC_FLAG_BARRIER;
    req.deadline_ms = scene ? 10000U : 8000U;
    req.max_retries = h.on_exec_wake ? (scene ? 1U : 2U) : 0U;
    member.device = req.device_id;
    member.command = cmd.command_id;
    haus_action_reason_t reason{};
    // A failing device must not pin every run record. Respect its backoff while
    // continuing admission for healthy siblings and allowing interactive probes.
    auto *d = sched_detail::findDeviceSlot(*h.exec, cmd.endpoint_id);
    if (scene && d && d->backoff_until_ms > now) {
        member.state = HAUS_ACT_REJECTED;
        reason = HAUS_ACT_REASON_DEVICE_OFFLINE;
    } else if (scene && d && d->slow && d->active_action_id) {
        member.state = HAUS_ACT_REJECTED;
        reason = HAUS_ACT_REASON_BACKPRESSURE;
    } else member.state = haus_hub_action_submit(&h, &req, now, &member.id, &reason);
    member.reason = reason;
    if (member.state == HAUS_ACT_QUEUED) {
        if (run) {
            setTrace(h, member.id, run);
            ++h.event_stats.actions_admitted;
        }
        return true;
    }
    if (run) ++h.event_stats.actions_rejected;
    haus_diag_record(&h.diag, now, HAUS_DIAG_SUBSYS_AUTO, HAUS_DIAG_ACTION_REJECTED, static_cast<std::int32_t>(reason));
    return false;
}

inline SceneRun *startScene(haus_hub_t &h, std::uint32_t scene, std::uint32_t actor, std::uint64_t now,
                            const haus_active_run_t *run, haus_action_reason_t &error) {
    error = HAUS_ACT_REASON_INVALID;
    for (std::size_t i = 0; i < HAUS_MAX_SCENES; ++i) {
        const auto &sc = h.automations.scenes[i];
        if (!h.automations.scene_used[i] || sc.scene_id != scene) continue;
        SceneRun *slot = nullptr;
        if (auto *rt = ensureRuntime(h)) {
            for (auto &r : rt->runs)
                if (!r.pending && !r.waiting && (!slot || r.id < slot->id)) slot = &r;
        }
        if (!slot) {
            error = h.scene_runtime ? HAUS_ACT_REASON_BACKPRESSURE : HAUS_ACT_REASON_ALLOC_FAILED;
            if (run) h.event_stats.actions_rejected += sc.action_count;
            haus_diag_record(&h.diag, now, HAUS_DIAG_SUBSYS_AUTO, HAUS_DIAG_ACTION_REJECTED, error);
            return nullptr;
        }
        auto &r = *slot;
        r = {};
        r.scene = scene;
        r.count = sc.action_count;
        if (run) {
            r.cause = run->trigger_seq;
            r.rule = run->rule_id;
            r.automationRun = run->run_id;
        }
        for (unsigned j = 0; j < r.count; ++j) {
            auto &m = r.members[j];
            if (admitCommand(h, sc.actions[j], run, actor, scene, now, m)) {
                if (!r.id) r.id = m.id;
                ++r.admitted;
                ++r.pending;
            }
        }
        return slot;
    }
    if (run) {
        ++h.event_stats.actions_rejected;
        haus_diag_record(&h.diag, now, HAUS_DIAG_SUBSYS_AUTO, HAUS_DIAG_ACTION_REJECTED, error);
    }
    return nullptr;
}

inline bool admitStep(void *ctx, haus_active_run_t *run, const haus_step_t *s) {
    auto &h = *static_cast<haus_hub_t *>(ctx);
    if (s->kind == HAUS_STEP_SCENE) {
        haus_action_reason_t error{};
        const auto *r = startScene(h, s->u.scene_id, HAUS_ACTOR_SYSTEM_AUTO, h.clock.mono_ms, run, error);
        if (!r) return false;
        run->commands_sent += r->admitted;
        return r->admitted == r->count;
    }
    haus_scene_runtime::Member m{};
    if (!ensureRuntime(h)) {
        ++h.event_stats.actions_rejected;
        haus_diag_record(&h.diag, h.clock.mono_ms, HAUS_DIAG_SUBSYS_AUTO, HAUS_DIAG_ACTION_REJECTED, HAUS_ACT_REASON_ALLOC_FAILED);
        return false;
    }
    if (!admitCommand(h, s->u.cmd, run, HAUS_ACTOR_SYSTEM_AUTO, 0U, h.clock.mono_ms, m)) return false;
    ++run->commands_sent;
    return true;
}
} // namespace haus::hub_detail
