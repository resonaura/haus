/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Rule storage and evaluation for the rule engine of the shared native core (Phase 78 §5.2):
 * validation, the compacted arena pools, conditions, command de-duplication, run history and
 * the trigger queue. Generic over the engine storage (haus/automation.hpp states the concept):
 * the fixed C struct on Nano/Mini, vectors sized at runtime on hosts. No heap, exceptions or
 * RTTI in this header.
 */

#pragma once

#include "haus/automation.h"
#include "haus/clock.hpp"
#include "haus/diag.hpp"

#include <algorithm>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <span>

namespace haus::automation {

/** Engine state: the C struct or haus::automation::Host, with the same field names. */
template <typename E>
concept Engine = requires(E &e) {
    std::span<haus_rule_slot_t>(e.rules);
    std::span<haus_trigger_t>(e.trig_pool);
    std::span<std::uint32_t>(e.trig_fire_date);
    std::span<haus_condition_t>(e.cond_pool);
    std::span<haus_step_t>(e.step_pool);
    std::span<haus_queued_trigger_t>(e.queue);
    std::span<haus_scene_t>(e.scenes);
    std::span<std::uint8_t>(e.scene_used);
    std::span<haus_active_run_t>(e.runs);
    std::span<haus_history_record_t>(e.history);
    std::span<haus_dedup_entry_t>(e.dedup);
    { e.clock } -> std::convertible_to<haus_clock_t *>;
    { e.diag } -> std::convertible_to<haus_diag_ring_t *>;
    { e.ports } -> std::convertible_to<haus_auto_ports_t>;
    { e.dedup_window_ms } -> std::convertible_to<std::uint64_t>;
    { e.next_run_id } -> std::convertible_to<std::uint32_t>;
    { e.current_cascade_depth } -> std::convertible_to<std::uint8_t>;
    { e.trig_used } -> std::convertible_to<std::uint16_t>;
    { e.history_head } -> std::convertible_to<std::uint32_t>;
    { e.dedup_head } -> std::convertible_to<std::uint32_t>;
    { e.queue_drops } -> std::convertible_to<std::uint64_t>;
};

/** Upper bound on a run's executed steps: every step of a rule, repeated the maximum times. */
inline constexpr std::uint32_t kStepBudget = HAUS_MAX_LOOP_ITERATIONS * HAUS_MAX_STEPS_PER_RULE;

namespace detail {

template <typename T> constexpr std::uint32_t cap(const T &table) {
    return static_cast<std::uint32_t>(std::size(table));
}

template <Engine E> void note(E &e, std::uint16_t code, std::int32_t detail) {
    if (e.diag != nullptr) diag::record(*e.diag, e.clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO, code, detail);
}

constexpr std::uint64_t fnvMix(std::uint64_t h, std::uint64_t v) {
    for (unsigned i = 0; i < 8U; ++i) {
        h ^= (v >> (i * 8U)) & 0xffU;
        h *= 1099511628211ULL;
    }
    return h;
}

/** Stable key of one command of one run, so a replayed trigger never repeats a command. */
constexpr std::uint64_t dedupKey(std::uint32_t rule, std::uint64_t seq, std::uint8_t step,
                                 std::uint8_t sub, std::uint16_t ordinal, const haus_device_cmd_t &cmd) {
    std::uint64_t h = 14695981039346656037ULL;
    h = fnvMix(h, rule);
    h = fnvMix(h, seq);
    h = fnvMix(h, (std::uint64_t{ordinal} << 16) | (std::uint64_t{step} << 8) | sub);
    h = fnvMix(h, cmd.endpoint_id);
    h = fnvMix(h, cmd.command_id);
    h = fnvMix(h, static_cast<std::uint32_t>(cmd.arg_i32));
    return h != 0U ? h : 1U;
}

/** True when `key` was sent within the window; otherwise remembers it (oldest entry replaced). */
template <Engine E> bool seenOrAdd(E &e, std::uint64_t key) {
    const std::uint64_t now = e.clock->mono_ms;
    for (const haus_dedup_entry_t &d : e.dedup)
        if (d.in_use && d.key == key && now >= d.mono_ms && now - d.mono_ms <= e.dedup_window_ms) return true;
    haus_dedup_entry_t &d = e.dedup[e.dedup_head];
    d.in_use = 1U;
    d.key = key;
    d.mono_ms = now;
    e.dedup_head = (e.dedup_head + 1U) % cap(e.dedup);
    return false;
}

template <Engine E> void recordHistory(E &e, const haus_active_run_t &run, haus_run_status_t status) {
    haus_history_record_t &rec = e.history[e.history_head];
    rec.run_id = run.run_id;
    rec.rule_id = run.rule_id;
    rec.trigger_kind = run.trigger_kind;
    rec.trigger_seq = run.trigger_seq;
    rec.started_mono_ms = run.started_mono_ms;
    rec.finished_mono_ms = e.clock->mono_ms;
    rec.status = static_cast<std::uint8_t>(status);
    rec.steps_executed = run.steps_executed;
    rec.commands_sent = run.commands_sent;
    rec.commands_deduped = run.commands_deduped;
    e.history_head = (e.history_head + 1U) % cap(e.history);
    if (e.history_count < cap(e.history)) ++e.history_count;
}

constexpr bool validCondition(const haus_condition_t &c) {
    if (c.kind == HAUS_COND_STATE) return c.u.state.endpoint_id != 0U && c.u.state.op <= HAUS_OP_LTE;
    if (c.kind != HAUS_COND_TIME) return false;
    if (c.u.time.after_min >= 1440U || c.u.time.before_min >= 1440U) return false;
    return (c.u.time.weekdays_mask & 0x80U) == 0U;
}

constexpr bool validTrigger(const haus_trigger_t &t) {
    switch (t.kind) {
    case HAUS_TRIG_STATE:
        return t.u.state.endpoint_id != 0U;
    case HAUS_TRIG_NUMERIC: {
        const bool above = (t.u.numeric.flags & HAUS_TRIG_FLAG_HAS_ABOVE) != 0U;
        const bool below = (t.u.numeric.flags & HAUS_TRIG_FLAG_HAS_BELOW) != 0U;
        if (t.u.numeric.endpoint_id == 0U || (!above && !below)) return false;
        return !(above && below && t.u.numeric.below <= t.u.numeric.above);
    }
    case HAUS_TRIG_EVENT:
        return t.u.event.event_type_id != 0U;
    case HAUS_TRIG_TIME:
        return clock::scheduleValid(t.u.time.hour, t.u.time.minute, t.u.time.weekdays_mask) &&
               t.u.time.dst_gap_policy <= HAUS_DST_GAP_SHIFT_FORWARD;
    default:
        return false;
    }
}

/** Steps must be well formed and repeats properly nested (one level, always closed). */
constexpr bool validSteps(const haus_rule_t &r) {
    bool open = false;
    for (std::uint8_t i = 0; i < r.step_count; ++i) {
        const haus_step_t &s = r.steps[i];
        switch (s.kind) {
        case HAUS_STEP_DEVICE_CMD:
            if (s.u.cmd.endpoint_id == 0U || s.u.cmd.command_id == 0U) return false;
            break;
        case HAUS_STEP_SCENE:
            if (s.u.scene_id == 0U) return false;
            break;
        case HAUS_STEP_DELAY:
            if (s.u.delay_ms == 0U) return false;
            break;
        case HAUS_STEP_CONDITION:
            if (!validCondition(s.u.condition)) return false;
            break;
        case HAUS_STEP_REPEAT_BEGIN:
            if (open || s.u.repeat_count == 0U) return false;
            open = true;
            break;
        case HAUS_STEP_REPEAT_END:
            if (!open) return false;
            open = false;
            break;
        default:
            return false;
        }
    }
    return !open;
}

/** `maxRuns` bounds parallel mode: the engine's run table size. */
constexpr bool validRule(const haus_rule_t &r, std::uint32_t maxRuns) {
    if (r.rule_id == 0U) return false;
    if (r.trigger_count == 0U || r.trigger_count > HAUS_MAX_TRIGGERS_PER_RULE) return false;
    if (r.cond_count > HAUS_MAX_CONDS_PER_RULE) return false;
    if (r.step_count == 0U || r.step_count > HAUS_MAX_STEPS_PER_RULE) return false;
    if (r.mode > HAUS_MODE_PARALLEL) return false;
    if (r.mode == HAUS_MODE_PARALLEL && (r.max_parallel == 0U || r.max_parallel > maxRuns)) return false;
    for (std::uint8_t i = 0; i < r.trigger_count; ++i)
        if (!validTrigger(r.triggers[i])) return false;
    for (std::uint8_t i = 0; i < r.cond_count; ++i)
        if (!validCondition(r.conditions[i])) return false;
    return validSteps(r);
}

constexpr bool compare(std::int32_t current, std::uint8_t op, std::int32_t value) {
    switch (op) {
    case HAUS_OP_EQ: return current == value;
    case HAUS_OP_NEQ: return current != value;
    case HAUS_OP_GT: return current > value;
    case HAUS_OP_GTE: return current >= value;
    case HAUS_OP_LT: return current < value;
    case HAUS_OP_LTE: return current <= value;
    default: return false;
    }
}

/** Time windows may wrap midnight; equal ends mean the whole day. */
constexpr bool inWindow(std::uint16_t minute, std::uint16_t after, std::uint16_t before) {
    if (after == before) return true;
    if (after < before) return minute >= after && minute < before;
    return minute >= after || minute < before;
}

/** Unreadable state and untrusted wall time both fail closed (before negation). */
template <Engine E> bool holds(E &e, const haus_condition_t &c) {
    bool raw = false;
    if (c.kind == HAUS_COND_STATE) {
        std::int32_t current = 0;
        if (!e.ports.read_state(e.ports.ctx, c.u.state.endpoint_id, c.u.state.property_id, &current))
            return false;
        raw = compare(current, c.u.state.op, c.u.state.value);
    } else if (c.kind == HAUS_COND_TIME) {
        const auto local = clock::localTime(*e.clock);
        if (!local) {
            note(e, HAUS_DIAG_UNTRUSTED_WALL, 0);
            return false;
        }
        const auto minute = static_cast<std::uint16_t>(local->hour * 60U + local->minute);
        raw = !(c.u.time.weekdays_mask != 0U && (c.u.time.weekdays_mask & (1U << local->weekday)) == 0U) &&
              inWindow(minute, c.u.time.after_min, c.u.time.before_min);
    }
    return c.negate != 0U ? !raw : raw;
}

template <Engine E> bool conditionsHold(E &e, const haus_rule_slot_t &slot) {
    if (slot.cond_count == 0U) return true;
    if (slot.cond_combine == HAUS_COND_COMBINE_OR) {
        for (std::uint8_t i = 0; i < slot.cond_count; ++i)
            if (holds(e, e.cond_pool[slot.cond_off + i])) return true;
        return false;
    }
    for (std::uint8_t i = 0; i < slot.cond_count; ++i)
        if (!holds(e, e.cond_pool[slot.cond_off + i])) return false;
    return true;
}

template <Engine E> const haus_scene_t *findScene(const E &e, std::uint32_t id) {
    for (std::uint32_t i = 0; i < cap(e.scenes); ++i)
        if (e.scene_used[i] != 0U && e.scenes[i].scene_id == id) return &e.scenes[i];
    return nullptr;
}

/** Removes `count` entries at `offset` from a pool and moves later rules' offsets down. */
template <Engine E, typename Pool, typename Offset>
void compact(E &e, std::uint16_t self, Pool &pool, std::uint16_t &used, std::uint16_t offset,
             std::uint16_t count, Offset member) {
    const auto tail = static_cast<std::uint16_t>(used - (offset + count));
    if (tail > 0U) {
        const auto first = std::begin(pool) + offset;
        std::copy(first + count, first + count + tail, first);
    }
    used = static_cast<std::uint16_t>(used - count);
    for (std::uint32_t i = 0; i < cap(e.rules); ++i) {
        haus_rule_slot_t &other = e.rules[i];
        if (other.in_use != 0U && i != self && other.*member > offset)
            other.*member = static_cast<std::uint16_t>(other.*member - count);
    }
}

template <Engine E> void release(E &e, std::uint16_t index) {
    haus_rule_slot_t &s = e.rules[index];
    if (s.in_use == 0U) return;
    if (s.trigger_count > 0U) {
        const auto tail = static_cast<std::uint16_t>(e.trig_used - (s.trig_off + s.trigger_count));
        if (tail > 0U) {
            const auto first = std::begin(e.trig_fire_date) + s.trig_off;
            std::copy(first + s.trigger_count, first + s.trigger_count + tail, first);
        }
        compact(e, index, e.trig_pool, e.trig_used, s.trig_off, s.trigger_count, &haus_rule_slot_t::trig_off);
    }
    if (s.cond_count > 0U)
        compact(e, index, e.cond_pool, e.cond_used, s.cond_off, s.cond_count, &haus_rule_slot_t::cond_off);
    if (s.step_count > 0U)
        compact(e, index, e.step_pool, e.step_used, s.step_off, s.step_count, &haus_rule_slot_t::step_off);
    s = haus_rule_slot_t{};
}

/** Copies a validated rule into the pools behind slot `index`; false when a pool is full. */
template <Engine E> bool store(E &e, std::uint16_t index, const haus_rule_t &rule) {
    if (std::uint32_t{e.trig_used} + rule.trigger_count > cap(e.trig_pool)) return false;
    if (std::uint32_t{e.cond_used} + rule.cond_count > cap(e.cond_pool)) return false;
    if (std::uint32_t{e.step_used} + rule.step_count > cap(e.step_pool)) return false;

    haus_rule_slot_t &s = e.rules[index];
    s = haus_rule_slot_t{};
    s.in_use = 1U;
    s.rule_id = rule.rule_id;
    s.enabled = rule.enabled;
    s.mode = rule.mode;
    s.max_parallel = rule.max_parallel;
    s.cond_combine = rule.cond_combine;
    s.trigger_count = rule.trigger_count;
    s.cond_count = rule.cond_count;
    s.step_count = rule.step_count;

    s.trig_off = e.trig_used;
    std::copy_n(rule.triggers, rule.trigger_count, std::begin(e.trig_pool) + s.trig_off);
    std::fill_n(std::begin(e.trig_fire_date) + s.trig_off, rule.trigger_count, 0U);
    e.trig_used = static_cast<std::uint16_t>(e.trig_used + rule.trigger_count);

    s.cond_off = e.cond_used;
    std::copy_n(rule.conditions, rule.cond_count, std::begin(e.cond_pool) + s.cond_off);
    e.cond_used = static_cast<std::uint16_t>(e.cond_used + rule.cond_count);

    s.step_off = e.step_used;
    std::copy_n(rule.steps, rule.step_count, std::begin(e.step_pool) + s.step_off);
    e.step_used = static_cast<std::uint16_t>(e.step_used + rule.step_count);
    return true;
}

template <Engine E> std::uint32_t queuedFor(const E &e, std::uint32_t rule) {
    std::uint32_t n = 0;
    for (const haus_queued_trigger_t &q : e.queue)
        if (q.in_use != 0U && q.rule_id == rule) ++n;
    return n;
}

/*
 * Queued triggers stay contiguous at the front of the queue in arrival order: enqueue takes the
 * first free entry (the end), and removal shifts later entries down. The oldest trigger of a
 * rule is therefore its first entry.
 */

/** Removes entry `index`, keeping the order of the entries behind it. */
template <Engine E> void dropQueued(E &e, std::uint32_t index) {
    std::uint32_t last = index;
    for (; last + 1U < cap(e.queue) && e.queue[last + 1U].in_use != 0U; ++last)
        e.queue[last] = e.queue[last + 1U];
    e.queue[last].in_use = 0U;
}

/** Removes every queued trigger of `rule` (stable); returns how many. */
template <Engine E> std::uint32_t dropQueuedFor(E &e, std::uint32_t rule) {
    std::uint32_t kept = 0U;
    std::uint32_t dropped = 0U;
    for (std::uint32_t i = 0; i < cap(e.queue); ++i) {
        const haus_queued_trigger_t q = e.queue[i];
        if (q.in_use == 0U) continue;
        if (q.rule_id == rule) {
            ++dropped;
            continue;
        }
        e.queue[kept++] = q;
    }
    for (std::uint32_t i = kept; i < cap(e.queue); ++i) e.queue[i].in_use = 0U;
    return dropped;
}

template <Engine E>
bool enqueue(E &e, std::uint16_t slot, std::uint32_t rule, haus_trigger_kind_t kind, std::uint64_t seq,
             std::uint8_t depth) {
    if (queuedFor(e, rule) >= HAUS_MAX_QUEUE_PER_RULE) return false;
    for (haus_queued_trigger_t &q : e.queue) {
        if (q.in_use != 0U) continue;
        q.in_use = 1U;
        q.rule_slot = slot;
        q.rule_id = rule;
        q.trigger_kind = static_cast<std::uint8_t>(kind);
        q.trigger_seq = seq;
        q.cascade_depth = depth;
        return true;
    }
    return false;
}

} // namespace detail
} // namespace haus::automation
