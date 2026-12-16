/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Node-API bindings for the host-profile Automation Engine (haus/host/automation.hpp).
 * Owns its clock, diag ring, and pending command collector; evaluates state triggers and
 * time ticks inside native C++23 and returns dispatched commands in one batched call.
 */

#pragma once

#include <node_api.h>

#include "haus/host/automation.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace haus::node_bindings {

struct FiredCommand {
    std::uint64_t dedupKey = 0U;
    std::uint32_t endpointId = 0U;
    std::uint16_t actionId = 0U;
    std::int32_t value = 0;
    bool idempotent = false;
};

struct AutoHandle {
    haus_clock_t clk{};
    haus_diag_ring_t diag{};
    automation::Host host;
    std::vector<FiredCommand> outbox;
    bool closed = false;

    explicit AutoHandle(const automation::Capacity &cap) : host(cap) {
        haus_clock_init(&clk, 0U, nullptr);
        haus_diag_init(&diag);
        haus_auto_ports_t ports{};
        ports.ctx = this;
        ports.dispatch_cmd = &onDispatch;
        ports.read_state = &onReadState;
        const bool ok = automation::init(host, &clk, &diag, ports);
        if (!ok) closed = true;
    }

    static bool onReadState(void *, uint32_t, uint16_t, int32_t *out) {
        if (out != nullptr) *out = 0;
        return false;
    }

    static haus_cmd_result_t onDispatch(void *ctx, uint64_t dedup_key, const haus_device_cmd_t *cmd) {
        auto *self = static_cast<AutoHandle *>(ctx);
        if (self == nullptr || cmd == nullptr) return HAUS_CMD_FAILED_PRE_TX;
        self->outbox.push_back(FiredCommand{dedup_key, cmd->endpoint_id, cmd->command_id, cmd->arg_i32,
                                            cmd->idempotent != 0U});
        return HAUS_CMD_OK;
    }
};

inline void autoFinalize(napi_env, void *data, void *) { delete static_cast<AutoHandle *>(data); }

inline AutoHandle *unwrapAuto(napi_env env, napi_value val) {
    void *ptr = nullptr;
    if (napi_get_value_external(env, val, &ptr) != napi_ok || ptr == nullptr) {
        napi_throw_type_error(env, nullptr, "invalid automation handle");
        return nullptr;
    }
    auto *h = static_cast<AutoHandle *>(ptr);
    if (h->closed) {
        napi_throw_error(env, "ERR_CLOSED", "automation handle is closed");
        return nullptr;
    }
    return h;
}

inline napi_value drainOutbox(napi_env env, AutoHandle &h, std::uint32_t triggered) {
    napi_value res = nullptr, arr = nullptr, v = nullptr;
    napi_create_object(env, &res);
    napi_create_uint32(env, triggered, &v);
    napi_set_named_property(env, res, "triggered", v);
    napi_create_array_with_length(env, h.outbox.size(), &arr);
    for (std::size_t i = 0U; i < h.outbox.size(); ++i) {
        const auto &c = h.outbox[i];
        napi_value item = nullptr;
        napi_create_object(env, &item);
        napi_create_double(env, static_cast<double>(c.dedupKey), &v);
        napi_set_named_property(env, item, "dedupKey", v);
        napi_create_uint32(env, c.endpointId, &v);
        napi_set_named_property(env, item, "endpointId", v);
        napi_create_uint32(env, c.actionId, &v);
        napi_set_named_property(env, item, "actionId", v);
        napi_create_int32(env, c.value, &v);
        napi_set_named_property(env, item, "value", v);
        napi_get_boolean(env, c.idempotent, &v);
        napi_set_named_property(env, item, "idempotent", v);
        napi_set_element(env, arr, static_cast<uint32_t>(i), item);
    }
    h.outbox.clear();
    napi_set_named_property(env, res, "commands", arr);
    return res;
}

