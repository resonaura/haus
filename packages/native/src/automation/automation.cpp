/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the rule engine (haus/automation.h) over the C++23 engine in haus/automation.hpp. */

#include "haus/automation.hpp"

namespace autom = haus::automation;

namespace {

constexpr haus_device_cmd_t command(std::uint32_t endpoint, std::uint16_t id, std::int32_t arg) {
    haus_device_cmd_t c{};
    c.endpoint_id = endpoint;
    c.command_id = id;
    c.arg_i32 = arg;
    return c;
}

static_assert(autom::detail::dedupKey(1U, 2U, 3U, 4U, 5U, command(6U, 7U, -1)) ==
                  autom::detail::dedupKey(1U, 2U, 3U, 4U, 5U, command(6U, 7U, -1)) &&
              autom::detail::dedupKey(1U, 2U, 3U, 4U, 5U, command(6U, 7U, -1)) !=
                  autom::detail::dedupKey(1U, 3U, 3U, 4U, 5U, command(6U, 7U, -1)) &&
              autom::detail::dedupKey(1U, 2U, 3U, 4U, 5U, command(6U, 7U, -1)) != 0U,
              "dedup keys are stable, depend on the trigger and are never 0");

constexpr haus_rule_t repeating(std::uint8_t first, std::uint8_t second) {
    haus_rule_t r{};
    r.rule_id = 1U;
    r.trigger_count = 1U;
    r.triggers[0].kind = HAUS_TRIG_EVENT;
    r.triggers[0].u.event = {1U, 0U}; // event type 1, any endpoint
    r.step_count = 3U;
    r.steps[0].kind = first;
    r.steps[0].u.repeat_count = 2U;
    r.steps[1].kind = HAUS_STEP_DELAY;
    r.steps[1].u.delay_ms = 1U;
    r.steps[2].kind = second;
    r.steps[2].u.delay_ms = 1U; // read only when `second` is a delay
    return r;
}

static_assert(autom::detail::validRule(repeating(HAUS_STEP_REPEAT_BEGIN, HAUS_STEP_REPEAT_END), 1U));
static_assert(!autom::detail::validRule(repeating(HAUS_STEP_REPEAT_END, HAUS_STEP_REPEAT_BEGIN), 1U),
              "a repeat closes before it opens");
static_assert(!autom::detail::validRule(repeating(HAUS_STEP_REPEAT_BEGIN, HAUS_STEP_DELAY), 1U),
              "an open repeat is rejected");
static_assert(autom::detail::inWindow(30U, 1380U, 60U) && !autom::detail::inWindow(600U, 1380U, 60U),
              "time windows wrap midnight");

} // namespace

extern "C" bool haus_auto_init(haus_auto_engine_t *eng, haus_clock_t *clock, haus_diag_ring_t *diag,
                               haus_auto_ports_t ports) {
    return eng != nullptr && autom::init(*eng, clock, diag, ports);
}

extern "C" bool haus_auto_register_scene(haus_auto_engine_t *eng, const haus_scene_t *scene) {
    return eng != nullptr && scene != nullptr && autom::registerScene(*eng, *scene);
}

extern "C" bool haus_auto_register_rule(haus_auto_engine_t *eng, const haus_rule_t *rule) {
    return eng != nullptr && rule != nullptr && autom::registerRule(*eng, *rule);
}

extern "C" bool haus_auto_unregister_rule(haus_auto_engine_t *eng, uint32_t rule_id) {
    return eng != nullptr && autom::unregisterRule(*eng, rule_id);
}

extern "C" uint32_t haus_auto_cancel_rule(haus_auto_engine_t *eng, uint32_t rule_id) {
    return eng != nullptr ? autom::cancelRule(*eng, rule_id) : 0U;
}

extern "C" uint32_t haus_auto_dispatch_state(haus_auto_engine_t *eng, uint32_t endpoint_id,
                                             uint16_t property_id, int32_t prev_value,
                                             int32_t next_value, uint64_t trigger_seq) {
    return eng != nullptr
               ? autom::dispatchState(*eng, endpoint_id, property_id, prev_value, next_value, trigger_seq)
               : 0U;
}

extern "C" uint32_t haus_auto_dispatch_event(haus_auto_engine_t *eng, uint32_t event_type_id,
                                             uint32_t endpoint_id, uint64_t trigger_seq) {
    return eng != nullptr ? autom::dispatchEvent(*eng, event_type_id, endpoint_id, trigger_seq) : 0U;
}

extern "C" uint32_t haus_auto_tick(haus_auto_engine_t *eng) {
    return eng != nullptr ? autom::tick(*eng) : 0U;
}

extern "C" uint32_t haus_auto_active_rule_count(const haus_auto_engine_t *eng) {
    return eng != nullptr ? autom::activeRules(*eng) : 0U;
}

extern "C" haus_arena_usage_t haus_auto_arena_usage(const haus_auto_engine_t *eng) {
    return eng != nullptr ? autom::usage(*eng) : haus_arena_usage_t{};
}

extern "C" bool haus_auto_history_latest(const haus_auto_engine_t *eng, uint32_t offset_from_newest,
                                         haus_history_record_t *out) {
    if (eng == nullptr || out == nullptr) return false;
    const haus_history_record_t *record = autom::history(*eng, offset_from_newest);
    if (record != nullptr) *out = *record;
    return record != nullptr;
}
