/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Random rules and scenes for the rule-engine differential test. Mostly valid, covering every
 * trigger, condition, step and mode; about one in twelve breaks one validation rule so the
 * engines must also agree on rejection. Values stay in small ranges so triggers fire, states
 * match and commands repeat (de-duplication).
 */

#pragma once

#include "world.hpp"

namespace autotest {

inline uint32_t endpoint(Random &rng) { return 1U + rng.below(kEndpoints); }
inline uint16_t property(Random &rng) { return static_cast<uint16_t>(1U + rng.below(4)); }
inline uint8_t weekdays(Random &rng) { return rng.chance(3) ? 0x7fU : static_cast<uint8_t>(1U + rng.below(0x7f)); }

inline haus_device_cmd_t command(Random &rng) {
    haus_device_cmd_t c{};
    c.endpoint_id = rng.chance(10) ? kEndpoints + 1U : endpoint(rng); // 9: a device with no state
    c.command_id = static_cast<uint16_t>(1U + rng.below(5));
    c.idempotent = static_cast<uint8_t>(rng.below(2));
    c.arg_i32 = static_cast<int32_t>(rng.below(4));
    return c;
}

inline haus_condition_t condition(Random &rng) {
    haus_condition_t c{};
    c.negate = static_cast<uint8_t>(rng.chance(4));
    if (rng.chance(3)) {
        c.kind = HAUS_COND_TIME;
        c.u.time = {static_cast<uint16_t>(rng.below(1440)), static_cast<uint16_t>(rng.below(1440)), weekdays(rng)};
        if (rng.chance(5)) c.u.time.weekdays_mask = 0U; // every day
    } else {
        c.kind = HAUS_COND_STATE;
        c.u.state = {property(rng), static_cast<uint8_t>(rng.below(6)), endpoint(rng), static_cast<int32_t>(rng.below(4))};
    }
    return c;
}

/** Time triggers cluster around the hours the simulated clock visits (DST changes at 02:00). */
inline haus_trigger_t trigger(Random &rng) {
    haus_trigger_t t{};
    switch (rng.below(4)) {
    case 0:
        t.kind = HAUS_TRIG_STATE;
        t.u.state = {endpoint(rng), property(rng), static_cast<uint8_t>(rng.below(4)),
                     static_cast<int32_t>(rng.below(4)), static_cast<int32_t>(rng.below(4))};
        break;
    case 1: {
        t.kind = HAUS_TRIG_NUMERIC;
        const auto flags = static_cast<uint8_t>((1U + rng.below(3)) << 2U); // above, below or both
        const auto above = static_cast<int32_t>(rng.below(4)) - 1;
        t.u.numeric = {endpoint(rng), property(rng), flags, above, above + 1 + static_cast<int32_t>(rng.below(3))};
        break;
    }
    case 2:
        t.kind = HAUS_TRIG_EVENT;
        t.u.event = {1U + rng.below(6), rng.chance(2) ? 0U : endpoint(rng)};
        break;
    default: {
        static constexpr uint8_t kHours[] = {0, 1, 2, 3, 4, 12, 23};
        t.kind = HAUS_TRIG_TIME;
        t.u.time = {kHours[rng.below(7)], static_cast<uint8_t>(rng.below(60)), weekdays(rng),
                    static_cast<uint8_t>(rng.below(2))};
    }
    }
    return t;
}

inline haus_step_t step(Random &rng, bool &open, bool last) {
    haus_step_t s{};
    if (open && (last || rng.chance(3))) {
        s.kind = HAUS_STEP_REPEAT_END;
        open = false;
        return s;
    }
    switch (rng.below(open || last ? 5 : 6)) {
    case 0:
    case 1:
        s.kind = HAUS_STEP_DEVICE_CMD;
        s.u.cmd = command(rng);
        break;
    case 2:
        s.kind = HAUS_STEP_SCENE;
        s.u.scene_id = 1U + rng.below(6);
        break;
    case 3:
        s.kind = HAUS_STEP_DELAY;
        s.u.delay_ms = rng.chance(8) ? 90000U : 1U + rng.below(4000);
        break;
    case 4:
        s.kind = HAUS_STEP_CONDITION;
        s.u.condition = condition(rng);
        break;
    default:
        s.kind = HAUS_STEP_REPEAT_BEGIN;
        s.u.repeat_count = static_cast<uint16_t>(rng.chance(10) ? 40U : 1U + rng.below(3));
        open = true;
    }
    return s;
}

/** One validation rule broken on purpose. */
inline void breakRule(Random &rng, haus_rule_t &r) {
    switch (rng.below(9)) {
    case 0: r.rule_id = 0U; break;
    case 1: r.trigger_count = rng.chance(2) ? 0U : HAUS_MAX_TRIGGERS_PER_RULE + 1U; break;
    case 2: r.step_count = 0U; break;
    case 3: r.mode = 4U; break;
    case 4: r.mode = HAUS_MODE_PARALLEL; r.max_parallel = rng.chance(2) ? 0U : HAUS_MAX_ACTIVE_RUNS + 1U; break;
    case 5: r.triggers[0].kind = 9U; break;
    case 6: r.steps[0].kind = HAUS_STEP_REPEAT_END; break;
    case 7: r.cond_count = 1U; r.conditions[0].kind = HAUS_COND_STATE; r.conditions[0].u.state.op = 6U; break;
    default: r.steps[0].kind = HAUS_STEP_DEVICE_CMD; r.steps[0].u.cmd.endpoint_id = 0U; break;
    }
}

/** `queued` false keeps queued mode out (its order and refusal handling changed on purpose). */
inline haus_rule_t rule(Random &rng, uint32_t ids, bool queued) {
    haus_rule_t r{};
    r.rule_id = 1U + rng.below(ids);
    r.enabled = static_cast<uint8_t>(!rng.chance(10));
    r.mode = static_cast<uint8_t>(rng.below(4));
    if (!queued && r.mode == HAUS_MODE_QUEUED) r.mode = HAUS_MODE_PARALLEL;
    r.max_parallel = static_cast<uint8_t>(rng.chance(16) ? HAUS_MAX_ACTIVE_RUNS : 1U + rng.below(4));
    r.cond_combine = static_cast<uint8_t>(rng.below(2));
    r.trigger_count = static_cast<uint8_t>(1U + rng.below(HAUS_MAX_TRIGGERS_PER_RULE));
    for (uint8_t i = 0; i < r.trigger_count; ++i) r.triggers[i] = trigger(rng);
    r.cond_count = static_cast<uint8_t>(rng.chance(2) ? 0U : 1U + rng.below(HAUS_MAX_CONDS_PER_RULE));
    for (uint8_t i = 0; i < r.cond_count; ++i) r.conditions[i] = condition(rng);
    r.step_count = static_cast<uint8_t>(1U + rng.below(rng.chance(4) ? HAUS_MAX_STEPS_PER_RULE : 6U));
    bool open = false;
    for (uint8_t i = 0; i < r.step_count; ++i) r.steps[i] = step(rng, open, i + 1U == r.step_count);
    if (rng.chance(12)) breakRule(rng, r);
    return r;
}

inline haus_scene_t scene(Random &rng) {
    haus_scene_t s{};
    s.scene_id = rng.chance(20) ? 0U : 1U + rng.below(6);
    s.action_count = static_cast<uint8_t>(rng.chance(20) ? HAUS_MAX_SCENE_ACTIONS + 1U : 1U + rng.below(HAUS_MAX_SCENE_ACTIONS));
    for (uint8_t i = 0; i < HAUS_MAX_SCENE_ACTIONS; ++i) s.actions[i] = command(rng);
    if (rng.chance(20)) s.actions[0].command_id = 0U;
    return s;
}

} // namespace autotest
