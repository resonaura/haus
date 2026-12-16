/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Canonical Haus Sync Protocol v1 endpoints for embedded Hubs (Wave 1 §8.3).
 * Wire-compatible with `@haus/core/sync` (`SyncEngine`, `parseSyncChangesResponse`,
 * `parseSyncSnapshotPage`), Desktop/Web `HubStateSync`, and Mobile `HubHomeFeed`.
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/api/snapshot.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

struct ParsedCursor {
    std::string_view stream;
    std::string_view nodeId;
    std::uint64_t epoch = 0U;
    std::uint64_t seq = 0U;
};

inline bool parseSyncCursorStr(std::string_view raw, ParsedCursor &out) {
    // Format: s1.<stream>.<nodeId>.<epoch>.<seq>
    std::array<std::string_view, 5> parts{};
    std::size_t idx = 0U, start = 0U;
    for (std::size_t i = 0U; i <= raw.size(); ++i) {
        if (i == raw.size() || raw[i] == '.') {
            if (idx >= 5U || i == start) return false;
            parts[idx++] = std::string_view(raw.data() + start, i - start);
            start = i + 1U;
        }
    }
    if (idx != 5U || parts[0] != "s1") return false;
    const auto ep = wire::integer(parts[3]);
    const auto sq = wire::integer(parts[4]);
    if (!ep.has_value() || *ep < 0 || !sq.has_value() || *sq < 0) return false;
    out = {parts[1], parts[2], static_cast<std::uint64_t>(*ep), static_cast<std::uint64_t>(*sq)};
    return true;
}

inline void writeResync(wire::Text &w, std::string_view stream, const char *nodeId, std::uint64_t epoch,
                        std::string_view reason, std::uint64_t head, haus_api_response_t &res) {
    char cur[128]{};
    formatCursor(cur, sizeof cur, stream, nodeId, epoch, head);
    w.put('{');
    bool f = true;
    kvStr(w, f, "status", "resync_required");
    kvU64(w, f, "protocol", 1U);
    kvStr(w, f, "stream", stream);
    kvStr(w, f, "nodeId", nodeId);
    kvU64(w, f, "epoch", epoch);
    kvStr(w, f, "reason", reason);
    kvU64(w, f, "head", head);
    kvStr(w, f, "cursor", cur);
    w.put('}');
    res.status = 200U;
    res.body_len = w.finish();
}

