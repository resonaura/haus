/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Action tracking, cancellation, and sync/async command & parallel-scene API handlers (Wave 2D §11).
 * Preserves existing 200 OK command semantics while exposing explicit actionId, status,
 * async 202 Accepted mode (?async=1 or "async":true), GET /api/actions[/:id], and cancel.
 */

#pragma once

#include "haus/api/router.hpp"

#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline bool queryHasTrue(const char *query, std::string_view key) {
    if (query == nullptr) return false;
    std::string_view q(query);
    while (!q.empty()) {
        const std::size_t amp = q.find('&');
        const std::string_view part = amp == std::string_view::npos ? q : std::string_view(q.data(), amp);
        if (part.size() > key.size() + 1U && std::string_view(part.data(), key.size()) == key &&
            part[key.size()] == '=') {
            const std::string_view val(part.data() + key.size() + 1U, part.size() - key.size() - 1U);
            if (val == "1" || val == "true") return true;
        }
        if (amp == std::string_view::npos) break;
        q = std::string_view(q.data() + amp + 1U, q.size() - amp - 1U);
    }
    return false;
}

inline bool parseU64Id(std::string_view s, std::uint64_t &out) {
    if (s.empty() || s.size() > 20U) return false;
    std::uint64_t v = 0U;
    for (char c : s) {
        if (c < '0' || c > '9') return false;
        const std::uint64_t d = static_cast<std::uint64_t>(c - '0');
        if (v > (UINT64_MAX - d) / 10U) return false;
        v = v * 10U + d;
    }
    if (v == 0U) return false;
    out = v;
    return true;
}

inline void writeActionObj(wire::Text &w, const haus_action_t &a) {
    w.put('{');
    bool f = true;
    kvU64(w, f, "actionId", a.action_id);
    kvU64(w, f, "deviceId", a.device_id);
    kvU64(w, f, "commandId", a.command_id);
    kvStr(w, f, "status", haus_exec_state_name(static_cast<haus_action_state_t>(a.state)));
    kvStr(w, f, "reason", haus_exec_reason_name(static_cast<haus_action_reason_t>(a.reason)));
    kvU64(w, f, "priority", a.priority);
    kvU64(w, f, "attempts", a.attempts);
    kvU64(w, f, "createdMs", a.created_ms);
    kvU64(w, f, "startedRelMs", a.started_rel_ms);
    kvU64(w, f, "finishedRelMs", a.finished_rel_ms);
    if (a.superseded_by != 0U) kvU64(w, f, "supersededBy", a.superseded_by);
    w.put('}');
}

