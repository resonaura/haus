/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Canonical little-endian versioned binary codecs for persistent scenes and automation rules
 * (Wave 1 §5.4). Replaces raw C struct memcpy so records are alignment-independent,
 * architecture-independent (32-bit MCU <-> 64-bit host), upgrade-safe, and strictly validated.
 */

#pragma once

#include "haus/automation.h"
#include "haus/wire/le.hpp"

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>

namespace haus::hub_codec {

inline constexpr std::uint8_t kSceneMagic0 = 'H';
inline constexpr std::uint8_t kSceneMagic1 = 'S';
inline constexpr std::uint8_t kSceneVer = 1U;
inline constexpr std::uint8_t kRuleMagic0 = 'H';
inline constexpr std::uint8_t kRuleMagic1 = 'R';
inline constexpr std::uint8_t kRuleVer = 1U;
inline constexpr std::size_t kMaxSceneEncoded = 8U + HAUS_MAX_SCENE_ACTIONS * 11U;
inline constexpr std::size_t kMaxRuleEncoded =
    12U + HAUS_MAX_TRIGGERS_PER_RULE * 16U + HAUS_MAX_CONDS_PER_RULE * 14U + HAUS_MAX_STEPS_PER_RULE * 14U;

inline std::size_t encodeScene(const haus_scene_t &sc, std::span<std::uint8_t> out) {
    if (sc.scene_id == 0U || sc.action_count == 0U || sc.action_count > HAUS_MAX_SCENE_ACTIONS) return 0U;
    const std::size_t need = 8U + static_cast<std::size_t>(sc.action_count) * 11U;
    if (out.size() < need) return 0U;
    out[0] = kSceneMagic0;
    out[1] = kSceneMagic1;
    out[2] = kSceneVer;
    out[3] = sc.action_count;
    wire::put32(out, 4U, sc.scene_id);
    std::size_t pos = 8U;
    for (std::uint8_t i = 0U; i < sc.action_count; ++i) {
        const auto &a = sc.actions[i];
        wire::put32(out, pos, a.endpoint_id);
        wire::put16(out, pos + 4U, a.command_id);
        out[pos + 6U] = a.idempotent;
        wire::put32(out, pos + 7U, static_cast<std::uint32_t>(a.arg_i32));
        pos += 11U;
    }
    return pos;
}

inline bool decodeScene(std::span<const std::uint8_t> in, haus_scene_t &out) {
    if (in.size() < 8U || in[0] != kSceneMagic0 || in[1] != kSceneMagic1 || in[2] != kSceneVer) return false;
    const std::uint8_t count = in[3];
    if (count == 0U || count > HAUS_MAX_SCENE_ACTIONS) return false;
    if (in.size() != 8U + static_cast<std::size_t>(count) * 11U) return false;
    std::memset(&out, 0, sizeof out);
    out.scene_id = wire::get32(in, 4U);
    if (out.scene_id == 0U) return false;
    out.action_count = count;
    std::size_t pos = 8U;
    for (std::uint8_t i = 0U; i < count; ++i) {
        out.actions[i].endpoint_id = wire::get32(in, pos);
        out.actions[i].command_id = wire::get16(in, pos + 4U);
        out.actions[i].idempotent = in[pos + 6U] != 0U ? 1U : 0U;
        out.actions[i].arg_i32 = static_cast<std::int32_t>(wire::get32(in, pos + 7U));
        pos += 11U;
    }
    return true;
}

inline std::size_t encodeRule(const haus_rule_t &r, std::span<std::uint8_t> out) {
    if (r.rule_id == 0U || r.trigger_count == 0U || r.trigger_count > HAUS_MAX_TRIGGERS_PER_RULE ||
        r.cond_count > HAUS_MAX_CONDS_PER_RULE || r.step_count == 0U || r.step_count > HAUS_MAX_STEPS_PER_RULE)
        return 0U;
    const std::size_t need = 12U + static_cast<std::size_t>(r.trigger_count) * 16U +
                             static_cast<std::size_t>(r.cond_count) * 14U +
                             static_cast<std::size_t>(r.step_count) * 14U;
    if (out.size() < need) return 0U;
    out[0] = kRuleMagic0;
    out[1] = kRuleMagic1;
    out[2] = kRuleVer;
    out[3] = r.enabled ? 1U : 0U;
    wire::put32(out, 4U, r.rule_id);
    out[8] = static_cast<std::uint8_t>((r.mode & 0x0fU) | ((r.cond_combine & 0x01U) << 4));
    out[9] = r.max_parallel;
    out[10] = static_cast<std::uint8_t>((r.trigger_count & 0x0fU) | ((r.cond_count & 0x0fU) << 4));
    out[11] = r.step_count;
    std::size_t pos = 12U;
    for (std::uint8_t i = 0U; i < r.trigger_count; ++i) {
        const auto &t = r.triggers[i];
        std::memset(out.data() + pos, 0, 16U);
        out[pos] = t.kind;
        if (t.kind == HAUS_TRIG_STATE) {
            out[pos + 1U] = t.u.state.flags;
            wire::put16(out, pos + 2U, t.u.state.property_id);
            wire::put32(out, pos + 4U, t.u.state.endpoint_id);
            wire::put32(out, pos + 8U, static_cast<std::uint32_t>(t.u.state.from_value));
            wire::put32(out, pos + 12U, static_cast<std::uint32_t>(t.u.state.to_value));
        } else if (t.kind == HAUS_TRIG_NUMERIC) {
            out[pos + 1U] = t.u.numeric.flags;
            wire::put16(out, pos + 2U, t.u.numeric.property_id);
            wire::put32(out, pos + 4U, t.u.numeric.endpoint_id);
            wire::put32(out, pos + 8U, static_cast<std::uint32_t>(t.u.numeric.above));
            wire::put32(out, pos + 12U, static_cast<std::uint32_t>(t.u.numeric.below));
        } else if (t.kind == HAUS_TRIG_EVENT) {
            wire::put32(out, pos + 4U, t.u.event.event_type_id);
            wire::put32(out, pos + 8U, t.u.event.endpoint_id);
        } else if (t.kind == HAUS_TRIG_TIME) {
            out[pos + 1U] = t.u.time.hour;
            out[pos + 2U] = t.u.time.minute;
            out[pos + 3U] = t.u.time.weekdays_mask;
            out[pos + 4U] = t.u.time.dst_gap_policy;
        } else {
            return 0U;
        }
        pos += 16U;
    }
    for (std::uint8_t i = 0U; i < r.cond_count; ++i) {
        const auto &c = r.conditions[i];
        std::memset(out.data() + pos, 0, 14U);
        out[pos] = c.kind;
        out[pos + 1U] = c.negate ? 1U : 0U;
        if (c.kind == HAUS_COND_STATE) {
            out[pos + 2U] = c.u.state.op;
            wire::put16(out, pos + 4U, c.u.state.property_id);
            wire::put32(out, pos + 6U, c.u.state.endpoint_id);
            wire::put32(out, pos + 10U, static_cast<std::uint32_t>(c.u.state.value));
        } else if (c.kind == HAUS_COND_TIME) {
            out[pos + 2U] = c.u.time.weekdays_mask;
            wire::put16(out, pos + 4U, c.u.time.after_min);
            wire::put16(out, pos + 6U, c.u.time.before_min);
        } else {
            return 0U;
        }
        pos += 14U;
    }
    for (std::uint8_t i = 0U; i < r.step_count; ++i) {
        const auto &s = r.steps[i];
        std::memset(out.data() + pos, 0, 14U);
        out[pos] = s.kind;
        if (s.kind == HAUS_STEP_DEVICE_CMD) {
            out[pos + 1U] = s.u.cmd.idempotent ? 1U : 0U;
            wire::put16(out, pos + 2U, s.u.cmd.command_id);
            wire::put32(out, pos + 4U, s.u.cmd.endpoint_id);
            wire::put32(out, pos + 8U, static_cast<std::uint32_t>(s.u.cmd.arg_i32));
        } else if (s.kind == HAUS_STEP_SCENE) {
            wire::put32(out, pos + 4U, s.u.scene_id);
        } else if (s.kind == HAUS_STEP_DELAY) {
            wire::put32(out, pos + 4U, s.u.delay_ms);
        } else if (s.kind == HAUS_STEP_CONDITION) {
            out[pos + 1U] = s.u.condition.kind;
            out[pos + 2U] = s.u.condition.negate ? 1U : 0U;
            out[pos + 3U] = s.u.condition.kind == HAUS_COND_STATE ? s.u.condition.u.state.op
                                                                  : s.u.condition.u.time.weekdays_mask;
            if (s.u.condition.kind == HAUS_COND_STATE) {
                wire::put16(out, pos + 4U, s.u.condition.u.state.property_id);
                wire::put32(out, pos + 6U, s.u.condition.u.state.endpoint_id);
                wire::put32(out, pos + 10U, static_cast<std::uint32_t>(s.u.condition.u.state.value));
            } else if (s.u.condition.kind == HAUS_COND_TIME) {
                wire::put16(out, pos + 4U, s.u.condition.u.time.after_min);
                wire::put16(out, pos + 6U, s.u.condition.u.time.before_min);
            } else {
                return 0U;
            }
        } else if (s.kind == HAUS_STEP_REPEAT_BEGIN) {
            wire::put16(out, pos + 2U, s.u.repeat_count);
        } else if (s.kind != HAUS_STEP_REPEAT_END) {
            return 0U;
        }
        pos += 14U;
    }
    return pos;
}

inline bool decodeRule(std::span<const std::uint8_t> in, haus_rule_t &out) {
    if (in.size() < 12U || in[0] != kRuleMagic0 || in[1] != kRuleMagic1 || in[2] != kRuleVer) return false;
    const std::uint8_t trigCount = in[10] & 0x0fU;
    const std::uint8_t condCount = static_cast<std::uint8_t>(in[10] >> 4);
    const std::uint8_t stepCount = in[11];
    if (trigCount == 0U || trigCount > HAUS_MAX_TRIGGERS_PER_RULE || condCount > HAUS_MAX_CONDS_PER_RULE ||
        stepCount == 0U || stepCount > HAUS_MAX_STEPS_PER_RULE)
        return false;
    const std::size_t expect = 12U + static_cast<std::size_t>(trigCount) * 16U +
                               static_cast<std::size_t>(condCount) * 14U + static_cast<std::size_t>(stepCount) * 14U;
    if (in.size() != expect) return false;
    std::memset(&out, 0, sizeof out);
    out.rule_id = wire::get32(in, 4U);
    if (out.rule_id == 0U) return false;
    out.enabled = in[3] != 0U ? 1U : 0U;
    out.mode = in[8] & 0x0fU;
    if (out.mode > HAUS_MODE_PARALLEL) return false;
    out.cond_combine = static_cast<std::uint8_t>((in[8] >> 4) & 0x01U);
    out.max_parallel = in[9];
    out.trigger_count = trigCount;
    out.cond_count = condCount;
    out.step_count = stepCount;
    std::size_t pos = 12U;
    for (std::uint8_t i = 0U; i < trigCount; ++i) {
        auto &t = out.triggers[i];
        t.kind = in[pos];
        if (t.kind == HAUS_TRIG_STATE) {
            t.u.state.flags = in[pos + 1U];
            t.u.state.property_id = wire::get16(in, pos + 2U);
            t.u.state.endpoint_id = wire::get32(in, pos + 4U);
            t.u.state.from_value = static_cast<std::int32_t>(wire::get32(in, pos + 8U));
            t.u.state.to_value = static_cast<std::int32_t>(wire::get32(in, pos + 12U));
        } else if (t.kind == HAUS_TRIG_NUMERIC) {
            t.u.numeric.flags = in[pos + 1U];
            t.u.numeric.property_id = wire::get16(in, pos + 2U);
            t.u.numeric.endpoint_id = wire::get32(in, pos + 4U);
            t.u.numeric.above = static_cast<std::int32_t>(wire::get32(in, pos + 8U));
            t.u.numeric.below = static_cast<std::int32_t>(wire::get32(in, pos + 12U));
        } else if (t.kind == HAUS_TRIG_EVENT) {
            t.u.event.event_type_id = wire::get32(in, pos + 4U);
            t.u.event.endpoint_id = wire::get32(in, pos + 8U);
        } else if (t.kind == HAUS_TRIG_TIME) {
            t.u.time.hour = in[pos + 1U];
            t.u.time.minute = in[pos + 2U];
            t.u.time.weekdays_mask = in[pos + 3U];
            t.u.time.dst_gap_policy = in[pos + 4U];
            if (t.u.time.hour > 23U || t.u.time.minute > 59U) return false;
        } else {
            return false;
        }
        pos += 16U;
    }
    for (std::uint8_t i = 0U; i < condCount; ++i) {
        auto &c = out.conditions[i];
        c.kind = in[pos];
        c.negate = in[pos + 1U] != 0U ? 1U : 0U;
        if (c.kind == HAUS_COND_STATE) {
            c.u.state.op = in[pos + 2U];
            if (c.u.state.op > HAUS_OP_LTE) return false;
            c.u.state.property_id = wire::get16(in, pos + 4U);
            c.u.state.endpoint_id = wire::get32(in, pos + 6U);
            c.u.state.value = static_cast<std::int32_t>(wire::get32(in, pos + 10U));
        } else if (c.kind == HAUS_COND_TIME) {
            c.u.time.weekdays_mask = in[pos + 2U];
            c.u.time.after_min = wire::get16(in, pos + 4U);
            c.u.time.before_min = wire::get16(in, pos + 6U);
        } else {
            return false;
        }
        pos += 14U;
    }
    for (std::uint8_t i = 0U; i < stepCount; ++i) {
        auto &s = out.steps[i];
        s.kind = in[pos];
        if (s.kind == HAUS_STEP_DEVICE_CMD) {
            s.u.cmd.idempotent = in[pos + 1U] != 0U ? 1U : 0U;
            s.u.cmd.command_id = wire::get16(in, pos + 2U);
            s.u.cmd.endpoint_id = wire::get32(in, pos + 4U);
            s.u.cmd.arg_i32 = static_cast<std::int32_t>(wire::get32(in, pos + 8U));
        } else if (s.kind == HAUS_STEP_SCENE) {
            s.u.scene_id = wire::get32(in, pos + 4U);
        } else if (s.kind == HAUS_STEP_DELAY) {
            s.u.delay_ms = wire::get32(in, pos + 4U);
        } else if (s.kind == HAUS_STEP_CONDITION) {
            s.u.condition.kind = in[pos + 1U];
            s.u.condition.negate = in[pos + 2U] != 0U ? 1U : 0U;
            if (s.u.condition.kind == HAUS_COND_STATE) {
                s.u.condition.u.state.op = in[pos + 3U];
                if (s.u.condition.u.state.op > HAUS_OP_LTE) return false;
                s.u.condition.u.state.property_id = wire::get16(in, pos + 4U);
                s.u.condition.u.state.endpoint_id = wire::get32(in, pos + 6U);
                s.u.condition.u.state.value = static_cast<std::int32_t>(wire::get32(in, pos + 10U));
            } else if (s.u.condition.kind == HAUS_COND_TIME) {
                s.u.condition.u.time.weekdays_mask = in[pos + 3U];
                s.u.condition.u.time.after_min = wire::get16(in, pos + 4U);
                s.u.condition.u.time.before_min = wire::get16(in, pos + 6U);
            } else {
                return false;
            }
        } else if (s.kind == HAUS_STEP_REPEAT_BEGIN) {
            s.u.repeat_count = wire::get16(in, pos + 2U);
        } else if (s.kind != HAUS_STEP_REPEAT_END) {
            return false;
        }
        pos += 14U;
    }
    return true;
}

} // namespace haus::hub_codec
