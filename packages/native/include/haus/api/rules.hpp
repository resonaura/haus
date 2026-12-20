/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/api/graph.hpp"
#include "haus/api/policy.hpp"
#include "haus/api/snapshot.hpp"
#include "haus/runtime/rules.hpp"

#include <array>

namespace haus::api_detail {

// Only expose flat fields which can round-trip without changing rule semantics.
// E.g. a single state trigger can include a "from" filter or target a level.
inline bool editableRule(const haus_auto_engine_t &engine, const haus_rule_slot_t &r) {
    if (r.cond_count || r.mode != HAUS_MODE_SINGLE || r.trigger_count != 1U || r.step_count != 1U) return false;
    const auto &trigger = engine.trig_pool[r.trig_off];
    if (trigger.kind != HAUS_TRIG_STATE || trigger.u.state.property_id != HAUS_PROP_ON_OFF ||
        trigger.u.state.flags != HAUS_TRIG_FLAG_MATCH_TO || !trigger.u.state.endpoint_id ||
        trigger.u.state.to_value < 0 || trigger.u.state.to_value > 1) return false;
    const auto &step = engine.step_pool[r.step_off];
    if (step.kind == HAUS_STEP_SCENE) return step.u.scene_id != 0U;
    return step.kind == HAUS_STEP_DEVICE_CMD && step.u.cmd.endpoint_id &&
           step.u.cmd.command_id == HAUS_CMD_SET_ON_OFF && step.u.cmd.idempotent == 1U &&
           step.u.cmd.arg_i32 >= 0 && step.u.cmd.arg_i32 <= 1;
}

HAUS_API_NOINLINE inline bool handleRules(haus_hub_t &hub, std::string_view method, std::string_view path,
                                          const FlatJson &body, haus_api_response_t &res, Page &page,
                                          std::uint64_t configHead, wire::Text &w) {
    constexpr std::string_view base = "/api/automations";
    if (method == "GET" && path == "/api/automations/history") {
        w.text(R"({"history":[)");
        bool first = true;
        for (std::uint32_t i = 0; i < hub.automations.history_count; ++i) {
            haus_history_record_t rec{};
            if (!haus_auto_history_latest(&hub.automations, i, &rec)) break;
            if (w.size + 320U >= w.out.size()) break;
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvU64(w, f, "runId", rec.run_id);
            kvU64(w, f, "ruleId", rec.rule_id);
            kvStr(w, f, "triggerKind", triggerKindName(rec.trigger_kind));
            kvStr(w, f, "status", runStatusName(rec.status));
            kvU64(w, f, "stepsExecuted", rec.steps_executed);
            kvU64(w, f, "commandsSent", rec.commands_sent);
            kvU64(w, f, "commandsDeduped", rec.commands_deduped);
            kvU64(w, f, "startedMs", rec.started_mono_ms);
            kvU64(w, f, "finishedMs", rec.finished_mono_ms);
            w.put('}');
        }
        w.text("]}");
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "POST" && path == "/api/automations/events") {
        std::int64_t evType = 0, epId = 0;
        if (const char *evStr = body.str("eventType")) {
            std::string_view sv(evStr);
            if (startsWith(sv, "event:")) sv = sv.substr(6U);
            const auto parsed = wire::integer(sv);
            if (!parsed || *parsed <= 0 || *parsed > UINT32_MAX) {
                writeError(res, 400U, "invalid_event");
                return true;
            }
            evType = *parsed;
        } else if (!body.hasInt("eventTypeId", evType) || evType <= 0 || evType > UINT32_MAX) {
            writeError(res, 400U, "invalid_event");
            return true;
        }
        if (body.find("endpointId") && (!body.hasInt("endpointId", epId) || epId < 0 || epId > UINT32_MAX)) {
            writeError(res, 400U, "invalid_event");
            return true;
        }
        const std::uint32_t fired = haus_auto_dispatch_event(
            &hub.automations, static_cast<std::uint32_t>(evType), static_cast<std::uint32_t>(epId),
            ++hub.next_trigger_seq);
        hub.event_stats.triggers_fired += fired;
        if (fired > 0U && hub.on_live)
            hub.on_live(hub.live_ctx, HAUS_LIVE_AUTOMATION_RUN, static_cast<std::uint32_t>(epId), "event");
        w.text("{\"triggered\":");
        w.decimal(fired);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if (method == "GET" && path == base) {
        w.text(R"({"automations":[)");
        bool first = true;
        auto emit = [&](const haus_rule_slot_t &r, const char *alias, std::uint64_t seq,
                        std::span<const std::uint8_t> raw) {
            if (!page.include(w)) return;
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            if (alias) kvStr(w, f, "id", alias);
            else kvU64(w, f, "id", r.rule_id);
            haus_hub_scene_meta_t label{};
            label.seq = seq;
            if (seq && hub_detail::recordLabel(hub, r.rule_id, label, nullptr, "rule-name:"))
                kvStr(w, f, "name", label.name);
            kvBool(w, f, "enabled", r.enabled != 0U);
            kvU64(w, f, "triggers", r.trigger_count);
            kvU64(w, f, "steps", r.step_count);
            if (!editableGraph(hub.automations, r)) {
                kvBool(w, f, "readOnly", true);
                w.put('}');
                return;
            }
            if (editableRule(hub.automations, r)) {
                if (r.trigger_count == 1U && hub.automations.trig_pool[r.trig_off].kind == HAUS_TRIG_STATE) {
                    const auto &trig = hub.automations.trig_pool[r.trig_off].u.state;
                    kvU64(w, f, "triggerEndpointId", trig.endpoint_id);
                    kvI64(w, f, "triggerTo", trig.to_value);
                }
                if (r.step_count == 1U && hub.automations.step_pool[r.step_off].kind == HAUS_STEP_SCENE)
                    kvU64(w, f, "sceneId", hub.automations.step_pool[r.step_off].u.scene_id);
                else if (r.step_count == 1U && hub.automations.step_pool[r.step_off].kind == HAUS_STEP_DEVICE_CMD) {
                    const auto &cmd = hub.automations.step_pool[r.step_off].u.cmd;
                    kvU64(w, f, "actionEndpointId", cmd.endpoint_id);
                    kvI64(w, f, "actionValue", cmd.arg_i32);
                }
            }
            if (!raw.empty()) {
                emitGraph(w, raw);
            } else {
                std::array<std::uint8_t, hub_codec::kMaxRuleEncoded> buf{};
                const std::size_t n = encodeSlotGraph(hub.automations, r, buf);
                if (n > 0U) emitGraph(w, std::span(buf).first(n));
            }
            w.put('}');
        };
        if (!hub.store.mounted) {
            for (const auto &r : hub.automations.rules)
                if (r.in_use && !(r.rule_id & hub_detail::kScheduleRuleBit)) emit(r, nullptr, 0U, {});
        } else {
            // One authenticated scan per page. Never expose a compact ID as a missing alias.
            struct Context { haus_hub_t &hub; decltype(emit) &write; Page &page; bool valid; } ctx{hub, emit, page, true};
            const auto status = haus_domain_scan(&hub.store, HAUS_REC_AUTOMATION,
                [](void *arg, haus_record_kind_t, const char *key, uint64_t seq, bool, const uint8_t *v, size_t n) {
                    auto &c = *static_cast<Context *>(arg);
                    const auto id = n >= 12U ? wire::get32(std::span(v, n), 4U) : 0U;
                    for (const auto &r : c.hub.automations.rules) {
                        if (!r.in_use || r.rule_id != id) continue;
                        c.write(r, std::strncmp(key, "ext:", 4U) == 0 ? key + 4U : nullptr, seq, {v, n});
                        return !c.page.more;
                    }
                    c.valid = false;
                    return false;
                }, &ctx);
            if (!ctx.valid || status != HAUS_STORE_OK) {
                writeError(res, 503U, "automation_unavailable");
                return true;
            }
        }
        page.finish(w, configHead, res);
        return true;
    }
    constexpr std::string_view prefix = "/api/automations/";
    if (method == "POST" && path.size() > prefix.size() + 7U && startsWith(path, prefix) && endsWith(path, "/cancel")) {
        std::string_view alias = path.substr(prefix.size(), path.size() - prefix.size() - 7U);
        std::int64_t rid = 0;
        if (!alias.empty() && alias.find_first_not_of("0123456789") == alias.npos) {
            const auto parsed = wire::integer(alias);
            rid = parsed && alias.front() != '0' ? *parsed : -1;
        }
        hub_detail::RuleKey address;
        if (alias.empty() || rid < 0 || rid > UINT32_MAX || (rid & hub_detail::kScheduleRuleBit) ||
            !address.resolve(hub, static_cast<std::uint32_t>(rid), alias)) {
            writeError(res, 400U, "invalid_automation_id");
            return true;
        }
        bool exists = false;
        for (const auto &r : hub.automations.rules)
            if (r.in_use && r.rule_id == address.id) { exists = true; break; }
        if (!exists) {
            writeError(res, 404U, "automation_not_found");
            return true;
        }
        const std::uint32_t cancelled = haus_auto_cancel_rule(&hub.automations, address.id);
        w.text("{\"id\":");
        if (address.external()) json::string(w, address.key + 4U);
        else w.decimal(address.id);
        w.text(",\"cancelled\":");
        w.decimal(cancelled);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return true;
    }
    if ((method == "POST" && path == base) ||
        ((method == "PATCH" || method == "DELETE") && startsWith(path, prefix))) {
        std::int64_t rid = 0, trigEp = 0, toVal = 1, actEp = 0, actVal = 1, scene = 0;
        std::string_view alias;
        if (method != "POST") alias = path.substr(prefix.size());
        else if (const char *id = body.str("id")) alias = id;
        else (void)body.hasInt("id", rid);
        if (!alias.empty() && alias.find_first_not_of("0123456789") == alias.npos) {
            const auto parsed = wire::integer(alias);
            rid = parsed && alias.front() != '0' ? *parsed : -1;
        }
        hub_detail::RuleKey address;
        if (rid < 0 || rid > UINT32_MAX || (rid & hub_detail::kScheduleRuleBit) ||
            !address.resolve(hub, static_cast<std::uint32_t>(rid), alias)) {
            writeError(res, 400U, "invalid_automation_id");
            return true;
        }
        if (method == "DELETE") {
            if (!hub_detail::removeRule(hub, address)) {
                writeError(res, 404U, "automation_not_found");
                return true;
            }
            w.text(R"({"deleted":true})");
            res.status = 200U;
            res.body_len = w.finish();
            return true;
        }
        if (method == "PATCH") {
            bool found = hub.store.mounted && address.seq != 0U;
            if (!hub.store.mounted) {
                for (const auto &r : hub.automations.rules)
                    if (r.in_use && r.rule_id == address.id) { found = true; break; }
            }
            if (!found) {
                writeError(res, 404U, "automation_not_found");
                return true;
            }
        }
        const bool isGraph = body.find("g0");
        for (const auto &r : hub.automations.rules) {
            if (r.in_use && r.rule_id == address.id &&
                !(isGraph ? editableGraph(hub.automations, r) : editableRule(hub.automations, r))) {
                writeError(res, 409U, "automation_read_only");
                return true;
            }
        }
        const auto *name = body.str("name");
        haus_rule_t rule{};
        if (isGraph) {
            bool unknown = false;
            for (std::size_t i = 0; i < body.count; ++i) {
                const std::string_view k(body.entries[i].key);
                if (k != "id" && k != "name" && k != "enabled" && !graphKey(k)) unknown = true;
            }
            if (unknown || (body.find("name") && (!name || !*name || std::strlen(name) >= HAUS_HUB_NAME_MAX)) ||
                (body.find("enabled") && !body.isBool("enabled")) || !decodeGraph(body, rule)) {
                writeError(res, 400U, "invalid_automation");
                return true;
            }
            rule.rule_id = address.id;
        } else {
            const bool sceneStep = body.find("sceneId");
            bool unknown = false;
            for (std::size_t i = 0; i < body.count; ++i) {
                const std::string_view k(body.entries[i].key);
                if (k != "id" && k != "name" && k != "enabled" && k != "triggerEndpointId" && k != "triggerTo" &&
                    k != "actionEndpointId" && k != "actionValue" && k != "sceneId") unknown = true;
            }
            if (unknown || (body.find("name") && (!name || !*name || std::strlen(name) >= HAUS_HUB_NAME_MAX)) ||
                (body.find("enabled") && !body.isBool("enabled")) ||
                (body.find("triggerTo") && (!body.hasInt("triggerTo", toVal) || toVal < 0 || toVal > 1)) ||
                (body.find("actionValue") && (!body.hasInt("actionValue", actVal) || actVal < 0 || actVal > 1)) ||
                !body.hasInt("triggerEndpointId", trigEp) || trigEp <= 0 || trigEp > UINT32_MAX ||
                (sceneStep ? (!body.hasInt("sceneId", scene) || scene <= 0 || scene > UINT32_MAX ||
                              body.find("actionEndpointId") || body.find("actionValue"))
                           : (!body.hasInt("actionEndpointId", actEp) || actEp <= 0 || actEp > UINT32_MAX))) {
                writeError(res, 400U, "invalid_automation");
                return true;
            }
            rule.rule_id = address.id;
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
        }
        if (!hub_detail::saveRule(hub, rule, address)) {
            writeError(res, 500U, "automation_store_failed");
            return true;
        }
        w.text("{\"id\":");
        haus_hub_scene_meta_t label{};
        label.seq = address.seq;
        if (name && !hub_detail::recordLabel(hub, rule.rule_id, label, name, "rule-name:")) {
            writeError(res, 500U, "automation_saved_label_failed");
            return true;
        }
        if (address.external()) json::string(w, address.key + 4U);
        else w.decimal(rule.rule_id);
        w.text(",\"saved\":true}");
        res.status = method == "POST" ? 201U : 200U;
        res.body_len = w.finish();
        return true;
    }

    return false;
}
} // namespace haus::api_detail
