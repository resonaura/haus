/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/api/router.hpp"
#include "haus/runtime/scenes.hpp"

namespace haus::api_detail {

inline void writeRun(haus_hub_t &h, const hub_detail::SceneRun &r, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    w.put('{');
    bool first = true;
    kvU64(w, first, "sceneId", r.scene);
    kvU64(w, first, "executionId", r.id);
    kvBool(w, first, "accepted", r.admitted != 0U);
    kvU64(w, first, "pending", r.pending);
    if (r.rule) {
        kvU64(w, first, "ruleId", r.rule);
        kvU64(w, first, "runId", r.automationRun);
        kvU64(w, first, "triggerSeq", r.cause);
    }
    unsigned ok = 0, uncertain = 0, cancelled = 0, confirmed = 0;
    w.text(",\"stepResults\":[");
    for (unsigned i = 0; i < r.count; ++i) {
        const auto &m = r.members[i];
        auto state = static_cast<haus_action_state_t>(m.state);
        haus_action_t a{};
        if (state == HAUS_ACT_QUEUED && haus_exec_find(h.exec, m.id, &a))
            state = static_cast<haus_action_state_t>(a.state);
        const bool ambiguous = state == HAUS_ACT_UNKNOWN || m.reason == HAUS_ACT_REASON_TIMEOUT_AMBIGUOUS ||
                                m.reason == HAUS_ACT_REASON_CANCELLED_IN_FLIGHT;
        if (ambiguous) ++uncertain;
        else if (state == HAUS_ACT_CANCELLED) ++cancelled;
        else if (state == HAUS_ACT_CONFIRMED || state == HAUS_ACT_ACKNOWLEDGED) ++ok;
        if (state == HAUS_ACT_CONFIRMED) ++confirmed;
        if (i) w.put(',');
        w.put('{');
        bool f = true;
        kvU64(w, f, "deviceId", m.device);
        kvU64(w, f, "commandId", m.command);
        if (m.id) kvU64(w, f, "actionId", m.id);
        kvStr(w, f, "status", ambiguous ? "unknown" : haus_exec_state_name(state));
        kvStr(w, f, "reason", haus_exec_reason_name(static_cast<haus_action_reason_t>(m.reason)));
        w.put('}');
    }
    w.put(']');
    kvBool(w, first, "activated", ok != 0U);
    kvU64(w, first, "succeeded", ok);
    kvU64(w, first, "confirmed", confirmed);
    kvU64(w, first, "failed", r.count - ok - r.pending - uncertain - cancelled);
    kvU64(w, first, "cancelled", cancelled);
    kvU64(w, first, "uncertain", uncertain);
    kvStr(w, first, "status", r.pending ? "running" : uncertain ? "unknown" : cancelled == r.count ? "cancelled" :
          ok == r.count ? (confirmed == ok ? "confirmed" : "acknowledged") : ok ? "partial" : "failed");
    w.put('}');
    res.body_len = w.finish();
    res.status = r.pending ? 202U : 200U;
}

inline void handleSceneActivateEx(haus_hub_t &hub, std::uint32_t sceneId, const haus_client_session_t *caller,
                                  std::uint64_t nowMs, bool async, haus_api_response_t &res) {
    const auto actor = caller ? haus_exec_actor_hash(caller->session_id) : HAUS_ACTOR_SYSTEM_SCENE;
    haus_action_reason_t error{};
    auto *r = hub_detail::startScene(hub, sceneId, actor, nowMs, nullptr, error);
    if (!r) {
        if (error == HAUS_ACT_REASON_INVALID) writeError(res, 404U, "scene_not_found");
        else writeError(res, 429U, haus_exec_reason_name(error));
        return;
    }
    r->waiting = true;
    if (!hub.on_exec_wake) {
        hub_detail::drainInline(hub, nowMs);
    } else if (!async && hub.exec_wait_fn) {
        for (unsigned i = 0; r->pending && i < r->count; ++i) {
            auto &m = r->members[i];
            if (sched_detail::isActive(m.state) && !hub.exec_wait_fn(hub.exec_wait_ctx, m.id, 10000U)) break;
        }
    }
    r->waiting = false;
    writeRun(hub, *r, res);
    if (!r->admitted)
        for (unsigned i = 0; i < r->count; ++i)
            if (r->members[i].reason != HAUS_ACT_REASON_DEVICE_NOT_FOUND) res.status = 429U;
}

// Read the standard scene member shape using the existing bounded streaming reader.
// Preserve order, reject unsupported targets and never silently truncate a scene.
struct SceneReader {
    haus_scene_t &scene;
    bool valid = true, members = false, target = false;
    unsigned depth = 0, start = 0;
    std::uint32_t endpoint = 0;

    void open(std::string_view key, bool object) {
        ++depth;
        if (depth == 1 && object) return;
        if (depth == 2 && !object && key == "members" && !members) { members = true; return; }
        if (depth == 3 && object) {
            start = scene.action_count;
            endpoint = 0;
            target = false;
            return;
        }
        if (depth == 4 && object && key == "targetState" && !target) { target = true; return; }
        valid = false;
    }
    void close(bool) {
        if (depth == 3) {
            if (!endpoint || start == scene.action_count) valid = false;
            // Object key order must not change a light target. Explicit off wins.
            // A positive WLED brightness write already sets power atomically.
            if (scene.action_count == start + 2U) {
                auto &a = scene.actions[start];
                auto &b = scene.actions[start + 1U];
                const auto power = a.command_id == HAUS_CMD_SET_ON_OFF ? a : b;
                const auto level = a.command_id == HAUS_CMD_SET_LEVEL ? a : b;
                if (power.arg_i32 && !level.arg_i32) valid = false;
                a = power.arg_i32 ? level : power;
                --scene.action_count;
            }
            for (unsigned i = start; i < scene.action_count; ++i) scene.actions[i].endpoint_id = endpoint;
        }
        --depth;
    }
    void scalar(std::string_view key, json::Scalar kind, std::string_view value, bool cut) {
        if (cut) { valid = false; return; }
        if (depth == 1) return;
        const auto num = wire::integer(value);
        if (depth == 3 && key == "endpointId" && !endpoint && num && *num > 0 && *num <= UINT32_MAX) {
            endpoint = static_cast<std::uint32_t>(*num);
            return;
        }
        if (depth != 4 || scene.action_count >= HAUS_MAX_SCENE_ACTIONS) { valid = false; return; }
        auto &a = scene.actions[scene.action_count++];
        if ((key == "power" || key == "on_off") && (kind == json::Scalar::True || kind == json::Scalar::False))
            a = {0, HAUS_CMD_SET_ON_OFF, 1, kind == json::Scalar::True ? 1 : 0};
        else if (key == "brightness" && kind == json::Scalar::Number && num && *num >= 0 && *num <= 255)
            a = {0, HAUS_CMD_SET_LEVEL, 1, static_cast<std::int32_t>(*num)};
        else valid = false;
        for (unsigned i = start; i + 1 < scene.action_count; ++i)
            if (scene.actions[i].command_id == a.command_id) valid = false;
    }
};

inline bool readMembers(const haus_api_request_t &req, haus_scene_t &sc) {
    json::Reader<8U, 96U> r{};
    SceneReader v{sc};
    r.feed(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(req.body), req.body_len), v);
    return r.finish(v) == json::Status::Done && v.valid && v.members && sc.action_count;
}
} // namespace haus::api_detail
