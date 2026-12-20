/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Rule engine of the shared native core (Phase 78 §5.2): runs, modes, cascades, triggers and
 * the time tick over the storage in haus/rules.hpp. One implementation for the fixed C struct
 * (Nano/Mini, C ABI in src/automation) and the host profile (haus/host/automation.hpp).
 *
 * Commands go out through `ports.dispatch_cmd`, which may call back into the same engine (a
 * command that changes state triggers other rules). The engine therefore reads every table
 * entry again after a callback instead of caching it.
 */

#pragma once

#include "haus/rules.hpp"

#include <cstring>
#include <type_traits>

namespace haus::automation {

namespace detail {

template <Engine E> void finish(E &e, haus_active_run_t &run, haus_run_status_t status);
template <Engine E>
bool launch(E &e, std::uint16_t slot, haus_trigger_kind_t kind, std::uint64_t seq, std::uint8_t depth);

/** Sends one command unless it was sent within the dedup window; retries once before transmit. */
template <Engine E>
haus_cmd_result_t send(E &e, haus_active_run_t &run, std::uint8_t step, std::uint8_t sub,
                       const haus_device_cmd_t &cmd) {
    const std::uint64_t key = dedupKey(run.rule_id, run.trigger_seq, step, sub, run.steps_executed, cmd);
    if (seenOrAdd(e, key)) {
        ++run.commands_deduped;
        note(e, HAUS_DIAG_DEDUP_DROP, static_cast<std::int32_t>(run.rule_id));
        return HAUS_CMD_OK;
    }
    const std::uint8_t saved = e.current_cascade_depth;
    e.current_cascade_depth = static_cast<std::uint8_t>(run.cascade_depth + 1U);
    haus_cmd_result_t result = e.ports.dispatch_cmd(e.ports.ctx, key, &cmd);
    if (result == HAUS_CMD_FAILED_PRE_TX && cmd.idempotent != 0U)
        result = e.ports.dispatch_cmd(e.ports.ctx, key, &cmd);
    e.current_cascade_depth = saved;
    if (result == HAUS_CMD_OK) ++run.commands_sent;
    if (result == HAUS_CMD_UNCERTAIN_ACK)
        note(e, HAUS_DIAG_UNCERTAIN_ACK, static_cast<std::int32_t>(cmd.endpoint_id));
    return result;
}

template <Engine E> std::uint32_t activeFor(const E &e, std::uint32_t rule) {
    std::uint32_t n = 0;
    for (const haus_active_run_t &run : e.runs)
        if (run.active != 0U && run.rule_id == rule) ++n;
    return n;
}

/**
 * When the rule has no active run, starts its oldest queued trigger. A trigger refused at its
 * turn (conditions, cascade depth) is recorded and the next one gets its turn, so a refusal
 * never strands the rest of the queue. Callers have just freed a run slot.
 */
template <Engine E> void startQueued(E &e, std::uint16_t slot) {
    if (slot >= cap(e.rules) || e.rules[slot].in_use == 0U) return;
    const std::uint32_t rule = e.rules[slot].rule_id;
    while (activeFor(e, rule) == 0U) {
        std::uint32_t i = 0;
        while (i < cap(e.queue) && (e.queue[i].in_use == 0U || e.queue[i].rule_id != rule)) ++i;
        if (i == cap(e.queue)) return;
        const haus_queued_trigger_t next = e.queue[i];
        dropQueued(e, i);
        const auto kind = static_cast<haus_trigger_kind_t>(next.trigger_kind);
        if (launch(e, slot, kind, next.trigger_seq, next.cascade_depth)) return;
    }
}

template <Engine E> void finish(E &e, haus_active_run_t &run, haus_run_status_t status) {
    const std::uint16_t slot = run.rule_slot;
    recordHistory(e, run, status);
    run.active = 0U;
    startQueued(e, slot);
}

/** Outcome of one command step: keep going, or the status that ends the run. */
constexpr bool sent(haus_cmd_result_t result, haus_run_status_t &status) {
    if (result == HAUS_CMD_OK) return true;
    status = result == HAUS_CMD_UNCERTAIN_ACK ? HAUS_RUN_UNCERTAIN_ACK : HAUS_RUN_FAILED;
    return false;
}

/** Executes steps until the run waits on a delay, fails or completes. */
template <Engine E> void step(E &e, haus_active_run_t &run) {
    haus_rule_slot_t &slot = e.rules[run.rule_slot];
    if (slot.in_use == 0U || slot.rule_id != run.rule_id) {
        finish(e, run, HAUS_RUN_CANCELLED);
        return;
    }
    haus_run_status_t stop = HAUS_RUN_FAILED;
    while (run.active != 0U && run.step_index < slot.step_count) {
        if (run.waiting_delay != 0U) {
            if (e.clock->mono_ms < run.wake_mono_ms) return;
            run.waiting_delay = 0U;
            ++run.step_index;
            continue;
        }
        if (run.steps_executed >= kStepBudget) {
            note(e, HAUS_DIAG_LOOP_LIMIT, static_cast<std::int32_t>(run.rule_id));
            finish(e, run, HAUS_RUN_LOOP_LIMIT);
            return;
        }
        const haus_step_t &s = e.step_pool[slot.step_off + run.step_index];
        ++run.steps_executed;
        if constexpr (requires { e.admit_step; }) {
            if (e.admit_step != nullptr && (s.kind == HAUS_STEP_SCENE || s.kind == HAUS_STEP_DEVICE_CMD)) {
                // Deduplicate the whole invocation before handing it to the scheduler, including toggles.
                const auto cmd = s.kind == HAUS_STEP_SCENE ? haus_device_cmd_t{s.u.scene_id, 0U, 0U, 0} : s.u.cmd;
                const auto key = dedupKey(run.rule_id, run.trigger_seq, run.step_index, 0U, run.steps_executed, cmd);
                if (seenOrAdd(e, key)) {
                    ++run.commands_deduped;
                    note(e, HAUS_DIAG_DEDUP_DROP, static_cast<std::int32_t>(run.rule_id));
                } else if (!e.admit_step(e.ports.ctx, &run, &s)) {
                    return finish(e, run, HAUS_RUN_FAILED);
                }
                ++run.step_index;
                continue;
            }
        }
        switch (s.kind) {
        case HAUS_STEP_DEVICE_CMD:
            if (!sent(send(e, run, run.step_index, 0U, s.u.cmd), stop)) return finish(e, run, stop);
            ++run.step_index;
            break;
        case HAUS_STEP_SCENE: {
            const haus_scene_t *scene = findScene(e, s.u.scene_id);
            if (scene == nullptr) return finish(e, run, HAUS_RUN_FAILED);
            for (std::uint8_t j = 0; j < scene->action_count; ++j)
                if (!sent(send(e, run, run.step_index, j, scene->actions[j]), stop)) return finish(e, run, stop);
            ++run.step_index;
            break;
        }
        case HAUS_STEP_DELAY:
            run.waiting_delay = 1U;
            run.wake_mono_ms = e.clock->mono_ms + std::uint64_t{s.u.delay_ms};
            return;
        case HAUS_STEP_CONDITION:
            if (!holds(e, s.u.condition)) return finish(e, run, HAUS_RUN_SKIPPED_CONDITION);
            ++run.step_index;
            break;
        case HAUS_STEP_REPEAT_BEGIN:
            if (s.u.repeat_count > HAUS_MAX_LOOP_ITERATIONS) {
                note(e, HAUS_DIAG_LOOP_LIMIT, static_cast<std::int32_t>(run.rule_id));
                return finish(e, run, HAUS_RUN_LOOP_LIMIT);
            }
            run.in_repeat = 1U;
            run.repeat_remaining = s.u.repeat_count;
            run.repeat_body_start = static_cast<std::uint8_t>(run.step_index + 1U);
            ++run.step_index;
            break;
        case HAUS_STEP_REPEAT_END:
            if (run.in_repeat != 0U && run.repeat_remaining > 1U) {
                --run.repeat_remaining;
                run.step_index = run.repeat_body_start;
            } else {
                run.in_repeat = 0U;
                ++run.step_index;
            }
            break;
        default:
            break;
        }
    }
    if (run.active != 0U)
        finish(e, run, run.commands_sent == 0U && run.commands_deduped > 0U ? HAUS_RUN_DEDUPED : HAUS_RUN_COMPLETED);
}

/** History entry for a trigger that never became a run. */
template <Engine E>
void refuse(E &e, const haus_rule_slot_t &slot, haus_trigger_kind_t kind, std::uint64_t seq,
            haus_run_status_t status) {
    haus_active_run_t refused{};
    refused.run_id = ++e.next_run_id;
    refused.rule_id = slot.rule_id;
    refused.trigger_kind = static_cast<std::uint8_t>(kind);
    refused.trigger_seq = seq;
    refused.started_mono_ms = e.clock->mono_ms;
    recordHistory(e, refused, status);
}

/** Starts (or queues) a run for a fired trigger; true when it started or was queued. */
template <Engine E>
bool launch(E &e, std::uint16_t index, haus_trigger_kind_t kind, std::uint64_t seq, std::uint8_t depth) {
    haus_rule_slot_t &slot = e.rules[index];
    if (slot.in_use == 0U || slot.enabled == 0U) return false;
    if (depth >= HAUS_MAX_CASCADE_DEPTH) {
        note(e, HAUS_DIAG_LOOP_LIMIT, static_cast<std::int32_t>(slot.rule_id));
        refuse(e, slot, kind, seq, HAUS_RUN_LOOP_LIMIT);
        return false;
    }
    if (!conditionsHold(e, slot)) {
        refuse(e, slot, kind, seq, HAUS_RUN_SKIPPED_CONDITION);
        return false;
    }
    const std::uint32_t running = activeFor(e, slot.rule_id);
    if (running > 0U) {
        switch (slot.mode) {
        case HAUS_MODE_SINGLE:
            return false;
        case HAUS_MODE_RESTART:
            for (haus_active_run_t &run : e.runs) {
                if (run.active == 0U || run.rule_id != slot.rule_id) continue;
                recordHistory(e, run, HAUS_RUN_CANCELLED);
                run.active = 0U;
            }
            break;
        case HAUS_MODE_QUEUED:
            if (enqueue(e, index, slot.rule_id, kind, seq, depth)) return true;
            ++e.queue_drops;
            note(e, HAUS_DIAG_QUEUE_OVERFLOW, static_cast<std::int32_t>(slot.rule_id));
            return false;
        case HAUS_MODE_PARALLEL:
            if (running >= slot.max_parallel) return false;
            break;
        default:
            break;
        }
    }
    for (haus_active_run_t &run : e.runs) {
        if (run.active != 0U) continue;
        run = haus_active_run_t{};
        run.active = 1U;
        run.run_id = ++e.next_run_id;
        run.rule_id = slot.rule_id;
        run.rule_slot = index;
        run.trigger_kind = static_cast<std::uint8_t>(kind);
        run.trigger_seq = seq;
        run.cascade_depth = depth;
        run.started_mono_ms = e.clock->mono_ms;
        step(e, run);
        return true;
    }
    return false;
}

/** State triggers fire on their endpoint property (optionally only from/to given values);
 *  numeric ones when the value enters the configured range. */
constexpr bool fires(const haus_trigger_t &t, std::uint32_t endpoint, std::uint16_t property,
                     std::int32_t prev, std::int32_t next) {
    if (t.kind == HAUS_TRIG_STATE) {
        if (t.u.state.endpoint_id != endpoint || t.u.state.property_id != property) return false;
        if ((t.u.state.flags & HAUS_TRIG_FLAG_MATCH_FROM) != 0U && prev != t.u.state.from_value) return false;
        return (t.u.state.flags & HAUS_TRIG_FLAG_MATCH_TO) == 0U || next == t.u.state.to_value;
    }
    if (t.kind != HAUS_TRIG_NUMERIC || t.u.numeric.endpoint_id != endpoint || t.u.numeric.property_id != property)
        return false;
    const bool above = (t.u.numeric.flags & HAUS_TRIG_FLAG_HAS_ABOVE) != 0U;
    const bool below = (t.u.numeric.flags & HAUS_TRIG_FLAG_HAS_BELOW) != 0U;
    const auto inside = [&](std::int32_t v) {
        return (!above || v > t.u.numeric.above) && (!below || v < t.u.numeric.below);
    };
    return !inside(prev) && inside(next);
}

} // namespace detail

/** Binds the engine to its clock, optional diagnostics ring and ports; false without them. */
template <Engine E> bool init(E &e, haus_clock_t *clock, haus_diag_ring_t *diag, haus_auto_ports_t ports) {
    if (clock == nullptr || ports.read_state == nullptr || ports.dispatch_cmd == nullptr) return false;
    if constexpr (std::is_trivially_copyable_v<E>) {
        std::memset(&e, 0, sizeof(e)); // no 30 KB temporary on a small task stack
    } else {
        e.reset();
    }
    e.clock = clock;
    e.diag = diag;
    e.ports = ports;
    e.dedup_window_ms = HAUS_DEFAULT_DEDUP_WINDOW_MS;
    return true;
}

template <Engine E, typename Persist> bool registerScene(E &e, const haus_scene_t &scene, Persist persist) {
    if (scene.scene_id == 0U || scene.action_count == 0U || scene.action_count > HAUS_MAX_SCENE_ACTIONS)
        return false;
    for (std::uint8_t i = 0; i < scene.action_count; ++i)
        if (scene.actions[i].endpoint_id == 0U || scene.actions[i].command_id == 0U) return false;
    const std::uint32_t scenes = detail::cap(e.scenes);
    std::uint32_t free = scenes;
    for (std::uint32_t i = 0; i < scenes; ++i) {
        if (e.scene_used[i] != 0U && e.scenes[i].scene_id == scene.scene_id) {
            free = i;
            break;
        }
        if (e.scene_used[i] == 0U && free == scenes) free = i;
    }
    if (free == scenes || !persist(free)) return false;
    e.scene_used[free] = 1U;
    e.scenes[free] = scene;
    return true;
}

template <Engine E> bool registerScene(E &e, const haus_scene_t &scene) {
    return registerScene(e, scene, [](std::uint32_t) { return true; });
}

/** Cancels the rule's queued triggers and active runs; returns how many. */
template <Engine E> std::uint32_t cancelRule(E &e, std::uint32_t rule) {
    if (rule == 0U) return 0U;
    std::uint32_t cancelled = detail::dropQueuedFor(e, rule);
    for (haus_active_run_t &run : e.runs) {
        if (run.active == 0U || run.rule_id != rule) continue;
        detail::recordHistory(e, run, HAUS_RUN_CANCELLED);
        run.active = 0U;
        ++cancelled;
    }
    return cancelled;
}

/** Adds or replaces a rule (replacing cancels its runs first); false when invalid or full. */
template <Engine E, typename Persist = std::nullptr_t>
bool registerRule(E &e, const haus_rule_t &rule, Persist persist = nullptr) {
    if (!detail::validRule(rule, detail::cap(e.runs))) return false;
    const std::uint32_t rules = detail::cap(e.rules);
    std::uint32_t free = rules;
    for (std::uint32_t i = 0; i < rules; ++i) {
        const haus_rule_slot_t &slot = e.rules[i];
        if (slot.in_use != 0U && slot.rule_id == rule.rule_id) {
            free = i;
            break;
        }
        if (slot.in_use == 0U && free == rules) free = i;
    }
    if (free == rules) return false;
    const auto index = static_cast<std::uint16_t>(free);
    const auto &old = e.rules[index];
    const bool replacing = old.in_use != 0U;
    // The standalone C ABI cancels on a valid replacement attempt, even at capacity.
    // A transactional Hub edit cancels only when the new definition has committed.
    if constexpr (std::is_null_pointer_v<Persist>) {
        if (replacing) cancelRule(e, rule.rule_id);
    }
    if (rule.trigger_count > detail::cap(e.trig_pool) - e.trig_used + (replacing ? old.trigger_count : 0U) ||
        rule.cond_count > detail::cap(e.cond_pool) - e.cond_used + (replacing ? old.cond_count : 0U) ||
        rule.step_count > detail::cap(e.step_pool) - e.step_used + (replacing ? old.step_count : 0U)) return false;
    if constexpr (!std::is_null_pointer_v<Persist>) {
        if (!persist()) return false;
        if (replacing) cancelRule(e, rule.rule_id);
    }
    if (replacing) {
        detail::release(e, index);
    }
    return detail::store(e, index, rule);
}

template <Engine E> bool unregisterRule(E &e, std::uint32_t rule) {
    if (rule == 0U) return false;
    cancelRule(e, rule);
    for (std::uint32_t i = 0; i < detail::cap(e.rules); ++i) {
        if (e.rules[i].in_use == 0U || e.rules[i].rule_id != rule) continue;
        detail::release(e, static_cast<std::uint16_t>(i));
        return true;
    }
    return false;
}

/** Evaluates a single rule slot for a state transition (used by indexed event dispatch). */
template <Engine E>
std::uint32_t dispatchStateSlot(E &e, std::uint16_t slotIndex, std::uint32_t endpoint, std::uint16_t property,
                                std::int32_t prev, std::int32_t next, std::uint64_t seq) {
    if (endpoint == 0U || slotIndex >= detail::cap(e.rules)) return 0U;
    const haus_rule_slot_t &slot = e.rules[slotIndex];
    if (slot.in_use == 0U || slot.enabled == 0U) return 0U;
    for (std::uint8_t t = 0; t < slot.trigger_count; ++t) {
        const haus_trigger_t &tr = e.trig_pool[slot.trig_off + t];
        if (!detail::fires(tr, endpoint, property, prev, next)) continue;
        const auto kind = static_cast<haus_trigger_kind_t>(tr.kind);
        return detail::launch(e, slotIndex, kind, seq, e.current_cascade_depth) ? 1U : 0U;
    }
    return 0U;
}

/** A state change; each rule fires on its first matching trigger. Returns runs started/queued. */
template <Engine E>
std::uint32_t dispatchState(E &e, std::uint32_t endpoint, std::uint16_t property, std::int32_t prev,
                            std::int32_t next, std::uint64_t seq) {
    if (endpoint == 0U) return 0U;
    std::uint32_t triggered = 0U;
    for (std::uint32_t i = 0; i < detail::cap(e.rules); ++i) {
        const haus_rule_slot_t &slot = e.rules[i];
        if (slot.in_use == 0U || slot.enabled == 0U) continue;
        for (std::uint8_t t = 0; t < slot.trigger_count; ++t) {
            const haus_trigger_t &tr = e.trig_pool[slot.trig_off + t];
            if (!detail::fires(tr, endpoint, property, prev, next)) continue;
            const auto kind = static_cast<haus_trigger_kind_t>(tr.kind);
            if (detail::launch(e, static_cast<std::uint16_t>(i), kind, seq, e.current_cascade_depth)) ++triggered;
            break;
        }
    }
    return triggered;
}

/** An event; endpoint 0 in a trigger matches any endpoint. Returns runs started/queued. */
template <Engine E>
std::uint32_t dispatchEvent(E &e, std::uint32_t type, std::uint32_t endpoint, std::uint64_t seq) {
    if (type == 0U) return 0U;
    std::uint32_t triggered = 0U;
    for (std::uint32_t i = 0; i < detail::cap(e.rules); ++i) {
        const haus_rule_slot_t &slot = e.rules[i];
        if (slot.in_use == 0U || slot.enabled == 0U) continue;
        for (std::uint8_t t = 0; t < slot.trigger_count; ++t) {
            const haus_trigger_t &tr = e.trig_pool[slot.trig_off + t];
            if (tr.kind != HAUS_TRIG_EVENT || tr.u.event.event_type_id != type ||
                (tr.u.event.endpoint_id != 0U && tr.u.event.endpoint_id != endpoint))
                continue;
            if (detail::launch(e, static_cast<std::uint16_t>(i), HAUS_TRIG_EVENT, seq, e.current_cascade_depth))
                ++triggered;
            break;
        }
    }
    return triggered;
}

/**
 * Wakes delayed runs, then fires time triggers once per local day: on the minute, up to
 * HAUS_TIME_CATCHUP_MAX_MIN minutes late on the same day, or (if asked) at the end of a
 * spring-forward gap. Without trusted wall time only delays progress.
 */
template <Engine E> std::uint32_t tick(E &e) {
    std::uint32_t progressed = 0U;
    for (haus_active_run_t &run : e.runs) {
        if (run.active == 0U || run.waiting_delay == 0U || e.clock->mono_ms < run.wake_mono_ms) continue;
        detail::step(e, run);
        ++progressed;
    }
    const auto local = clock::localTime(*e.clock);
    if (!local) {
        e.has_last_tick_time = 0U;
        return progressed;
    }
    const auto minute = static_cast<std::uint16_t>(local->hour * 60U + local->minute);
    const bool catchup = e.has_last_tick_time != 0U && e.last_tick_date == local->yyyymmdd &&
                         minute > e.last_tick_min &&
                         static_cast<std::uint16_t>(minute - e.last_tick_min) <= HAUS_TIME_CATCHUP_MAX_MIN;
    for (std::uint32_t i = 0; i < detail::cap(e.rules); ++i) {
        const haus_rule_slot_t &slot = e.rules[i];
        if (slot.in_use == 0U || slot.enabled == 0U) continue;
        for (std::uint8_t t = 0; t < slot.trigger_count; ++t) {
            const auto index = static_cast<std::uint16_t>(slot.trig_off + t);
            const haus_trigger_t &tr = e.trig_pool[index];
            if (tr.kind != HAUS_TRIG_TIME || (tr.u.time.weekdays_mask & (1U << local->weekday)) == 0U) continue;
            if (e.trig_fire_date[index] == local->yyyymmdd) continue;
            const auto target = static_cast<std::uint16_t>(tr.u.time.hour * 60U + tr.u.time.minute);
            const bool gap = clock::springGap(&e.clock->tz, local->yyyymmdd, target);
            const bool fire = (!gap && minute == target) ||
                              (!gap && catchup && target > e.last_tick_min && target <= minute) ||
                              (gap && tr.u.time.dst_gap_policy == HAUS_DST_GAP_SHIFT_FORWARD && minute >= target);
            if (!fire) continue;
            e.trig_fire_date[index] = local->yyyymmdd;
            const std::uint64_t seq = (std::uint64_t{local->yyyymmdd} << 16) | target;
            if (detail::launch(e, static_cast<std::uint16_t>(i), HAUS_TRIG_TIME, seq, 0U)) ++progressed;
        }
    }
    e.has_last_tick_time = 1U;
    e.last_tick_date = local->yyyymmdd;
    e.last_tick_min = minute;
    return progressed;
}

template <Engine E> std::uint32_t activeRules(const E &e) {
    std::uint32_t n = 0U;
    for (const haus_rule_slot_t &slot : e.rules)
        if (slot.in_use != 0U && slot.enabled != 0U) ++n;
    return n;
}

template <Engine E> haus_arena_usage_t usage(const E &e) {
    haus_arena_usage_t u{};
    for (const haus_rule_slot_t &slot : e.rules)
        if (slot.in_use != 0U) ++u.rules_used;
    u.triggers_used = e.trig_used;
    u.conds_used = e.cond_used;
    u.steps_used = e.step_used;
    return u;
}

/** History record `offset` places before the newest one. */
template <Engine E> const haus_history_record_t *history(const E &e, std::uint32_t offset) {
    if (offset >= e.history_count) return nullptr;
    const std::uint32_t size = detail::cap(e.history);
    return &e.history[(e.history_head + size - 1U - offset) % size];
}

} // namespace haus::automation
