/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Canonical `GET /api/sync/snapshot` serializer for embedded Haus Hubs (Wave 1 §8.3).
 */

#pragma once

#include "haus/api/router.hpp"

#include <cstdint>
#include <cstdio>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline void formatCursor(char *buf, std::size_t cap, std::string_view stream, const char *nodeId, std::uint64_t epoch,
                         std::uint64_t seq) {
    std::snprintf(buf, cap, "s1.%.*s.%s.%lu.%lu", static_cast<int>(stream.size()), stream.data(), nodeId,
                  static_cast<unsigned long>(epoch), static_cast<unsigned long>(seq));
}

inline bool kindAllowed(std::string_view filter, std::string_view kind) {
    if (filter.empty()) return true;
    std::size_t i = 0U;
    while (i < filter.size()) {
        std::size_t comma = i;
        while (comma < filter.size() && filter[comma] != ',') ++comma;
        if (std::string_view(filter.data() + i, comma - i) == kind) return true;
        i = comma + 1U;
    }
    return false;
}

inline void writeEndpointStateObj(wire::Text &w, const haus_hub_t &hub, const haus_ep_state_slot_t &s) {
    const auto *meta = haus_hub_device_meta(&hub, s.endpoint_id);
    const bool repOn = s.reported[HAUS_PROP_ON_OFF] != 0;
    const bool optOn = meta != nullptr && (meta->optimistic_mask & (1U << HAUS_PROP_ON_OFF)) != 0U;
    const bool desOn = meta != nullptr && (meta->desired_mask & (1U << HAUS_PROP_ON_OFF)) != 0U
                           ? (s.desired[HAUS_PROP_ON_OFF] != 0)
                           : repOn;
    w.text("{\"endpointId\":\"");
    w.decimal(s.endpoint_id);
    w.text("\",\"rev\":");
    w.decimal(s.rev);
    w.text(",\"state\":{");
    bool f = true;
    kvBool(w, f, "on", repOn);
    kvBool(w, f, "reportedOn", repOn);
    kvBool(w, f, "desiredOn", desOn);
    kvBool(w, f, "optimistic", optOn);
    kvI64(w, f, "level", s.reported[HAUS_PROP_LEVEL]);
    kvBool(w, f, "available", s.available != 0U);
    w.text("}}");
}