inline void handleDeviceCommandEx(haus_hub_t &hub, std::uint32_t devId, const haus_api_request_t &req,
                                  const FlatJson &body, const haus_client_session_t *caller, std::uint64_t nowMs,
                                  haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    std::uint16_t cmdId = HAUS_CMD_SET_ON_OFF;
    std::int32_t arg = body.flag("on", false) ? 1 : 0;
    const char *cmdStr = body.str("command");
    std::int64_t valInt = 0;
    if (cmdStr != nullptr && std::strcmp(cmdStr, "toggle") == 0) cmdId = HAUS_CMD_TOGGLE;
    else if (cmdStr != nullptr && (std::strcmp(cmdStr, "turn_on") == 0 || std::strcmp(cmdStr, "on") == 0)) {
        cmdId = HAUS_CMD_SET_ON_OFF;
        arg = 1;
    } else if (cmdStr != nullptr && (std::strcmp(cmdStr, "turn_off") == 0 || std::strcmp(cmdStr, "off") == 0)) {
        cmdId = HAUS_CMD_SET_ON_OFF;
        arg = 0;
    } else if (cmdStr != nullptr && (std::strcmp(cmdStr, "setLevel") == 0 ||
                                     std::strcmp(cmdStr, "set_brightness") == 0 ||
                                     std::strcmp(cmdStr, "set_level") == 0)) {
        cmdId = HAUS_CMD_SET_LEVEL;
        if (body.hasInt("value", valInt) || body.hasInt("brightness", valInt)) arg = static_cast<std::int32_t>(valInt);
    } else if (body.hasInt("value", valInt)) {
        arg = static_cast<std::int32_t>(valInt);
    }

    const bool asyncMode = body.flag("async", false) || queryHasTrue(req.query, "async");
    const bool durable = body.flag("durable", false);
    const bool allowSupersede = body.flag("allowSupersede", false);
    const bool barrier = body.flag("barrier", false);
    std::int64_t dlIn = 10000;
    (void)body.hasInt("deadlineMs", dlIn);
    const std::uint32_t deadlineMs =
        dlIn >= 250 && dlIn <= 60000 ? static_cast<std::uint32_t>(dlIn) : 10000U;

    haus_hub_cmd_req_t creq{};
    creq.device_id = devId;
    creq.command_id = cmdId;
    creq.arg_i32 = arg;
    creq.actor_id = caller != nullptr ? haus_exec_actor_hash(caller->session_id) : 1U;
    creq.priority = HAUS_PRIO_INTERACTIVE;
    creq.flags = static_cast<std::uint8_t>((durable ? HAUS_EXEC_FLAG_DURABLE : 0U) |
                                           (allowSupersede ? HAUS_EXEC_FLAG_ALLOW_SUPERSEDE : 0U) |
                                           (barrier ? HAUS_EXEC_FLAG_BARRIER : 0U));
    creq.deadline_ms = deadlineMs;
    creq.max_retries = asyncMode ? 2U : (hub.exec_wait_fn != nullptr ? 1U : 0U);

    if (asyncMode || hub.exec_wait_fn != nullptr) {
        std::uint64_t aid = 0U;
        haus_action_reason_t reason = HAUS_ACT_REASON_NONE;
        const haus_action_state_t st = haus_hub_action_submit(&hub, &creq, nowMs, &aid, &reason);
        if (st == HAUS_ACT_REJECTED) {
            const std::uint16_t code = reason == HAUS_ACT_REASON_DEVICE_NOT_FOUND ? 404U
                                       : reason == HAUS_ACT_REASON_STORAGE_FULL   ? 503U
                                                                                  : 429U;
            writeError(res, code, haus_exec_reason_name(reason));
            return;
        }
        if (asyncMode) {
            w.put('{');
            bool f = true;
            kvBool(w, f, "accepted", true);
            kvU64(w, f, "actionId", aid);
            kvU64(w, f, "deviceId", devId);
            kvStr(w, f, "status", "queued");
            w.put('}');
            res.status = 202U;
            res.body_len = w.finish();
            return;
        }
        // Compatible synchronous path using unlocked wait (NEVER holds hub lock across network I/O!).
        (void)hub.exec_wait_fn(hub.exec_wait_ctx, aid, deadlineMs);
        haus_action_t snap{};
        if (hub.exec != nullptr && haus_exec_find(hub.exec, aid, &snap)) {
            if (snap.state == HAUS_ACT_ACKNOWLEDGED || snap.state == HAUS_ACT_CONFIRMED) {
                w.put('{');
                bool f = true;
                kvBool(w, f, "ok", true);
                kvU64(w, f, "deviceId", devId);
                kvU64(w, f, "homeRevision", hub.state.home_revision);
                kvU64(w, f, "actionId", aid);
                kvStr(w, f, "status", haus_exec_state_name(static_cast<haus_action_state_t>(snap.state)));
                w.put('}');
                res.status = 200U;
                res.body_len = w.finish();
                return;
            }
            const std::uint16_t errCode =
                (snap.state == HAUS_ACT_EXPIRED || snap.state == HAUS_ACT_UNKNOWN) ? 504U : 502U;
            w.put('{');
            bool f = true;
            kvStr(w, f, "error", "command_failed");
            kvU64(w, f, "actionId", aid);
            kvStr(w, f, "status", haus_exec_state_name(static_cast<haus_action_state_t>(snap.state)));
            kvStr(w, f, "reason", haus_exec_reason_name(static_cast<haus_action_reason_t>(snap.reason)));
            w.put('}');
            res.status = errCode;
            res.body_len = w.finish();
            return;
        }
        writeError(res, 502U, "command_failed");
        return;
    }

    // Single-threaded host compatibility path (no async runner attached).
    const haus_cmd_result_t rc = haus_hub_device_command(&hub, devId, cmdId, arg, nowMs);
    if (rc != HAUS_CMD_OK) {
        writeError(res, 502U, "command_failed");
        return;
    }
    w.text("{\"ok\":true,\"deviceId\":");
    w.decimal(devId);
    w.text(",\"homeRevision\":");
    w.decimal(hub.state.home_revision);
    if (hub.exec != nullptr && hub.exec->next_action_id > 1U) {
        w.text(",\"actionId\":");
        w.decimal(hub.exec->next_action_id - 1U);
    }
    w.text(",\"status\":\"acknowledged\"}");
    res.status = 200U;
    res.body_len = w.finish();
}

