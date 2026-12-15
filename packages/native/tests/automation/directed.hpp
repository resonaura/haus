/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Directed rule-engine scenarios for edges a random stream seldom reaches: the exact dedup
 * window, cascade depth, parallel mode at the run-table size and replacement in a full pool.
 * Each runs on all three engines, which must agree; each also asserts the required outcome.
 */

#pragma once

#include "trio.hpp"

namespace autotest {

struct Engines {
    haus_auto_engine_t &abi;
    haus_auto_engine_t &ref;
    autom::Host &host;
};

inline constexpr int64_t kNoon = HAUS_MIN_TRUSTED_UTC_S + 86400 * 100 + 11 * 3600;

inline haus_rule_t eventRule(uint32_t id, uint32_t type, uint8_t steps) {
    haus_rule_t r{};
    r.rule_id = id;
    r.enabled = 1U;
    r.trigger_count = 1U;
    r.triggers[0].kind = HAUS_TRIG_EVENT;
    r.triggers[0].u.event = {type, 0U};
    r.step_count = steps;
    for (uint8_t i = 0; i < steps; ++i) {
        r.steps[i].kind = HAUS_STEP_DEVICE_CMD;
        r.steps[i].u.cmd = {kEndpoints + 1U, static_cast<uint16_t>(1U + i), 0U, static_cast<int32_t>(id)};
    }
    return r;
}

/** A trigger replayed exactly at the window end is still a duplicate; one ms later it is not. */
inline void dedupWindow(const Engines &e) {
    gStep = -10;
    Trio t(e.abi, e.ref, e.host, 1000U, kNoon);
    for (World *w : t.worlds()) w->accept = true;
    t.each("dedup rule", [](World &w) { return onRule(w, eventRule(1U, 1U, 1U)); });
    for (const uint64_t at : {uint64_t{0}, uint64_t{HAUS_DEFAULT_DEDUP_WINDOW_MS}, uint64_t{1}}) {
        t.advance(at);
        t.each("dedup replay", [](World &w) { return onEvent(w, 1U, 0U, 77U); });
        t.compare();
    }
    check(t.abi.ordinal == 2U, "dedup window: sent, held at the edge, sent again after it");
}

/** A rule that re-triggers itself stops at HAUS_MAX_CASCADE_DEPTH with a loop-limit record. */
inline void cascadeDepth(const Engines &e) {
    gStep = -11;
    Trio t(e.abi, e.ref, e.host, 1000U, kNoon);
    haus_rule_t r{};
    r.rule_id = 9U;
    r.enabled = 1U;
    r.mode = HAUS_MODE_PARALLEL;
    r.max_parallel = HAUS_MAX_ACTIVE_RUNS;
    r.trigger_count = 4U;
    for (uint8_t i = 0; i < 4U; ++i) {
        r.triggers[i].kind = HAUS_TRIG_STATE;
        r.triggers[i].u.state = {1U, static_cast<uint16_t>(1U + i), 0U, 0, 0};
    }
    r.step_count = 1U;
    r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    r.steps[0].u.cmd = {1U, 1U, 0U, 1};
    for (World *w : t.worlds()) {
        w->accept = true;
        w->cascadeEvery = 1U;
        w->cascadeDepth = 32U;
    }
    t.each("cascade rule", [&](World &w) { return onRule(w, r); });
    t.each("cascade start", [](World &w) { return onState(w, 1U, 1U, 0, 2, 5U); });
    t.compare();
    bool limited = false;
    for (uint32_t i = 0; i < t.abi.c->history_count; ++i) {
        haus_history_record_t rec{};
        haus_auto_history_latest(t.abi.c, i, &rec);
        limited = limited || rec.status == HAUS_RUN_LOOP_LIMIT;
    }
    check(limited && t.abi.ordinal == HAUS_MAX_CASCADE_DEPTH, "cascade stops at the depth limit");
}

/** Parallel mode may use every run slot: max_parallel equal to the table size is valid. */
inline void parallelEdge(const Engines &e) {
    gStep = -12;
    Trio t(e.abi, e.ref, e.host, 1000U, kNoon);
    haus_rule_t r = eventRule(3U, 2U, 2U);
    r.mode = HAUS_MODE_PARALLEL;
    r.max_parallel = HAUS_MAX_ACTIVE_RUNS;
    r.steps[1].kind = HAUS_STEP_DELAY;
    r.steps[1].u.delay_ms = 500U;
    check(t.each("parallel edge", [&](World &w) { return onRule(w, r); }), "max_parallel = run slots");
    for (uint64_t seq = 1; seq <= HAUS_MAX_ACTIVE_RUNS + 1U; ++seq)
        t.each("parallel launch", [&](World &w) { return onEvent(w, 2U, 0U, seq); });
    t.compare();
    r.max_parallel = HAUS_MAX_ACTIVE_RUNS + 1U;
    check(!t.each("parallel over", [&](World &w) { return onRule(w, r); }), "max_parallel above run slots");
}

/** Fills one pool exactly, then a new rule must fail and an equal replacement must fit. */
inline void fullPool(const Engines &e, uint8_t triggers, uint8_t conditions, uint8_t steps, uint32_t fit) {
    gStep = -13;
    Trio t(e.abi, e.ref, e.host, 1000U, kNoon);
    const auto make = [&](uint32_t id, uint8_t extraSteps) {
        haus_rule_t r = eventRule(id, 1U, static_cast<uint8_t>(steps + extraSteps));
        r.trigger_count = triggers;
        for (uint8_t i = 1; i < triggers; ++i) r.triggers[i] = r.triggers[0];
        r.cond_count = conditions;
        for (uint8_t i = 0; i < conditions; ++i) {
            r.conditions[i].kind = HAUS_COND_STATE;
            r.conditions[i].u.state = {1U, HAUS_OP_GTE, 1U, 0};
        }
        return r;
    };
    for (uint32_t id = 1; id <= fit; ++id)
        check(t.each("fill", [&](World &w) { return onRule(w, make(id, 0U)); }), "pool fills");
    check(!t.each("overflow", [&](World &w) { return onRule(w, make(fit + 1U, 0U)); }), "full pool rejects");
    check(t.each("replace", [&](World &w) { return onRule(w, make(1U, 0U)); }), "equal replacement fits");
    if (steps < HAUS_MAX_STEPS_PER_RULE)
        t.each("grow", [&](World &w) { return onRule(w, make(2U, 1U)); });
    t.compare();
}

inline void directed(const Engines &e) {
    dedupWindow(e);
    cascadeDepth(e);
    parallelEdge(e);
    fullPool(e, HAUS_MAX_TRIGGERS_PER_RULE, 0U, 1U, HAUS_POOL_TRIGGERS / HAUS_MAX_TRIGGERS_PER_RULE);
    fullPool(e, 1U, HAUS_MAX_CONDS_PER_RULE, 1U, HAUS_POOL_CONDS / HAUS_MAX_CONDS_PER_RULE);
    fullPool(e, 1U, 0U, HAUS_MAX_STEPS_PER_RULE, HAUS_POOL_STEPS / HAUS_MAX_STEPS_PER_RULE);
}

} // namespace autotest
