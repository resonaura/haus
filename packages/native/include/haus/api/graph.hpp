/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/api/router.hpp"
#include "haus/runtime/rules.hpp"

#include <algorithm>
#include <array>

namespace haus::api_detail {

// Same canonical v1 bytes as persistence. The wire ID is always 1. Only the
// resolved external address may select a slot, never bytes from the client.
inline constexpr std::size_t kGraphChunk = 47U;
static_assert(hub_codec::kMaxRuleEncoded <= 8U * kGraphChunk);
static_assert(2U * kGraphChunk < sizeof(FlatJson::Entry::val));

inline bool graphKey(std::string_view k) {
    return k.size() == 2U && k[0] == 'g' && k[1] >= '0' && k[1] <= '7';
}

inline bool supportedCondition(const haus_condition_t &c) {
    if (c.negate > 1U) return false;
    if (c.kind == HAUS_COND_STATE) {
        const auto &s = c.u.state;
        return s.endpoint_id != 0U && s.value >= 0 &&
               (s.property_id == HAUS_PROP_ON_OFF
                    ? (s.op <= HAUS_OP_NEQ && s.value <= 1)
                    : (s.property_id == HAUS_PROP_LEVEL && s.op <= HAUS_OP_LTE && s.value <= 255));
    }
    if (c.kind == HAUS_COND_TIME) {
        const auto &t = c.u.time;
        // Minute granularity. Midnight as exclusive upper bound is end-of-day.
        // Do not reinterpret crossing windows as NestJS AND.
        return t.after_min < 1440U && t.before_min < 1440U && t.weekdays_mask <= 127U &&
               (t.after_min || t.before_min || t.weekdays_mask) &&
               (!t.before_min || t.before_min > t.after_min);
    }
    return false;
}

inline bool supportedActionStep(const haus_step_t &s) {
    if (s.kind == HAUS_STEP_SCENE) return s.u.scene_id != 0U;
    if (s.kind != HAUS_STEP_DEVICE_CMD || !s.u.cmd.endpoint_id) return false;
    if (s.u.cmd.command_id == HAUS_CMD_SET_ON_OFF)
        return s.u.cmd.idempotent == 1U && s.u.cmd.arg_i32 >= 0 && s.u.cmd.arg_i32 <= 1;
    if (s.u.cmd.command_id == HAUS_CMD_SET_LEVEL)
        return s.u.cmd.idempotent == 1U && s.u.cmd.arg_i32 >= 0 && s.u.cmd.arg_i32 <= 255;
    if (s.u.cmd.command_id == HAUS_CMD_TOGGLE)
        return s.u.cmd.idempotent == 0U && s.u.cmd.arg_i32 == 0;
    return false;
}

// No parallel engine or implicit approximation. In particular an asynchronous
// admission is not completion, so no additional steps may follow an action.
inline bool supportedGraph(std::uint8_t mode, std::uint8_t maxParallel, std::uint8_t condCombine,
                           std::span<const haus_trigger_t> triggers, std::span<const haus_condition_t> conditions,
                           std::span<const haus_step_t> steps) {
    if (mode > HAUS_MODE_QUEUED || maxParallel || condCombine > HAUS_COND_COMBINE_OR ||
        (conditions.empty() && condCombine != HAUS_COND_COMBINE_AND) ||
        triggers.empty() || steps.empty()) return false;
    for (const auto &t : triggers) {
        if (t.kind == HAUS_TRIG_STATE) {
            const auto &s = t.u.state;
            if (!s.endpoint_id || s.property_id != HAUS_PROP_ON_OFF || s.flags > 3U ||
                s.from_value < 0 || s.from_value > ((s.flags & HAUS_TRIG_FLAG_MATCH_FROM) ? 1 : 0) ||
                s.to_value < 0 || s.to_value > ((s.flags & HAUS_TRIG_FLAG_MATCH_TO) ? 1 : 0)) return false;
        } else if (t.kind == HAUS_TRIG_TIME) {
            const auto &time = t.u.time;
            if (time.hour >= 24U || time.minute >= 60U || time.weekdays_mask != 127U || time.dst_gap_policy)
                return false;
        } else if (t.kind != HAUS_TRIG_EVENT || !t.u.event.event_type_id) return false;
    }
    for (const auto &c : conditions)
        if (!supportedCondition(c)) return false;
    for (const auto &s : steps.first(steps.size() - 1U)) {
        if (s.kind == HAUS_STEP_DELAY) {
            if (!s.u.delay_ms || s.u.delay_ms > INT32_MAX) return false;
        } else if (s.kind == HAUS_STEP_CONDITION) {
            if (!supportedCondition(s.u.condition)) return false;
        } else return false;
    }
    return supportedActionStep(steps.back());
}

inline bool editableGraph(const haus_auto_engine_t &e, const haus_rule_slot_t &r) {
    return supportedGraph(r.mode, r.max_parallel, r.cond_combine,
                          {e.trig_pool + r.trig_off, r.trigger_count},
                          {e.cond_pool + r.cond_off, r.cond_count},
                          {e.step_pool + r.step_off, r.step_count});
}

HAUS_API_NOINLINE inline std::size_t encodeSlotGraph(const haus_auto_engine_t &e, const haus_rule_slot_t &r,
                                                     std::span<std::uint8_t> out) {
    haus_rule_t rule{};
    rule.rule_id = 1U;
    rule.enabled = r.enabled ? 1U : 0U;
    rule.mode = r.mode;
    rule.max_parallel = r.max_parallel;
    rule.cond_combine = r.cond_combine;
    rule.trigger_count = r.trigger_count;
    rule.cond_count = r.cond_count;
    rule.step_count = r.step_count;
    std::copy_n(e.trig_pool + r.trig_off, r.trigger_count, rule.triggers);
    std::copy_n(e.cond_pool + r.cond_off, r.cond_count, rule.conditions);
    std::copy_n(e.step_pool + r.step_off, r.step_count, rule.steps);
    return hub_codec::encodeRule(rule, out);
}

inline constexpr char kGraphHex[] = "0123456789abcdef";
inline void emitGraph(wire::Text &w, std::span<const std::uint8_t> bytes) {
    for (std::size_t i = 0; i < bytes.size(); ++i) {
        if (i % kGraphChunk == 0U) {
            if (i) w.put('"');
            w.text(",\"g");
            w.decimal(i / kGraphChunk);
            w.text("\":\"");
        }
        const auto b = i < 4 || i >= 8 ? bytes[i] : (i == 4 ? 1U : 0U);
        w.put(kGraphHex[b >> 4]);
        w.put(kGraphHex[b & 15U]);
    }
    if (!bytes.empty()) w.put('"');
}

HAUS_API_NOINLINE inline bool decodeGraph(const FlatJson &body, haus_rule_t &rule) {
    std::array<std::uint8_t, hub_codec::kMaxRuleEncoded> bytes{};
    std::size_t n = 0U;
    char key[] = "g0";
    for (; key[1] <= '7'; ++key[1]) {
        if (!body.find(key)) continue;
        const auto *v = body.str(key);
        std::size_t count{};
        if (!v || n != static_cast<std::size_t>(key[1] - '0') * kGraphChunk ||
            !parseHexBytes(v, bytes.data() + n, bytes.size() - n, count) || !count || count > kGraphChunk)
            return false;
        n += count;
    }
    if (!hub_codec::decodeRule(std::span(bytes).first(n), rule) || rule.rule_id != 1U ||
        (body.find("enabled") && body.flag("enabled") != (rule.enabled != 0U)) ||
        !supportedGraph(rule.mode, rule.max_parallel, rule.cond_combine,
                        {rule.triggers, rule.trigger_count},
                        {rule.conditions, rule.cond_count},
                        {rule.steps, rule.step_count}) ||
        hub_codec::encodeRule(rule, bytes) != n) return false;
    // Reject noncanonical padding, reserved bits and ignored union fields,
    // reusing the scratch buffer and comparing against the original request.
    const char *v = nullptr;
    key[1] = '0';
    for (std::size_t i = 0; i < n; ++i) {
        if (i % kGraphChunk == 0U) {
            v = body.str(key);
            ++key[1];
        }
        if (!v || *v++ != kGraphHex[bytes[i] >> 4] || *v++ != kGraphHex[bytes[i] & 15U]) return false;
    }
    return true;
}

inline const char *runStatusName(std::uint8_t status) {
    switch (status) {
    case HAUS_RUN_COMPLETED: return "completed";
    case HAUS_RUN_CANCELLED: return "cancelled";
    case HAUS_RUN_SKIPPED_CONDITION: return "skipped_condition";
    case HAUS_RUN_LOOP_LIMIT: return "loop_limit";
    case HAUS_RUN_FAILED: return "failed";
    case HAUS_RUN_UNCERTAIN_ACK: return "uncertain_ack";
    case HAUS_RUN_DEDUPED: return "deduped";
    default: return "unknown";
    }
}

inline const char *triggerKindName(std::uint8_t kind) {
    switch (kind) {
    case HAUS_TRIG_STATE: return "state";
    case HAUS_TRIG_NUMERIC: return "numeric_state";
    case HAUS_TRIG_EVENT: return "event";
    case HAUS_TRIG_TIME: return "time";
    default: return "unknown";
    }
}

} // namespace haus::api_detail