inline void handleSyncCanonical(haus_hub_t &hub, std::string_view method, std::string_view path,
                                const haus_api_request_t &req, const FlatJson &body, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    const char *nodeId = hub.auth.identity.hub_id;
    const std::uint64_t cfgHead = hub.store.next_seq > 0U ? hub.store.next_seq - 1U : 0U;
    const std::uint64_t stateEpoch = hub.boot_count > 0U ? hub.boot_count : 1U;
    const std::uint64_t histEpoch = hub.journal.epoch > 0U ? hub.journal.epoch : 1U;

    if (method == "GET" && path == "/api/sync/heads") {
        w.text("{\"protocol\":1,\"streams\":[");
        w.text("{\"stream\":\"config\",\"nodeId\":");
        json::string(w, nodeId);
        w.text(",\"epoch\":1,\"head\":");
        w.decimal(cfgHead);
        w.text("},{\"stream\":\"state\",\"nodeId\":");
        json::string(w, nodeId);
        w.text(",\"epoch\":");
        w.decimal(stateEpoch);
        w.text(",\"head\":");
        w.decimal(hub.state.home_revision);
        w.text("},{\"stream\":\"history\",\"nodeId\":");
        json::string(w, nodeId);
        w.text(",\"epoch\":");
        w.decimal(histEpoch);
        w.text(",\"head\":");
        w.decimal(hub.journal.stats.head_seq);
        w.text(",\"oldest\":");
        w.decimal(hub.journal.stats.oldest_seq);
        w.text(",\"acked\":");
        w.decimal(hub.journal.stats.acked_seq);
        w.text("}]}");
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }

    const std::string_view q = req.query != nullptr ? std::string_view(req.query) : std::string_view{};
    std::string_view stream = "history", curStr, sinceStr, limStr, kindsStr;
    (void)queryParam(q, "stream", stream);
    (void)queryParam(q, "kinds", kindsStr);
    std::uint32_t limit = 32U;
    if (queryParam(q, "limit", limStr)) {
        if (const auto v = wire::integer(limStr); v.has_value() && *v > 0 && *v <= 500)
            limit = static_cast<std::uint32_t>(*v);
    }

    if (method == "GET" && path == "/api/sync/snapshot") {
        if (stream != "config" && stream != "state" && stream != "history") {
            writeError(res, 400U, "unsupported_stream");
            return;
        }
        writeSyncSnapshot(hub, stream, kindsStr, res);
        return;
    }

    if (method == "GET" && path == "/api/sync/changes") {
        if (stream != "config" && stream != "state" && stream != "history") {
            writeError(res, 400U, "unsupported_stream");
            return;
        }
        const std::uint64_t epoch = stream == "history" ? histEpoch : (stream == "state" ? stateEpoch : 1U);
        const std::uint64_t head =
            stream == "config" ? cfgHead : (stream == "state" ? hub.state.home_revision : hub.journal.stats.head_seq);
        std::uint64_t since = 0U;
        if (queryParam(q, "cursor", curStr)) {
            ParsedCursor pc{};
            if (!parseSyncCursorStr(curStr, pc) || pc.stream != stream) {
                writeResync(w, stream, nodeId, epoch, "cursor_invalid", head, res);
                return;
            }
            if (pc.nodeId != nodeId) {
                writeResync(w, stream, nodeId, epoch, "node_changed", head, res);
                return;
            }
            if (pc.epoch != epoch) {
                writeResync(w, stream, nodeId, epoch, "epoch_changed", head, res);
                return;
            }
            if (pc.seq > head) {
                writeResync(w, stream, nodeId, epoch, "cursor_ahead", head, res);
                return;
            }
            if (stream == "config" && pc.seq < hub.store.floor_seq) {
                writeResync(w, stream, nodeId, epoch, "cursor_too_old", head, res);
                return;
            }
            since = pc.seq;
        } else if (stream == "history" && queryParam(q, "since", sinceStr)) {
            if (const auto v = wire::integer(sinceStr); v.has_value() && *v >= 0) since = static_cast<std::uint64_t>(*v);
        } else {
            writeResync(w, stream, nodeId, epoch, "cursor_missing", head, res);
            return;
        }

        w.put('{');
        bool hf = true;
        kvStr(w, hf, "status", "ok");
        kvU64(w, hf, "protocol", 1U);
        kvStr(w, hf, "stream", stream);
        kvStr(w, hf, "nodeId", nodeId);
        kvU64(w, hf, "epoch", epoch);
        w.text(",\"changes\":[");
        std::uint64_t nextSeq = head;
        bool hasMore = false;
        bool hasGap = false;
        std::uint64_t gapFrom = 0U, gapTo = 0U;

        if (stream == "state") {
            std::array<const haus_ep_state_slot_t *, HAUS_STATE_MAX_ENDPOINTS> changed{};
            std::size_t cnt = 0U;
            for (const auto &s : hub.state.slots)
                if (s.in_use != 0U && s.rev > since) changed[cnt++] = &s;
            // Insertion sort ascending by strictly increasing rev (zero libstdc++ std::sort).
            for (std::size_t i = 1U; i < cnt; ++i) {
                const auto *cur = changed[i];
                std::size_t j = i;
                while (j > 0U && changed[j - 1U]->rev > cur->rev) {
                    changed[j] = changed[j - 1U];
                    --j;
                }
                changed[j] = cur;
            }
            bool first = true;
            std::uint64_t lastEmitted = since;
            for (std::size_t i = 0U; i < cnt; ++i) {
                if (i >= limit || w.size + 280U >= w.out.size()) {
                    hasMore = true;
                    break;
                }
                const auto &s = *changed[i];
                if (s.rev <= lastEmitted) continue;
                if (!first) w.put(',');
                first = false;
                char idBuf[24];
                std::snprintf(idBuf, sizeof idBuf, "%lu", static_cast<unsigned long>(s.endpoint_id));
                w.put('{');
                bool f = true;
                kvU64(w, f, "seq", s.rev);
                kvStr(w, f, "id", idBuf);
                kvStr(w, f, "kind", "endpoint_state");
                kvStr(w, f, "op", "upsert");
                kvU64(w, f, "at", s.source_ts_ms);
                w.text(",\"value\":");
                writeEndpointStateObj(w, hub, s);
                w.put('}');
                lastEmitted = s.rev;
            }
            nextSeq = hasMore ? lastEmitted : head;
        } else if (stream == "config") {
            // Config changes: on any update since cursor, emit upserts in ascending seq order or trigger snapshot.
            if (since < head) {
                // Config journal is small on embedded targets; signal clean resync when config moved so client
                // fetches complete consistent snapshot (devices, rooms, groups, scenes, schedules, deletions).
                writeResync(w, stream, nodeId, epoch, "cursor_too_old", head, res);
                return;
            }
            nextSeq = head;
        } else if (stream == "history") {
            struct HCtx {
                wire::Text *w;
                const char *nodeId;
                std::uint64_t epoch;
                bool first;
            } hctx{&w, nodeId, epoch, true};
            std::uint64_t readNext = since;
            (void)haus_journal_read_since(
                &hub.journal, since, limit,
                [](void *c, const haus_journal_event_t *ev) -> bool {
                    auto &x = *static_cast<HCtx *>(c);
                    if (x.w->size + 200U >= x.w->out.size()) return false;
                    if (!x.first) x.w->put(',');
                    x.first = false;
                    char eid[96];
                    std::snprintf(eid, sizeof eid, "h1.%s.%lu.%lu", x.nodeId, static_cast<unsigned long>(x.epoch),
                                  static_cast<unsigned long>(ev->seq));
                    x.w->put('{');
                    bool f = true;
                    kvU64(*x.w, f, "seq", ev->seq);
                    kvStr(*x.w, f, "id", eid);
                    kvStr(*x.w, f, "kind", "state_change");
                    kvStr(*x.w, f, "op", "upsert");
                    kvU64(*x.w, f, "at", ev->mono_ms);
                    x.w->text(",\"value\":{");
                    bool vf = true;
                    kvU64(*x.w, vf, "endpointId", ev->endpoint_id);
                    kvU64(*x.w, vf, "propId", ev->prop_id);
                    kvU64(*x.w, vf, "originKind", ev->origin_kind);
                    kvI64(*x.w, vf, "value", ev->value);
                    x.w->text("}}");
                    return true;
                },
                &hctx, &hasGap, &readNext);
            nextSeq = readNext;
            hasMore = nextSeq < head;
            if (hasGap && hub.journal.stats.oldest_seq > since + 1U) {
                gapFrom = since + 1U;
                gapTo = hub.journal.stats.oldest_seq - 1U;
            } else {
                hasGap = false;
            }
        }

        char nextCur[128]{};
        formatCursor(nextCur, sizeof nextCur, stream, nodeId, epoch, nextSeq);
        w.text("],\"next\":");
        json::string(w, nextCur);
        w.text(",\"head\":");
        w.decimal(head);
        w.text(",\"hasMore\":");
        w.text(hasMore ? "true" : "false");
        if (hasGap) {
            w.text(",\"gap\":{\"fromSeq\":");
            w.decimal(gapFrom);
            w.text(",\"toSeq\":");
            w.decimal(gapTo);
            w.put('}');
        }
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }

    if (method == "POST" && path == "/api/sync/ack") {
        std::uint64_t ackSeq = 0U;
        if (const char *cursor = body.str("cursor")) {
            ParsedCursor pc{};
            if (!parseSyncCursorStr(cursor, pc) || pc.stream != "history" || pc.nodeId != nodeId ||
                pc.epoch != histEpoch) {
                writeError(res, 409U, "invalid_ack_cursor");
                return;
            }
            ackSeq = pc.seq;
        } else {
            std::int64_t rawSeq = 0;
            if (!body.hasInt("ackedSeq", rawSeq) || rawSeq < 0) {
                writeError(res, 400U, "invalid_request_payload");
                return;
            }
            ackSeq = static_cast<std::uint64_t>(rawSeq);
        }
        std::int64_t gen = hub.history_ack_gen > 0U ? static_cast<std::int64_t>(hub.history_ack_gen) : 1;
        (void)body.hasInt("generation", gen);
        if (gen <= 0) {
            writeError(res, 400U, "invalid_generation");
            return;
        }
        const char *prov = body.str("providerId");
        if (prov == nullptr || prov[0] == '\0') prov = "cluster";
        if (!haus_hub_journal_ack(&hub, ackSeq, prov, static_cast<std::uint32_t>(gen))) {
            writeError(res, 409U, "ack_rejected");
            return;
        }
        w.text("{\"accepted\":true,\"ackedSeq\":");
        w.decimal(hub.journal.stats.acked_seq);
        w.text(",\"generation\":");
        w.decimal(hub.history_ack_gen);
        w.put('}');
        res.status = 200U;
        res.body_len = w.finish();
        return;
    }
    writeError(res, 404U, "not_found");
}

} // namespace haus::api_detail
