/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Canonical `GET /api/sync/snapshot` serializer for embedded Haus Hubs (Wave 1 §8.3).
 */

#pragma once

#include "haus/api/device_caps.hpp"
#include "haus/api/router.hpp"

#include <cstdint>
#include <cstdio>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline void formatCursor(char *buf, std::size_t cap, std::string_view stream, const char *nodeId, std::uint64_t epoch,
                         std::uint64_t seq) {
    std::snprintf(buf, cap, "s1.%.*s.%s.%llu.%llu", static_cast<int>(stream.size()), stream.data(), nodeId,
                  static_cast<unsigned long long>(epoch), static_cast<unsigned long long>(seq));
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
    const haus_local_device_t *dev = nullptr;
    for (const auto &d : hub.devices.slots)
        if (d.in_use != 0U && d.device_id == s.endpoint_id) {
            dev = &d;
            break;
        }
    const bool isTypedProto =
        dev != nullptr && (isMatterDevice(dev->proto) || (dev->proto == HAUS_PROTO_HAP_IP && meta != nullptr && meta->hap_bindings != nullptr));
    const std::uint32_t caps = dev != nullptr ? effectiveCapsFor(*dev, meta) : matter::kCapOnOff;
    const bool hasOnOff = !isTypedProto || (caps & (matter::kCapOnOff | matter::kCapLock)) != 0U;
    const bool hasLevel = !isTypedProto || (caps & matter::kCapLevel) != 0U;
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
    if (hasOnOff) {
        kvBool(w, f, "on", repOn);
        kvBool(w, f, "on_off", repOn);
        kvBool(w, f, "reportedOn", repOn);
        kvBool(w, f, "desiredOn", desOn);
        kvBool(w, f, "optimistic", optOn);
    }
    if (hasLevel) {
        kvI64(w, f, "brightness", s.reported[HAUS_PROP_LEVEL]);
        kvI64(w, f, "level", s.reported[HAUS_PROP_LEVEL]);
    }
    kvBool(w, f, "available", s.available != 0U);
    writeExtraEndpointState(w, f, hub, s, meta);
    w.text("}}");
}

// Stateless pagination. Reuse the response buffer and fail closed if a writer
// changed the snapshot during a multi-page read. No client-specific server cache.
struct Page {
    std::uint32_t skip = 0, index = 0, emitted = 0, limit = 0;
    bool more = false;

    bool begin(std::string_view query, std::uint64_t head, std::uint32_t max) {
        limit = max;
        std::string_view after;
        if (!queryParam(query, "after", after)) return true;
        const auto split = wire::find(after, ".");
        if (split == wire::npos) return false;
        const auto rev = wire::integer(after.substr(0, split));
        const auto offset = wire::integer(after.substr(split + 1));
        if (!rev || *rev < 0 || static_cast<std::uint64_t>(*rev) != head ||
            !offset || *offset <= 0 || *offset > 4096) return false;
        skip = static_cast<std::uint32_t>(*offset);
        return true;
    }

    std::uint64_t selected = 0;
    bool include(const wire::Text &w, std::uint64_t seq = 0U) {
        if (selected && selected != seq) return false;
        if (index++ < skip) return false;
        if (emitted == limit || w.size + 1536U >= w.out.size()) {
            more = true;
            return false;
        }
        ++emitted;
        return true;
    }

    void finish(wire::Text &w, std::uint64_t head, haus_api_response_t &res) const {
        w.put(']');
        if (more) {
            w.text(",\"after\":\"");
            w.decimal(head);
            w.put('.');
            w.decimal(skip + emitted);
            w.put('"');
        }
        w.put('}');
        res.body_len = w.finish();
        if (!res.body_len || (skip && !emitted)) writeError(res, 409U, "snapshot_invalid");
        else res.status = 200U;
    }
};