inline napi_value napiAutoCreate(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    uint32_t rulesCap = 256U;
    if (argc >= 1U && napi_get_value_uint32(env, argv[0], &rulesCap) != napi_ok) {
        napi_throw_type_error(env, nullptr, "rulesCap must be a uint32");
        return nullptr;
    }
    const std::size_t clamped = std::clamp<std::size_t>(rulesCap, 8U, 4096U);
    automation::Capacity cap{};
    cap.rules = clamped;
    cap.triggers = std::min<std::size_t>(clamped * 2U, 8192U);
    cap.conditions = std::min<std::size_t>(clamped * 2U, 8192U);
    cap.steps = std::min<std::size_t>(clamped * 4U, 16384U);
    cap.runs = std::clamp<std::size_t>(clamped / 2U, 16U, 512U);
    cap.history = 256U;
    cap.dedup = 512U;
    auto *h = new AutoHandle(cap);
    napi_value ext = nullptr;
    if (napi_create_external(env, h, autoFinalize, nullptr, &ext) != napi_ok) {
        delete h;
        return nullptr;
    }
    return ext;
}

inline napi_value napiAutoClose(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    void *ptr = nullptr;
    if (argc >= 1U && napi_get_value_external(env, argv[0], &ptr) == napi_ok && ptr != nullptr) {
        auto *h = static_cast<AutoHandle *>(ptr);
        if (!h->closed) {
            h->host.reset();
            h->outbox.clear();
            h->closed = true;
        }
    }
    napi_value u = nullptr;
    napi_get_undefined(env, &u);
    return u;
}

/** Registers a simple state-threshold rule: (handle, ruleId, trigEp, trigProp, op, threshold, targetEp, actionId, value). */
inline napi_value napiAutoRegisterStateRule(napi_env env, napi_callback_info info) {
    size_t argc = 9U;
    napi_value argv[9]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 9U) {
        napi_throw_type_error(env, nullptr, "expected 9 arguments");
        return nullptr;
    }
    auto *h = unwrapAuto(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t ruleId = 0U, trigEp = 0U, trigProp = 0U, op = 0U, targetEp = 0U, actionId = 0U;
    int32_t threshold = 0, cmdVal = 0;
    if (napi_get_value_uint32(env, argv[1], &ruleId) != napi_ok ||
        napi_get_value_uint32(env, argv[2], &trigEp) != napi_ok ||
        napi_get_value_uint32(env, argv[3], &trigProp) != napi_ok ||
        napi_get_value_uint32(env, argv[4], &op) != napi_ok ||
        napi_get_value_int32(env, argv[5], &threshold) != napi_ok ||
        napi_get_value_uint32(env, argv[6], &targetEp) != napi_ok ||
        napi_get_value_uint32(env, argv[7], &actionId) != napi_ok ||
        napi_get_value_int32(env, argv[8], &cmdVal) != napi_ok) {
        napi_throw_type_error(env, nullptr, "invalid rule numeric argument");
        return nullptr;
    }
    if (ruleId == 0U || trigEp == 0U || targetEp == 0U || op > HAUS_OP_LTE) {
        napi_throw_range_error(env, nullptr, "rule argument out of range");
        return nullptr;
    }
    haus_rule_t rule{};
    rule.rule_id = ruleId;
    rule.enabled = 1U;
    rule.mode = HAUS_MODE_SINGLE;
    rule.max_parallel = 1U;
    rule.trigger_count = 1U;
    if (op == HAUS_OP_EQ) {
        rule.triggers[0].kind = HAUS_TRIG_STATE;
        rule.triggers[0].u.state.endpoint_id = trigEp;
        rule.triggers[0].u.state.property_id = static_cast<uint16_t>(trigProp);
        rule.triggers[0].u.state.flags = HAUS_TRIG_FLAG_MATCH_TO;
        rule.triggers[0].u.state.to_value = threshold;
    } else if (op == HAUS_OP_GT || op == HAUS_OP_GTE) {
        rule.triggers[0].kind = HAUS_TRIG_NUMERIC;
        rule.triggers[0].u.numeric.endpoint_id = trigEp;
        rule.triggers[0].u.numeric.property_id = static_cast<uint16_t>(trigProp);
        rule.triggers[0].u.numeric.flags = HAUS_TRIG_FLAG_HAS_ABOVE;
        rule.triggers[0].u.numeric.above = (op == HAUS_OP_GTE) ? (threshold - 1) : threshold;
    } else {
        rule.triggers[0].kind = HAUS_TRIG_NUMERIC;
        rule.triggers[0].u.numeric.endpoint_id = trigEp;
        rule.triggers[0].u.numeric.property_id = static_cast<uint16_t>(trigProp);
        rule.triggers[0].u.numeric.flags = HAUS_TRIG_FLAG_HAS_BELOW;
        rule.triggers[0].u.numeric.below = (op == HAUS_OP_LTE) ? (threshold + 1) : threshold;
    }
    rule.step_count = 1U;
    rule.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    rule.steps[0].u.cmd.endpoint_id = targetEp;
    rule.steps[0].u.cmd.command_id = static_cast<uint16_t>(actionId);
    rule.steps[0].u.cmd.arg_i32 = cmdVal;
    rule.steps[0].u.cmd.idempotent = 1U;
    const bool ok = automation::registerRule(h->host, rule);
    napi_value out = nullptr;
    napi_get_boolean(env, ok, &out);
    return out;
}

