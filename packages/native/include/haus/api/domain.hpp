/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Complete core domain CRUD handlers for embedded Haus Hubs (Wave 1 §8.4):
 * endpoints, rooms (CRUD), groups (CRUD), scenes (CRUD + activate), automations (CRUD),
 * schedules (CRUD), and preferences.
 */

#pragma once

#include "haus/api/scenes.hpp"
#include "haus/runtime/crud.hpp"
#include "haus/api/snapshot.hpp"

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline void copyBounded(char *dst, std::size_t cap, const char *src) {
    if (dst == nullptr || cap == 0U) return;
    if (src == nullptr) {
        dst[0] = '\0';
        return;
    }
    const std::size_t maxLen = cap - 1U;
    std::size_t len = 0U;
    while (len < maxLen && src[len] != '\0') ++len;
    if (len > 0U) std::memcpy(dst, src, len);
    dst[len] = '\0';
}

inline bool pathSuffixId(std::string_view path, std::string_view prefix, std::string_view &outId) {
    if (path.size() <= prefix.size() || std::string_view(path.data(), prefix.size()) != prefix) return false;
    const std::string_view tail(path.data() + prefix.size(), path.size() - prefix.size());
    if (tail.empty() || tail.find('/') != std::string_view::npos) return false;
    outId = tail;
    return true;
}

