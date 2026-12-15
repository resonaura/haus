/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Directed rule-engine scenarios for edges a random stream seldom reaches: the exact dedup
 * window, cascade depth, parallel mode at the run-table size and replacement in a full pool.
 * Each runs on all three engines, which must agree; each also asserts the required outcome.
 */

#pragma once

#include "trio.hpp"

#include <utility>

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

/** Started trigger sequences of `rule`, oldest first, from a world's history. */
inline std::vector<uint64_t> started(World &w, uint32_t rule) {
    std::vector<uint64_t> seqs;
    const uint32_t count = w.c != nullptr ? w.c->history_count : w.host->history_count;
    for (uint32_t i = count; i-- > 0;) {
        const haus_history_record_t *rec =
            w.c != nullptr ? autom::history(*w.c, i) : autom::history(*w.host, i);
        if (rec->rule_id == rule) seqs.push_back(rec->trigger_seq);
    }
    return seqs;
}

inline haus_rule_t queuedRule(uint32_t id, uint32_t type) {
    haus_rule_t r = eventRule(id, type, 2U);
    r.mode = HAUS_MODE_QUEUED;
    r.steps[0].kind = HAUS_STEP_DELAY;
    r.steps[0].u.delay_ms = 1000U;
    return r;
}

/** Queued triggers start in arrival order even after other rules free earlier queue entries. */
inline void queueOrder(const Engines &e) {
    gStep = -14;
    Trio t(e.abi, e.ref, e.host, 1000U, kNoon);
    t.oracle = false;
    for (World *w : t.worlds()) {
        w->accept = true;
        onRule(*w, queuedRule(1U, 5U));
        onRule(*w, queuedRule(2U, 6U));
        for (const auto &[type, seq] : {std::pair{5U, 1U}, {6U, 2U}, {5U, 3U}, {6U, 4U}, {5U, 5U}})
            onEvent(*w, type, 0U, seq);
    }
    t.advance(1000U);
    t.each("queue tick", [](World &w) { return onTick(w); });
    t.each("late trigger", [](World &w) { return onEvent(w, 5U, 0U, 6U); });
    for (int i = 0; i < 4; ++i) {
        t.advance(1000U);
        t.each("queue drain", [](World &w) { return onTick(w); });
    }
    t.compare();
    const std::vector<uint64_t> fifo{1U, 3U, 5U, 6U};
    check(started(t.abi, 1U) == fifo && started(t.host, 1U) == fifo, "queued triggers run in arrival order");
    check(started(t.ref, 1U) == std::vector<uint64_t>{1U, 3U, 6U, 5U}, "the C11 engine reordered them");
}

/** A dequeued trigger refused by its conditions hands its turn on instead of stalling the queue. */
inline void queueRefusal(const Engines &e) {
    gStep = -15;
    Trio t(e.abi, e.ref, e.host, 1000U, kNoon);
    t.oracle = false;
    haus_rule_t r = queuedRule(7U, 8U);
    r.cond_count = 1U;
    r.conditions[0].kind = HAUS_COND_STATE;
    r.conditions[0].u.state = {1U, HAUS_OP_EQ, 1U, 1};
    for (World *w : t.worlds()) {
        w->accept = true;
        onRule(*w, r);
        cell(*w, 1U, 1U) = 1;
        for (const uint64_t seq : {11U, 12U, 13U}) onEvent(*w, 8U, 0U, seq);
        cell(*w, 1U, 1U) = 0; // conditions now fail for the queued triggers
    }
    t.advance(1000U);
    t.each("refusal tick", [](World &w) { return onTick(w); });
    t.compare();
    const std::vector<uint64_t> all{11U, 12U, 13U};
    check(started(t.abi, 7U) == all && started(t.host, 7U) == all && t.abi.c->queue[0].in_use == 0U,
          "both queued triggers had their turn");
    check(started(t.ref, 7U) == std::vector<uint64_t>{11U, 12U} && t.ref.c->queue[1].in_use != 0U &&
              autom::detail::activeFor(*t.ref.c, 7U) == 0U,
          "the C11 engine stranded the last trigger");
}

/** Cancelling one rule keeps the other rule's queued triggers in order; the per-rule limit holds. */
inline void queueCancel(const Engines &e) {
    gStep = -16;
    Trio t(e.abi, e.ref, e.host, 1000U, kNoon);
    t.oracle = false;
    std::vector<uint32_t> cancelled;
    for (World *w : t.worlds()) {
        w->accept = true;
        onRule(*w, queuedRule(1U, 5U));
        onRule(*w, queuedRule(2U, 6U));
        for (uint64_t seq = 1; seq <= 6U; ++seq) onEvent(*w, 5U + static_cast<uint32_t>(seq % 2U == 0U), 0U, seq);
        for (uint64_t seq = 7; seq <= 7U + HAUS_MAX_QUEUE_PER_RULE; ++seq) onEvent(*w, 6U, 0U, seq);
        cancelled.push_back(onCancel(*w, 1U));
    }
    check(cancelled == std::vector<uint32_t>(3U, 3U), "one run and two queued triggers cancelled");
    check(t.abi.c->queue_drops == 3U && t.ref.c->queue_drops == 3U && t.host.host->queue_drops == 3U,
          "the per-rule queue limit drops the same triggers");
    for (int i = 0; i < 6; ++i) {
        t.advance(1000U);
        t.each("cancel drain", [](World &w) { return onTick(w); });
    }
    t.compare();
    const std::vector<uint64_t> rest{2U, 4U, 6U, 7U, 8U};
    check(started(t.abi, 2U) == rest && started(t.host, 2U) == rest, "the other rule kept its order");
}

inline void directed(const Engines &e) {
    dedupWindow(e);
    cascadeDepth(e);
    parallelEdge(e);
    queueOrder(e);
    queueRefusal(e);
    queueCancel(e);
    fullPool(e, HAUS_MAX_TRIGGERS_PER_RULE, 0U, 1U, HAUS_POOL_TRIGGERS / HAUS_MAX_TRIGGERS_PER_RULE);
    fullPool(e, 1U, HAUS_MAX_CONDS_PER_RULE, 1U, HAUS_POOL_CONDS / HAUS_MAX_CONDS_PER_RULE);
    fullPool(e, 1U, 0U, HAUS_MAX_STEPS_PER_RULE, HAUS_POOL_STEPS / HAUS_MAX_STEPS_PER_RULE);
}

} // namespace autotest