inline bool handleSceneActivateEx(haus_hub_t &hub, std::uint32_t sceneId, const haus_client_session_t *caller,
                                  std::uint64_t nowMs, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (hub.exec_wait_fn != nullptr && hub.exec != nullptr) {
        std::uint64_t ids[HAUS_MAX_SCENE_ACTIONS]{};
        const std::uint32_t actor = caller != nullptr ? haus_exec_actor_hash(caller->session_id) : HAUS_ACTOR_SYSTEM_SCENE;
        const std::size_t n = haus_hub_scene_enqueue(&hub, sceneId, actor, nowMs, ids, HAUS_MAX_SCENE_ACTIONS);
        if (n == 0U) {
            writeError(res, 404U, "scene_not_found");
            return true;
        }
        std::size_t okCount = 0U, failCount = 0U;
        for (std::size_t i = 0U; i < n; ++i) {
            (void)hub.exec_wait_fn(hub.exec_wait_ctx, ids[i], 10000U);
            haus_action_t sn{};
            if (haus_exec_find(hub.exec, ids[i], &sn) &&
                (sn.state == HAUS_ACT_ACKNOWLEDGED || sn.state == HAUS_ACT_CONFIRMED))
                ++okCount;
            else ++failCount;
        }
        w.put('{');
        bool f = true;
        kvBool(w, f, "activated", okCount > 0U);
        kvU64(w, f, "sceneId", sceneId);
        kvU64(w, f, "succeeded", okCount);
        kvU64(w, f, "failed", failCount);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (!haus_hub_scene_activate(&hub, sceneId, nowMs)) {
        writeError(res, 404U, "scene_not_found");
        return true;
    }
    w.text("{\"activated\":true,\"sceneId\":");
    w.decimal(sceneId);
    w.put('}');
    res.status = 200U;
    res.body_len = w.finish();
    return true;
}

inline bool handleActions(haus_hub_t &hub, std::string_view method, std::string_view path, std::uint64_t nowMs,
                          haus_api_response_t &res) {
    if (hub.exec == nullptr) return false;
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (method == "GET" && path == "/api/actions") {
        (void)haus_exec_expire_sweep(hub.exec, nowMs);
        const auto &s = hub.exec->stats;
        w.text("{\"actions\":[");
        bool first = true;
        for (const auto &a : hub.exec->actions) {
            if (a.in_use == 0U) continue;
            if (!first) w.put(',');
            first = false;
            writeActionObj(w, a);
        }
        w.text("],\"stats\":{");
        bool f = true;
        kvU64(w, f, "received", s.received);
        kvU64(w, f, "accepted", s.accepted);
        kvU64(w, f, "rejected", s.rejected);
        kvU64(w, f, "succeeded", s.succeeded);
        kvU64(w, f, "confirmed", s.confirmed);
        kvU64(w, f, "failed", s.failed);
        kvU64(w, f, "expired", s.expired);
        kvU64(w, f, "cancelled", s.cancelled);
        kvU64(w, f, "superseded", s.superseded);
        kvU64(w, f, "unknown", s.unknown);
        kvU64(w, f, "outstanding", s.outstanding);
        kvU64(w, f, "queued", s.queued);
        kvU64(w, f, "executing", s.executing);
        kvU64(w, f, "concurrencyCap", s.current_concurrency_cap);
        kvBool(w, f, "accountingOk", haus_exec_verify_accounting(hub.exec));
        w.text("}}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    constexpr std::string_view kPrefix = "/api/actions/";
    if (path.size() > kPrefix.size() && std::string_view(path.data(), kPrefix.size()) == kPrefix) {
        const std::string_view tail(path.data() + kPrefix.size(), path.size() - kPrefix.size());
        constexpr std::string_view kCancel = "/cancel";
        if (method == "POST" && tail.size() > kCancel.size() &&
            std::string_view(tail.data() + tail.size() - kCancel.size(), kCancel.size()) == kCancel) {
            std::uint64_t aid = 0U;
            if (!parseU64Id(std::string_view(tail.data(), tail.size() - kCancel.size()), aid)) {
                writeError(res, 400U, "invalid_action_id");
                return true;
            }
            haus_action_reason_t reason = HAUS_ACT_REASON_NONE;
            if (!haus_exec_cancel(hub.exec, aid, nowMs, &reason)) {
                haus_action_t tmp{};
                writeError(res, haus_exec_find(hub.exec, aid, &tmp) ? 409U : 404U,
                           haus_exec_find(hub.exec, aid, &tmp) ? "action_not_cancellable" : "action_not_found");
                return true;
            }
            w.put('{');
            bool f = true;
            kvBool(w, f, "cancelled", true);
            kvU64(w, f, "actionId", aid);
            kvStr(w, f, "reason", haus_exec_reason_name(reason));
            w.put('}');
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
        if (method == "GET") {
            std::uint64_t aid = 0U;
            if (!parseU64Id(tail, aid)) {
                writeError(res, 400U, "invalid_action_id");
                return true;
            }
            haus_action_t a{};
            if (!haus_exec_find(hub.exec, aid, &a)) {
                writeError(res, 404U, "action_not_found");
                return true;
            }
            writeActionObj(w, a);
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
    }
    return false;
}

} // namespace haus::api_detail
