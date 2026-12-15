/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Field-by-field comparison of two rule engines (any two storages satisfying
 * haus::automation::Engine) and of two simulated worlds. Union members are compared by their
 * kind, so padding never decides a verdict.
 */

#pragma once

#include "world.hpp"

namespace autotest {

inline bool same(const haus_device_cmd_t &a, const haus_device_cmd_t &b) {
    return a.endpoint_id == b.endpoint_id && a.command_id == b.command_id && a.idempotent == b.idempotent &&
           a.arg_i32 == b.arg_i32;
}

inline bool same(const haus_condition_t &a, const haus_condition_t &b) {
    if (a.kind != b.kind || a.negate != b.negate) return false;
    if (a.kind == HAUS_COND_STATE)
        return a.u.state.property_id == b.u.state.property_id && a.u.state.op == b.u.state.op &&
               a.u.state.endpoint_id == b.u.state.endpoint_id && a.u.state.value == b.u.state.value;
    if (a.kind == HAUS_COND_TIME)
        return a.u.time.after_min == b.u.time.after_min && a.u.time.before_min == b.u.time.before_min &&
               a.u.time.weekdays_mask == b.u.time.weekdays_mask;
    return true;
}

inline bool same(const haus_trigger_t &a, const haus_trigger_t &b) {
    if (a.kind != b.kind) return false;
    switch (a.kind) {
    case HAUS_TRIG_STATE:
        return a.u.state.endpoint_id == b.u.state.endpoint_id && a.u.state.property_id == b.u.state.property_id &&
               a.u.state.flags == b.u.state.flags && a.u.state.from_value == b.u.state.from_value &&
               a.u.state.to_value == b.u.state.to_value;
    case HAUS_TRIG_NUMERIC:
        return a.u.numeric.endpoint_id == b.u.numeric.endpoint_id &&
               a.u.numeric.property_id == b.u.numeric.property_id && a.u.numeric.flags == b.u.numeric.flags &&
               a.u.numeric.above == b.u.numeric.above && a.u.numeric.below == b.u.numeric.below;
    case HAUS_TRIG_EVENT:
        return a.u.event.event_type_id == b.u.event.event_type_id && a.u.event.endpoint_id == b.u.event.endpoint_id;
    case HAUS_TRIG_TIME:
        return a.u.time.hour == b.u.time.hour && a.u.time.minute == b.u.time.minute &&
               a.u.time.weekdays_mask == b.u.time.weekdays_mask && a.u.time.dst_gap_policy == b.u.time.dst_gap_policy;
    default:
        return true;
    }
}

inline bool same(const haus_step_t &a, const haus_step_t &b) {
    if (a.kind != b.kind) return false;
    switch (a.kind) {
    case HAUS_STEP_DEVICE_CMD: return same(a.u.cmd, b.u.cmd);
    case HAUS_STEP_SCENE: return a.u.scene_id == b.u.scene_id;
    case HAUS_STEP_DELAY: return a.u.delay_ms == b.u.delay_ms;
    case HAUS_STEP_CONDITION: return same(a.u.condition, b.u.condition);
    case HAUS_STEP_REPEAT_BEGIN: return a.u.repeat_count == b.u.repeat_count;
    default: return true;
    }
}

inline bool same(const haus_rule_slot_t &a, const haus_rule_slot_t &b) {
    return a.rule_id == b.rule_id && a.trig_off == b.trig_off && a.cond_off == b.cond_off &&
           a.step_off == b.step_off && a.in_use == b.in_use && a.enabled == b.enabled && a.mode == b.mode &&
           a.max_parallel == b.max_parallel && a.cond_combine == b.cond_combine &&
           a.trigger_count == b.trigger_count && a.cond_count == b.cond_count && a.step_count == b.step_count;
}

inline bool same(const haus_scene_t &a, const haus_scene_t &b) {
    if (a.scene_id != b.scene_id || a.action_count != b.action_count) return false;
    for (uint32_t i = 0; i < HAUS_MAX_SCENE_ACTIONS; ++i)
        if (!same(a.actions[i], b.actions[i])) return false;
    return true;
}

inline bool same(const haus_active_run_t &a, const haus_active_run_t &b) {
    return a.active == b.active && a.trigger_kind == b.trigger_kind && a.cascade_depth == b.cascade_depth &&
           a.step_index == b.step_index && a.waiting_delay == b.waiting_delay &&
           a.repeat_body_start == b.repeat_body_start && a.in_repeat == b.in_repeat && a.rule_slot == b.rule_slot &&
           a.steps_executed == b.steps_executed && a.commands_sent == b.commands_sent &&
           a.commands_deduped == b.commands_deduped && a.repeat_remaining == b.repeat_remaining &&
           a.run_id == b.run_id && a.rule_id == b.rule_id && a.trigger_seq == b.trigger_seq &&
           a.wake_mono_ms == b.wake_mono_ms && a.started_mono_ms == b.started_mono_ms;
}

inline bool same(const haus_queued_trigger_t &a, const haus_queued_trigger_t &b) {
    return a.in_use == b.in_use && a.trigger_kind == b.trigger_kind && a.cascade_depth == b.cascade_depth &&
           a.rule_slot == b.rule_slot && a.rule_id == b.rule_id && a.trigger_seq == b.trigger_seq;
}

inline bool same(const haus_history_record_t &a, const haus_history_record_t &b) {
    return a.run_id == b.run_id && a.rule_id == b.rule_id && a.trigger_kind == b.trigger_kind &&
           a.status == b.status && a.steps_executed == b.steps_executed && a.commands_sent == b.commands_sent &&
           a.commands_deduped == b.commands_deduped && a.trigger_seq == b.trigger_seq &&
           a.started_mono_ms == b.started_mono_ms && a.finished_mono_ms == b.finished_mono_ms;
}

inline bool same(const haus_dedup_entry_t &a, const haus_dedup_entry_t &b) {
    return a.in_use == b.in_use && a.key == b.key && a.mono_ms == b.mono_ms;
}

template <typename A, typename B> void sameTable(const A &a, const B &b, uint32_t count, const char *what) {
    for (uint32_t i = 0; i < count; ++i)
        if (!same(a[i], b[i])) fail(what);
}

/** Every observable field; pool entries past the used mark are stale in both and skipped. */
template <autom::Engine A, autom::Engine B> void sameEngine(const A &a, const B &b) {
    check(a.dedup_window_ms == b.dedup_window_ms && a.next_run_id == b.next_run_id &&
              a.current_cascade_depth == b.current_cascade_depth && a.has_last_tick_time == b.has_last_tick_time &&
              a.last_tick_min == b.last_tick_min && a.last_tick_date == b.last_tick_date,
          "engine scalars");
    check(a.trig_used == b.trig_used && a.cond_used == b.cond_used && a.step_used == b.step_used, "pool marks");
    check(a.history_head == b.history_head && a.history_count == b.history_count && a.dedup_head == b.dedup_head &&
              a.queue_drops == b.queue_drops,
          "ring heads");
    check(std::size(a.rules) == std::size(b.rules) && std::size(a.runs) == std::size(b.runs), "capacities");
    sameTable(a.rules, b.rules, static_cast<uint32_t>(std::size(a.rules)), "rule slot");
    sameTable(a.trig_pool, b.trig_pool, a.trig_used, "trigger pool");
    for (uint32_t i = 0; i < a.trig_used; ++i) check(a.trig_fire_date[i] == b.trig_fire_date[i], "fire date");
    sameTable(a.cond_pool, b.cond_pool, a.cond_used, "condition pool");
    sameTable(a.step_pool, b.step_pool, a.step_used, "step pool");
    sameTable(a.queue, b.queue, static_cast<uint32_t>(std::size(a.queue)), "queue");
    sameTable(a.scenes, b.scenes, static_cast<uint32_t>(std::size(a.scenes)), "scene");
    for (uint32_t i = 0; i < std::size(a.scenes); ++i) check(a.scene_used[i] == b.scene_used[i], "scene used");
    sameTable(a.runs, b.runs, static_cast<uint32_t>(std::size(a.runs)), "run");
    sameTable(a.history, b.history, static_cast<uint32_t>(std::size(a.history)), "history");
    sameTable(a.dedup, b.dedup, static_cast<uint32_t>(std::size(a.dedup)), "dedup");
}

inline void sameDiag(const haus_diag_ring_t &a, const haus_diag_ring_t &b) {
    check(a.head == b.head && a.count == b.count && a.total_logged == b.total_logged &&
              a.dropped_overwritten == b.dropped_overwritten,
          "diag counters");
    for (uint32_t i = 0; i < HAUS_DIAG_RING_CAP; ++i) {
        const haus_diag_entry_t &x = a.entries[i];
        const haus_diag_entry_t &y = b.entries[i];
        check(x.mono_ms == y.mono_ms && x.code == y.code && x.subsystem == y.subsystem && x.detail == y.detail,
              "diag entry");
    }
}

/** Two worlds after the same operation: engines, diagnostics, commands and device state. */
inline void sameWorld(const World &a, const World &b) {
    if (a.c != nullptr && b.c != nullptr) sameEngine(*a.c, *b.c);
    else if (a.c != nullptr && b.host != nullptr) sameEngine(*a.c, *b.host);
    else fail("world pairing");
    sameDiag(a.diag, b.diag);
    check(a.ordinal == b.ordinal && a.calls == b.calls, "commands sent");
    check(a.state == b.state, "device state");
}

/**
 * Queue invariants of the fixed engine: queued triggers are contiguous at the front (so array
 * order is arrival order), and every rule with queued triggers has an active run.
 */
template <autom::Engine E> void queueSound(const E &e) {
    bool gap = false;
    for (const haus_queued_trigger_t &q : e.queue) {
        if (q.in_use == 0U) {
            gap = true;
            continue;
        }
        check(!gap, "queued triggers stay contiguous");
        check(autom::detail::activeFor(e, q.rule_id) > 0U, "no queued trigger waits without a run");
    }
}

} // namespace autotest