inline bool handleDomainCrud(haus_hub_t &hub, std::string_view method, std::string_view path, const FlatJson &body,
                             const haus_api_request_t &req, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    std::uint32_t numId = 0U;
    std::string_view strId;

    // Endpoints view (GET /api/endpoints)
    if (method == "GET" && path == "/api/endpoints") {
        w.text("{\"endpoints\":[");
        bool first = true;
        for (const auto &d : hub.devices.slots) {
            if (d.in_use == 0U) continue;
            const auto *m = haus_hub_device_meta(&hub, d.device_id);
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvU64(w, f, "id", d.device_id);
            kvU64(w, f, "deviceId", d.device_id);
            kvStr(w, f, "name", m != nullptr ? m->name : "Endpoint");
            kvStr(w, f, "roomId", m != nullptr ? m->room_id : "");
            kvBool(w, f, "online", d.online != 0U);
            w.put('}');
        }
        w.text("]}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }

    // Room update & delete (PATCH/DELETE /api/rooms/:id)
    if ((method == "PATCH" || method == "DELETE") && pathSuffixId(path, "/api/rooms/", strId)) {
        char idBuf[HAUS_HUB_ROOM_ID_MAX]{};
        const std::size_t n = strId.size() < sizeof idBuf - 1U ? strId.size() : sizeof idBuf - 1U;
        std::memcpy(idBuf, strId.data(), n);
        if (method == "DELETE") {
            if (!haus_hub_room_delete(&hub, idBuf)) {
                writeError(res, 404U, "room_not_found");
                return true;
            }
            w.text("{\"deleted\":true}");
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
        const char *name = body.str("name");
        if (name == nullptr || !haus_hub_room_upsert(&hub, idBuf, name)) {
            writeError(res, 400U, "invalid_room");
            return true;
        }
        w.text("{\"saved\":true,\"id\":");
        json::string(w, idBuf);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }

    // Groups CRUD (/api/groups, /api/groups/:id)
    if (method == "GET" && path == "/api/groups") {
        w.text("{\"groups\":[");
        bool first = true;
        if (hub.groups != nullptr) {
            for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_GROUPS; ++idx) {
                const auto &g = hub.groups[idx];
                if (!g.in_use) continue;
                if (!first) w.put(',');
                first = false;
                w.put('{');
                bool f = true;
                kvStr(w, f, "id", g.group_id);
                kvStr(w, f, "name", g.name);
                w.text(",\"members\":[");
                for (std::uint8_t i = 0U; i < g.member_count; ++i) {
                    if (i > 0U) w.put(',');
                    w.decimal(g.member_ids[i]);
                }
                w.text("]}");
            }
        }
        w.text("]}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if ((method == "POST" && path == "/api/groups") ||
        ((method == "PATCH" || method == "DELETE") && pathSuffixId(path, "/api/groups/", strId))) {
        char idBuf[HAUS_HUB_ROOM_ID_MAX]{};
        if (method == "POST") {
            const char *gid = body.str("id");
            if (gid == nullptr || gid[0] == '\0') {
                writeError(res, 400U, "invalid_group");
                return true;
            }
            copyBounded(idBuf, sizeof idBuf, gid);
        } else {
            const std::size_t n = strId.size() < sizeof idBuf - 1U ? strId.size() : sizeof idBuf - 1U;
            std::memcpy(idBuf, strId.data(), n);
        }
        if (method == "DELETE") {
            if (!haus_hub_group_delete(&hub, idBuf)) {
                writeError(res, 404U, "group_not_found");
                return true;
            }
            w.text("{\"deleted\":true}");
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
        haus_hub_group_t grp{};
        copyBounded(grp.group_id, sizeof grp.group_id, idBuf);
        const char *name = body.str("name");
        copyBounded(grp.name, sizeof grp.name, name != nullptr ? name : idBuf);
        std::int64_t m1 = 0, m2 = 0;
        if (body.hasInt("deviceId", m1) && m1 > 0) grp.member_ids[grp.member_count++] = static_cast<std::uint32_t>(m1);
        if (body.hasInt("deviceId2", m2) && m2 > 0) grp.member_ids[grp.member_count++] = static_cast<std::uint32_t>(m2);
        if (!haus_hub_group_upsert(&hub, &grp)) {
            writeError(res, 400U, "invalid_group");
            return true;
        }
        w.text("{\"saved\":true,\"id\":");
        json::string(w, grp.group_id);
        w.put('}');
        res.status = method == "POST" ? 201U : 200U;
        res.body_len = w.finish();
        return true;
    }

    // Scenes CRUD + activate (/api/scenes, /api/scenes/:id, /api/scenes/:id/activate)
    const auto configHead = hub.store.next_seq ? hub.store.next_seq - 1U : 0U;
    Page page{};
    if (method == "GET" && (path == "/api/scenes" || path == "/api/automations") &&
        !page.begin(req.query ? req.query : "", configHead, 500U)) {
        writeError(res, 409U, "snapshot_changed");
        return true;
    }
    if (method == "GET" && path == "/api/scenes") {
        w.text("{\"scenes\":[");
        bool first = true;
        for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
            if (hub.automations.scene_used[i] == 0U || !page.include(w)) continue;
            const auto &sc = hub.automations.scenes[i];
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvU64(w, f, "id", sc.scene_id);
            kvStr(w, f, "name",
                  (hub.scene_meta != nullptr && hub.scene_meta[i].name[0] != '\0') ? hub.scene_meta[i].name : "Scene");
            kvU64(w, f, "actionCount", sc.action_count);
            w.text(",\"members\":[");
            for (unsigned j = 0; j < sc.action_count; ++j) {
                const auto &cmd = sc.actions[j];
                if (j) w.put(',');
                w.text("{\"endpointId\":\"");
                w.decimal(cmd.endpoint_id);
                w.text("\",\"targetState\":{");
                bool start = true;
                if (cmd.command_id == HAUS_CMD_SET_LEVEL) kvI64(w, start, "brightness", cmd.arg_i32);
                else if (cmd.command_id == HAUS_CMD_SET_ON_OFF) kvBool(w, start, "on_off", cmd.arg_i32 != 0);
                else kvBool(w, start, "toggle", true);
                w.text("}}");
            }
            w.text("]}");
        }
        page.finish(w, configHead, res);
        return true;
    }
    if ((method == "POST" && path == "/api/scenes") ||
        ((method == "PATCH" || method == "DELETE") && pathPrefixId(path, "/api/scenes/", "", numId))) {
        if (method == "DELETE") {
            if (!haus_hub_scene_delete(&hub, numId)) {
                writeError(res, 404U, "scene_not_found");
                return true;
            }
            w.text("{\"deleted\":true}");
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
        std::int64_t sid = numId, ep1 = 0, val1 = 1, ep2 = 0, val2 = 1;
        if (method == "POST") (void)body.hasInt("id", sid);
        haus_scene_t sc{};
        if (sid <= 0 || sid > UINT32_MAX) { writeError(res, 400U, "invalid_scene_id"); return true; }
        sc.scene_id = static_cast<std::uint32_t>(sid);
        if (body.hasMembers) {
            if (!readMembers(req, sc)) { writeError(res, 400U, "invalid_scene_members"); return true; }
        } else {
            (void)body.hasInt("value", val1);
            (void)body.hasInt("value2", val2);
            const std::string_view cmd = body.str("command") ? body.str("command") : "on_off";
            const bool level = cmd == "setLevel" || cmd == "set_brightness";
            if ((!level && cmd != "on_off" && cmd != "toggle" && cmd != "turn_on" && cmd != "turn_off") ||
                !body.hasInt("endpointId", ep1) || ep1 <= 0 || ep1 > UINT32_MAX ||
                (body.find("endpointId2") && (!body.hasInt("endpointId2", ep2) || ep2 <= 0 || ep2 > UINT32_MAX)) ||
                val1 < 0 || val1 > (level ? 255 : 1) || val2 < 0 || val2 > 1) {
                writeError(res, 400U, "invalid_scene");
                return true;
            }
            if (cmd == "turn_on" || cmd == "turn_off") val1 = cmd == "turn_on" ? 1 : 0;
            const std::uint16_t id = level ? HAUS_CMD_SET_LEVEL : cmd == "toggle" ? HAUS_CMD_TOGGLE : HAUS_CMD_SET_ON_OFF;
            sc.actions[sc.action_count++] = {static_cast<std::uint32_t>(ep1), id,
                static_cast<std::uint8_t>(id != HAUS_CMD_TOGGLE), static_cast<std::int32_t>(val1)};
            if (ep2) sc.actions[sc.action_count++] = {static_cast<std::uint32_t>(ep2), HAUS_CMD_SET_ON_OFF, 1U,
                                                     static_cast<std::int32_t>(val2)};
        }
        const char *label = body.str("name");
        if (label && (!*label || std::strlen(label) >= HAUS_HUB_NAME_MAX)) {
            writeError(res, 400U, "invalid_scene_name");
            return true;
        }
        if (!haus_hub_scene_upsert(&hub, &sc)) {
            writeError(res, 500U, "scene_store_failed");
            return true;
        }
        if (!hub_detail::nameScene(hub, sc.scene_id, label)) {
            writeError(res, 500U, "scene_saved_label_failed");
            return true;
        }
        w.text("{\"id\":");
        w.decimal(sc.scene_id);
        w.text(",\"saved\":true}");
        res.status = method == "POST" ? 201U : 200U;
        res.body_len = w.finish();
        return true;
    }

    if (method == "GET" && path == "/api/commissioning/integrations") {
        w.text("{\"entries\":[");
        bool first = true;
        for (const auto &d : hub.devices.slots) {
            if (!d.in_use) continue;
            bool seen = false;
            for (const auto &prev : hub.devices.slots) {
                if (&prev == &d) break;
                if (prev.in_use && prev.proto == d.proto) { seen = true; break; }
            }
            if (seen) continue;
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvStr(w, f, "entry_id", protoName(d.proto));
            kvStr(w, f, "domain", protoName(d.proto));
            w.put('}');
        }
        w.text("]}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }

    // Automations CRUD (/api/automations, /api/automations/:id)
    if (method == "GET" && path == "/api/automations") {
        w.text("{\"automations\":[");
        bool first = true;
        for (const auto &r : hub.automations.rules) {
            if (r.in_use == 0U || (r.rule_id & 0x40000000U) != 0U || !page.include(w)) continue;
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvU64(w, f, "id", r.rule_id);
            kvBool(w, f, "enabled", r.enabled != 0U);
            kvU64(w, f, "triggers", r.trigger_count);
            kvU64(w, f, "steps", r.step_count);
            if (r.trigger_count == 1U && hub.automations.trig_pool[r.trig_off].kind == HAUS_TRIG_STATE) {
                const auto &trig = hub.automations.trig_pool[r.trig_off].u.state;
                kvU64(w, f, "triggerEndpointId", trig.endpoint_id);
                kvI64(w, f, "triggerTo", trig.to_value);
            }
            if (r.step_count && hub.automations.step_pool[r.step_off].kind == HAUS_STEP_SCENE)
                kvU64(w, f, "sceneId", hub.automations.step_pool[r.step_off].u.scene_id);
            else if (r.step_count == 1U && hub.automations.step_pool[r.step_off].kind == HAUS_STEP_DEVICE_CMD) {
                const auto &cmd = hub.automations.step_pool[r.step_off].u.cmd;
                kvU64(w, f, "actionEndpointId", cmd.endpoint_id);
                kvI64(w, f, "actionValue", cmd.arg_i32);
            }
            w.put('}');
        }
        page.finish(w, configHead, res);
        return true;
    }
    if ((method == "POST" && path == "/api/automations") ||
        ((method == "PATCH" || method == "DELETE") && pathPrefixId(path, "/api/automations/", "", numId))) {
        if (method == "DELETE") {
            if (!haus_hub_rule_delete(&hub, numId)) {
                writeError(res, 404U, "automation_not_found");
                return true;
            }
            w.text("{\"deleted\":true}");
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
        std::int64_t rid = numId, trigEp = 0, toVal = 1, actEp = 0, actVal = 1;
        if (method == "POST") (void)body.hasInt("id", rid);
        std::int64_t scene = 0;
        const bool sceneStep = body.hasInt("sceneId", scene);
        if (!body.hasInt("triggerEndpointId", trigEp) || trigEp <= 0 || trigEp > UINT32_MAX ||
            rid <= 0 || rid > UINT32_MAX || (rid & 0x40000000U) ||
            (sceneStep ? (scene <= 0 || scene > UINT32_MAX || body.find("actionEndpointId"))
                       : (!body.hasInt("actionEndpointId", actEp) || actEp <= 0 || actEp > UINT32_MAX))) {
            writeError(res, 400U, "invalid_automation");
            return true;
        }
        (void)body.hasInt("triggerTo", toVal);
        (void)body.hasInt("actionValue", actVal);
        haus_rule_t rule{};
        rule.rule_id = static_cast<std::uint32_t>(rid);
        rule.enabled = body.flag("enabled", true) ? 1U : 0U;
        rule.mode = HAUS_MODE_SINGLE;
        rule.trigger_count = 1U;
        rule.triggers[0].kind = HAUS_TRIG_STATE;
        rule.triggers[0].u.state = {static_cast<std::uint32_t>(trigEp), HAUS_PROP_ON_OFF, HAUS_TRIG_FLAG_MATCH_TO, 0,
                                    static_cast<std::int32_t>(toVal)};
        rule.step_count = 1U;
        rule.steps[0].kind = HAUS_STEP_DEVICE_CMD;
        rule.steps[0].u.cmd = {static_cast<std::uint32_t>(actEp), HAUS_CMD_SET_ON_OFF, 1U,
                               static_cast<std::int32_t>(actVal)};
        if (sceneStep) {
            rule.steps[0].kind = HAUS_STEP_SCENE;
            rule.steps[0].u.scene_id = static_cast<std::uint32_t>(scene);
        }
        if (!haus_hub_rule_upsert(&hub, &rule)) {
            writeError(res, 500U, "automation_store_failed");
            return true;
        }
        w.text("{\"id\":");
        w.decimal(rule.rule_id);
        w.text(",\"saved\":true}");
        res.status = method == "POST" ? 201U : 200U;
        res.body_len = w.finish();
        return true;
    }

    // Schedules CRUD (/api/schedules, /api/schedules/:id)
    if (method == "GET" && path == "/api/schedules") {
        w.text("{\"schedules\":[");
        bool first = true;
        if (hub.schedules != nullptr) {
            for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_SCHEDULES; ++idx) {
                const auto &sc = hub.schedules[idx];
                if (!sc.in_use) continue;
                if (!first) w.put(',');
                first = false;
                w.put('{');
                bool f = true;
                kvU64(w, f, "id", sc.schedule_id);
                kvStr(w, f, "name", sc.name);
                kvU64(w, f, "hour", sc.hour);
                kvU64(w, f, "minute", sc.minute);
                kvU64(w, f, "endpointId", sc.endpoint_id);
                kvBool(w, f, "enabled", sc.enabled != 0U);
                w.put('}');
            }
        }
        w.text("]}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if ((method == "POST" && path == "/api/schedules") ||
        ((method == "PATCH" || method == "DELETE") && pathPrefixId(path, "/api/schedules/", "", numId))) {
        if (method == "DELETE") {
            if (!haus_hub_schedule_delete(&hub, numId)) {
                writeError(res, 404U, "schedule_not_found");
                return true;
            }
            w.text("{\"deleted\":true}");
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
        std::int64_t sid = numId, hour = 0, min = 0, ep = 0, val = 1, mask = 0x7f;
        if (method == "POST") (void)body.hasInt("id", sid);
        if (!body.hasInt("hour", hour) || !body.hasInt("minute", min) || !body.hasInt("endpointId", ep) || sid <= 0 ||
            hour < 0 || hour > 23 || min < 0 || min > 59 || ep <= 0) {
            writeError(res, 400U, "invalid_schedule");
            return true;
        }
        (void)body.hasInt("value", val);
        (void)body.hasInt("weekdaysMask", mask);
        haus_hub_schedule_t sc{};
        sc.schedule_id = static_cast<std::uint32_t>(sid);
        const char *name = body.str("name");
        copyBounded(sc.name, sizeof sc.name, name != nullptr ? name : "Schedule");
        sc.hour = static_cast<std::uint8_t>(hour);
        sc.minute = static_cast<std::uint8_t>(min);
        sc.weekdays_mask = static_cast<std::uint8_t>(mask & 0x7f);
        sc.enabled = body.flag("enabled", true) ? 1U : 0U;
        sc.endpoint_id = static_cast<std::uint32_t>(ep);
        sc.command_id = HAUS_CMD_SET_ON_OFF;
        sc.arg_i32 = static_cast<std::int32_t>(val);
        if (!haus_hub_schedule_upsert(&hub, &sc)) {
            writeError(res, 500U, "schedule_store_failed");
            return true;
        }
        w.text("{\"id\":");
        w.decimal(sc.schedule_id);
        w.text(",\"saved\":true}");
        res.status = method == "POST" ? 201U : 200U;
        res.body_len = w.finish();
        return true;
    }

    return false;
}

} // namespace haus::api_detail