inline napi_value napiAutoUnregisterRule(napi_env env, napi_callback_info info) {
    size_t argc = 2U;
    napi_value argv[2]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 2U) {
        napi_throw_type_error(env, nullptr, "expected 2 arguments");
        return nullptr;
    }
    auto *h = unwrapAuto(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t ruleId = 0U;
    if (napi_get_value_uint32(env, argv[1], &ruleId) != napi_ok) {
        napi_throw_type_error(env, nullptr, "ruleId must be uint32");
        return nullptr;
    }
    napi_value out = nullptr;
    napi_get_boolean(env, automation::unregisterRule(h->host, ruleId), &out);
    return out;
}

inline napi_value napiAutoDispatchState(napi_env env, napi_callback_info info) {
    size_t argc = 7U;
    napi_value argv[7]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 7U) {
        napi_throw_type_error(env, nullptr, "expected 7 arguments");
        return nullptr;
    }
    auto *h = unwrapAuto(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t ep = 0U, prop = 0U;
    int32_t prev = 0, next = 0;
    double seq = 0.0, nowMs = 0.0;
    if (napi_get_value_uint32(env, argv[1], &ep) != napi_ok ||
        napi_get_value_uint32(env, argv[2], &prop) != napi_ok ||
        napi_get_value_int32(env, argv[3], &prev) != napi_ok ||
        napi_get_value_int32(env, argv[4], &next) != napi_ok ||
        napi_get_value_double(env, argv[5], &seq) != napi_ok ||
        napi_get_value_double(env, argv[6], &nowMs) != napi_ok ||
        !std::isfinite(seq) || seq < 0.0 || !std::isfinite(nowMs) || nowMs < 0.0) {
        napi_throw_type_error(env, nullptr, "invalid dispatchState arguments");
        return nullptr;
    }
    h->clk.mono_ms = static_cast<uint64_t>(nowMs);
    h->outbox.clear();
    const uint32_t fired = automation::dispatchState(h->host, ep, static_cast<uint16_t>(prop), prev, next,
                                                     static_cast<uint64_t>(seq));
    return drainOutbox(env, *h, fired);
}

inline napi_value napiAutoActiveRules(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    auto *h = argc >= 1U ? unwrapAuto(env, argv[0]) : nullptr;
    if (h == nullptr) return nullptr;
    napi_value out = nullptr;
    napi_create_uint32(env, automation::activeRules(h->host), &out);
    return out;
}

} // namespace haus::node_bindings
