/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the rule engine (Phase 78 §5.4): Air, Pro, Max and DIY hubs size the rule,
 * pool, queue, scene, run, history and dedup tables at runtime. Same engine as the embedded
 * build (haus/automation.hpp). Tables are allocated once and never grow afterwards.
 */

#pragma once

#include "haus/automation.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace haus::automation {

/** Table sizes; rule slots and pool offsets are 16-bit in the shared types, so they cap there. */
struct Capacity {
    std::size_t rules = HAUS_MAX_RULES;
    std::size_t triggers = HAUS_POOL_TRIGGERS;
    std::size_t conditions = HAUS_POOL_CONDS;
    std::size_t steps = HAUS_POOL_STEPS;
    std::size_t queue = HAUS_GLOBAL_QUEUE_CAP;
    std::size_t scenes = HAUS_MAX_SCENES;
    std::size_t runs = HAUS_MAX_ACTIVE_RUNS;
    std::size_t history = HAUS_MAX_HISTORY;
    std::size_t dedup = HAUS_MAX_DEDUP_ENTRIES;
};

inline constexpr std::size_t kMaxIndexed = UINT16_MAX;

/** Field names follow haus_auto_engine_t so both satisfy haus::automation::Engine. */
struct Host {
    haus_clock_t *clock = nullptr;
    haus_diag_ring_t *diag = nullptr;
    haus_auto_ports_t ports{};
    std::uint64_t dedup_window_ms = 0U;
    std::uint32_t next_run_id = 0U;
    std::uint8_t current_cascade_depth = 0U;
    std::uint8_t has_last_tick_time = 0U;
    std::uint16_t last_tick_min = 0U;
    std::uint32_t last_tick_date = 0U;
    std::vector<haus_rule_slot_t> rules;
    std::vector<haus_trigger_t> trig_pool;
    std::vector<std::uint32_t> trig_fire_date;
    std::vector<haus_condition_t> cond_pool;
    std::vector<haus_step_t> step_pool;
    std::uint16_t trig_used = 0U;
    std::uint16_t cond_used = 0U;
    std::uint16_t step_used = 0U;
    std::vector<haus_queued_trigger_t> queue;
    std::vector<haus_scene_t> scenes;
    std::vector<std::uint8_t> scene_used;
    std::vector<haus_active_run_t> runs;
    std::vector<haus_history_record_t> history;
    std::uint32_t history_head = 0U;
    std::uint32_t history_count = 0U;
    std::vector<haus_dedup_entry_t> dedup;
    std::uint32_t dedup_head = 0U;
    std::uint64_t queue_drops = 0U;

    /** Every table holds at least one entry; indexed tables at most kMaxIndexed. */
    explicit Host(const Capacity &c = {})
        : rules(indexed(c.rules)), trig_pool(indexed(c.triggers)), trig_fire_date(indexed(c.triggers)),
          cond_pool(indexed(c.conditions)), step_pool(indexed(c.steps)), queue(some(c.queue)),
          scenes(some(c.scenes)), scene_used(some(c.scenes)), runs(some(c.runs)), history(some(c.history)),
          dedup(some(c.dedup)) {}

    /** Clears every table and counter without reallocating (called by haus::automation::init). */
    void reset() {
        const auto clear = [](auto &table) { std::fill(table.begin(), table.end(), typename std::decay_t<decltype(table)>::value_type{}); };
        clock = nullptr;
        diag = nullptr;
        ports = {};
        dedup_window_ms = 0U;
        next_run_id = 0U;
        current_cascade_depth = 0U;
        has_last_tick_time = 0U;
        last_tick_min = 0U;
        last_tick_date = 0U;
        clear(rules);
        clear(trig_pool);
        clear(trig_fire_date);
        clear(cond_pool);
        clear(step_pool);
        trig_used = cond_used = step_used = 0U;
        clear(queue);
        clear(scenes);
        clear(scene_used);
        clear(runs);
        clear(history);
        history_head = history_count = 0U;
        clear(dedup);
        dedup_head = 0U;
        queue_drops = 0U;
    }

  private:
    static std::size_t some(std::size_t n) { return std::max<std::size_t>(n, 1U); }
    static std::size_t indexed(std::size_t n) { return std::clamp<std::size_t>(n, 1U, kMaxIndexed); }
};

static_assert(Engine<Host>);
static_assert(Engine<haus_auto_engine_t>);

} // namespace haus::automation