inline void writeConfigRecords(const haus_hub_t &hub, std::string_view kindsFilter, Page &page,
                               wire::Text &w, bool &first) {
    if (kindAllowed(kindsFilter, "device")) {
        for (const auto &d : hub.devices.slots) {
            if (d.in_use == 0U) continue;
            const auto *m = haus_hub_device_meta(&hub, d.device_id);
            if (!page.include(w, m ? m->config_seq : 1U)) continue;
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
            if (page.selected) w.text(",\"op\":\"upsert\",\"at\":0");
            w.text(",\"value\":{");
            bool vf = true;
            kvStr(w, vf, "id", idBuf);
            kvStr(w, vf, "name", m != nullptr ? m->name : "Device");
            kvStr(w, vf, "protocol", protoName(d.proto));
            kvStr(w, vf, "category", deviceCategory(d, m));
            kvStr(w, vf, "roomId", m != nullptr ? m->room_id : "");
            kvBool(w, vf, "online", d.online != 0U);
            w.text(",\"endpoints\":[{\"id\":");
            json::string(w, idBuf);
            w.text(",\"name\":");
            json::string(w, m != nullptr ? m->name : "Device");
            w.text(",\"capabilities\":");
            writeDeviceCapabilities(w, d, m);
            w.text("}]}}");
        }
    }
    if (kindAllowed(kindsFilter, "room") && hub.rooms != nullptr) {
        for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_ROOMS; ++idx) {
            const auto &r = hub.rooms[idx];
            if (!r.in_use || !page.include(w, r.config_seq)) continue;
            if (!first) w.put(',');
            first = false;
            char recId[48];
            std::snprintf(recId, sizeof recId, "room:%s", r.room_id);
            w.put('{');
            bool f = true;
            kvStr(w, f, "id", recId);
            kvStr(w, f, "kind", "room");
            kvU64(w, f, "seq", r.config_seq);
            if (page.selected) w.text(",\"op\":\"upsert\",\"at\":0");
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
            if (!g.in_use || !page.include(w, g.config_seq)) continue;
            if (!first) w.put(',');
            first = false;
            char recId[48];
            std::snprintf(recId, sizeof recId, "group:%s", g.group_id);
            w.put('{');
            bool f = true;
            kvStr(w, f, "id", recId);
            kvStr(w, f, "kind", "group");
            kvU64(w, f, "seq", g.config_seq);
            if (page.selected) w.text(",\"op\":\"upsert\",\"at\":0");
            w.text(",\"value\":{");
            bool vf = true;
            kvStr(w, vf, "id", g.group_id);
            kvStr(w, vf, "name", g.name);
            w.text("}}");
        }
    }
    if (kindAllowed(kindsFilter, "scene")) {
        for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
            if (hub.automations.scene_used[i] == 0U || !page.include(w, hub.scene_meta ? hub.scene_meta[i].seq : 0U)) continue;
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
            if (page.selected) w.text(",\"op\":\"upsert\",\"at\":0");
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
            if (!sc.in_use || !page.include(w, sc.config_seq)) continue;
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
            if (page.selected) w.text(",\"op\":\"upsert\",\"at\":0");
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
}

// The index retains latest versions. Reuse the public projection, never raw store
// values or credential records. A tombstone or missing projection needs a fresh cut.
inline bool writeConfigChanges(const haus_hub_t &hub, std::string_view kinds, wire::Text &w,
                               std::uint64_t since, std::uint64_t head, std::uint32_t limit,
                               std::uint64_t &next, bool &more) {
    Page page{};
    page.limit = limit;
    bool first = true;
    next = since;
    for (;;) {
        std::uint64_t seq = 0;
        for (std::size_t i = 0; i < hub.store.index_count; ++i) {
            const auto &entry = hub.store.index[i];
            if (entry.seq <= next) continue;
            std::string_view kind;
            switch (entry.kind) {
                case HAUS_REC_ROOM: kind = "room"; break;
                case HAUS_REC_GROUP: kind = "group"; break;
                case HAUS_REC_SCENE: kind = "scene"; break;
                case HAUS_REC_SCHEDULE: kind = "schedule"; break;
                case HAUS_REC_DEVICE: kind = "device"; break;
                default: continue;
            }
            if (!kindAllowed(kinds, kind)) continue;
            if (entry.flags & 1U) return false;
            if (!seq || entry.seq < seq) seq = entry.seq;
        }
        if (!seq) { next = head; return true; }
        page.selected = seq;
        const auto before = page.emitted;
        writeConfigRecords(hub, kinds, page, w, first);
        if (page.more) { more = true; return page.emitted > 0; }
        if (before == page.emitted) return false;
        next = seq;
    }
}

inline void writeSyncSnapshot(haus_hub_t &hub, std::string_view stream, std::string_view kindsFilter,
                              haus_api_response_t &res, std::string_view query = {}, std::uint32_t limit = 500U) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    const char *nodeId = hub.auth.identity.hub_id;
    const std::uint64_t cfgHead = hub.store.next_seq > 0U ? hub.store.next_seq - 1U : 0U;
    const std::uint64_t stateEpoch = hub.boot_count > 0U ? hub.boot_count : 1U;
    const std::uint64_t histEpoch = hub.journal.epoch > 0U ? hub.journal.epoch : 1U;
    const std::uint64_t epoch = stream == "history" ? histEpoch : (stream == "state" ? stateEpoch : 1U);
    const std::uint64_t head =
        stream == "config" ? cfgHead : (stream == "state" ? hub.state.home_revision : hub.journal.stats.head_seq);
    Page page{};
    if (!page.begin(query, head, limit)) {
        writeError(res, 409U, "snapshot_changed");
        return;
    }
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
            if (s.in_use == 0U || !page.include(w)) continue;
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
        writeConfigRecords(hub, kindsFilter, page, w, first);
    } else if (stream == "history") {
        struct HCtx {
            wire::Text *w;
            const char *nodeId;
            std::uint64_t epoch;
            bool first;
            Page *page;
        } hctx{&w, nodeId, epoch, true, &page};
        (void)haus_journal_read_since(
            &hub.journal, 0U, page.skip + limit + 1U,
            [](void *c, const haus_journal_event_t *ev) -> bool {
                auto &x = *static_cast<HCtx *>(c);
                if (!x.page->include(*x.w)) return !x.page->more;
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
    page.finish(w, head, res);
}

} // namespace haus::api_detail