inline void writeSyncSnapshot(haus_hub_t &hub, std::string_view stream, std::string_view kindsFilter,
                              haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    const char *nodeId = hub.auth.identity.hub_id;
    const std::uint64_t cfgHead = hub.store.next_seq > 0U ? hub.store.next_seq - 1U : 0U;
    const std::uint64_t stateEpoch = hub.boot_count > 0U ? hub.boot_count : 1U;
    const std::uint64_t histEpoch = hub.journal.epoch > 0U ? hub.journal.epoch : 1U;
    const std::uint64_t epoch = stream == "history" ? histEpoch : (stream == "state" ? stateEpoch : 1U);
    const std::uint64_t head =
        stream == "config" ? cfgHead : (stream == "state" ? hub.state.home_revision : hub.journal.stats.head_seq);
    char cur[128]{};
    formatCursor(cur, sizeof cur, stream, nodeId, epoch, head);

    w.put('{');
    bool hf = true;
    kvStr(w, hf, "status", "ok");
    kvU64(w, hf, "protocol", 1U);
    kvStr(w, hf, "stream", stream);
    kvStr(w, hf, "nodeId", nodeId);
    kvU64(w, hf, "epoch", epoch);
    kvStr(w, hf, "cursor", cur);
    w.text(",\"records\":[");
    bool first = true;

    if (stream == "state") {
        for (const auto &s : hub.state.slots) {
            if (s.in_use == 0U || w.size + 256U >= w.out.size()) continue;
            if (!first) w.put(',');
            first = false;
            char idBuf[24];
            std::snprintf(idBuf, sizeof idBuf, "%lu", static_cast<unsigned long>(s.endpoint_id));
            w.put('{');
            bool f = true;
            kvStr(w, f, "id", idBuf);
            kvStr(w, f, "kind", "endpoint_state");
            kvU64(w, f, "seq", s.rev);
            w.text(",\"value\":");
            writeEndpointStateObj(w, hub, s);
            w.put('}');
        }
    } else if (stream == "config") {
        if (kindAllowed(kindsFilter, "device")) {
            for (const auto &d : hub.devices.slots) {
                if (d.in_use == 0U || w.size + 320U >= w.out.size()) continue;
                const auto *m = haus_hub_device_meta(&hub, d.device_id);
                if (!first) w.put(',');
                first = false;
                char idBuf[24], recId[32];
                std::snprintf(idBuf, sizeof idBuf, "%lu", static_cast<unsigned long>(d.device_id));
                std::snprintf(recId, sizeof recId, "device:%s", idBuf);
                w.put('{');
                bool f = true;
                kvStr(w, f, "id", recId);
                kvStr(w, f, "kind", "device");
                kvU64(w, f, "seq", m != nullptr ? m->config_seq : 1U);
                w.text(",\"value\":{");
                bool vf = true;
                kvStr(w, vf, "id", idBuf);
                kvStr(w, vf, "name", m != nullptr ? m->name : "Device");
                kvStr(w, vf, "protocol", protoName(d.proto));
                kvStr(w, vf, "roomId", m != nullptr ? m->room_id : "");
                kvBool(w, vf, "online", d.online != 0U);
                w.text(",\"endpoints\":[{\"id\":");
                json::string(w, idBuf);
                w.text(",\"name\":");
                json::string(w, m != nullptr ? m->name : "Device");
                w.text(",\"capabilities\":[\"on_off\"]}]}}");
            }
        }
        if (kindAllowed(kindsFilter, "room") && hub.rooms != nullptr) {
            for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_ROOMS; ++idx) {
                const auto &r = hub.rooms[idx];
                if (!r.in_use || w.size + 160U >= w.out.size()) continue;
                if (!first) w.put(',');
                first = false;
                char recId[48];
                std::snprintf(recId, sizeof recId, "room:%s", r.room_id);
                w.put('{');
                bool f = true;
                kvStr(w, f, "id", recId);
                kvStr(w, f, "kind", "room");
                kvU64(w, f, "seq", r.config_seq);
                w.text(",\"value\":{");
                bool vf = true;
                kvStr(w, vf, "id", r.room_id);
                kvStr(w, vf, "name", r.name);
                w.text("}}");
            }
        }
        if (kindAllowed(kindsFilter, "group") && hub.groups != nullptr) {
            for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_GROUPS; ++idx) {
                const auto &g = hub.groups[idx];
                if (!g.in_use || w.size + 180U >= w.out.size()) continue;
                if (!first) w.put(',');
                first = false;
                char recId[48];
                std::snprintf(recId, sizeof recId, "group:%s", g.group_id);
                w.put('{');
                bool f = true;
                kvStr(w, f, "id", recId);
                kvStr(w, f, "kind", "group");
                kvU64(w, f, "seq", g.config_seq);
                w.text(",\"value\":{");
                bool vf = true;
                kvStr(w, vf, "id", g.group_id);
                kvStr(w, vf, "name", g.name);
                w.text("}}");
            }
        }
        if (kindAllowed(kindsFilter, "scene")) {
            for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
                if (hub.automations.scene_used[i] == 0U || w.size + 180U >= w.out.size()) continue;
                const auto &sc = hub.automations.scenes[i];
                if (!first) w.put(',');
                first = false;
                char idBuf[16], recId[48];
                std::snprintf(idBuf, sizeof idBuf, "%lu", static_cast<unsigned long>(sc.scene_id));
                std::snprintf(recId, sizeof recId, "scene:%s", idBuf);
                w.put('{');
                bool f = true;
                kvStr(w, f, "id", recId);
                kvStr(w, f, "kind", "scene");
                kvU64(w, f, "seq", hub.scene_meta != nullptr ? hub.scene_meta[i].seq : 0U);
                w.text(",\"value\":{");
                bool vf = true;
                kvStr(w, vf, "id", idBuf);
                kvStr(w, vf, "name",
                      (hub.scene_meta != nullptr && hub.scene_meta[i].name[0] != '\0') ? hub.scene_meta[i].name : idBuf);
                w.text("}}");
            }
        }
        if (kindAllowed(kindsFilter, "schedule") && hub.schedules != nullptr) {
            for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_SCHEDULES; ++idx) {
                const auto &sc = hub.schedules[idx];
                if (!sc.in_use || w.size + 180U >= w.out.size()) continue;
                if (!first) w.put(',');
                first = false;
                char idBuf[16], recId[48];
                std::snprintf(idBuf, sizeof idBuf, "%lu", static_cast<unsigned long>(sc.schedule_id));
                std::snprintf(recId, sizeof recId, "schedule:%s", idBuf);
                w.put('{');
                bool f = true;
                kvStr(w, f, "id", recId);
                kvStr(w, f, "kind", "schedule");
                kvU64(w, f, "seq", sc.config_seq);
                w.text(",\"value\":{");
                bool vf = true;
                kvStr(w, vf, "id", idBuf);
                kvStr(w, vf, "name", sc.name[0] != '\0' ? sc.name : idBuf);
                kvU64(w, vf, "hour", sc.hour);
                kvU64(w, vf, "minute", sc.minute);
                kvBool(w, vf, "enabled", sc.enabled != 0U);
                w.text("}}");
            }
        }
    } else if (stream == "history") {
        struct HCtx {
            wire::Text *w;
            const char *nodeId;
            std::uint64_t epoch;
            bool first;
        } hctx{&w, nodeId, epoch, true};
        (void)haus_journal_read_since(
            &hub.journal, 0U, 32U,
            [](void *c, const haus_journal_event_t *ev) -> bool {
                auto &x = *static_cast<HCtx *>(c);
                if (x.w->size + 180U >= x.w->out.size()) return false;
                if (!x.first) x.w->put(',');
                x.first = false;
                char eid[96];
                std::snprintf(eid, sizeof eid, "h1.%s.%lu.%lu", x.nodeId, static_cast<unsigned long>(x.epoch),
                              static_cast<unsigned long>(ev->seq));
                x.w->put('{');
                bool f = true;
                kvStr(*x.w, f, "id", eid);
                kvStr(*x.w, f, "kind", "state_change");
                kvU64(*x.w, f, "seq", ev->seq);
                x.w->text(",\"value\":{");
                bool vf = true;
                kvU64(*x.w, vf, "endpointId", ev->endpoint_id);
                kvU64(*x.w, vf, "propId", ev->prop_id);
                kvU64(*x.w, vf, "originKind", ev->origin_kind);
                kvI64(*x.w, vf, "value", ev->value);
                x.w->text("}}");
                return true;
            },
            &hctx, nullptr, nullptr);
    }
    w.text("]}");
    res.status = 200U;
    res.body_len = w.finish();
}

} // namespace haus::api_detail
