/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal bounded JSON field parser and JSON response writer helpers for haus_api_handle.
 * Uses haus::json::Reader and haus::wire::Text (zero heap, no exceptions, no libstdc++).
 */

#pragma once

#include "haus/api/router.h"

#include "haus/wire/json.hpp"
#include "haus/wire/text.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

#if defined(__GNUC__) || defined(__clang__)
#define HAUS_API_NOINLINE __attribute__((noinline))
#else
#define HAUS_API_NOINLINE
#endif

/* Captures up to 16 top-level scalar fields from a bounded JSON object body. */
struct FlatJson {
    struct Entry {
        char key[32];
        char val[96];
        json::Scalar kind = json::Scalar::Null;
        bool set = false;
    };
    std::array<Entry, 16> entries{};
    std::size_t count = 0U;
    std::size_t depth = 0U;

    bool hasMembers = false, invalid = false, nested = false;
    void open(std::string_view key, bool object) {
        if (!depth && !object) invalid = true;
        if (depth == 1U) {
            if (key == "members" && !object && !hasMembers) hasMembers = true;
            else nested = true;
        }
        ++depth;
    }
    void close(bool) {
        if (depth > 0U) --depth;
    }
    void scalar(std::string_view key, json::Scalar kind, std::string_view text, bool cut) {
        if (depth > 1U) return;
        if (!depth || key.empty() || cut || count >= entries.size() || find(key) ||
            key.size() >= sizeof(Entry::key) || text.size() >= sizeof(Entry::val) ||
            key.find('\0') != key.npos || text.find('\0') != text.npos) {
            invalid = true;
            return;
        }
        auto &e = entries[count++];
        e = Entry{};
        std::memcpy(e.key, key.data(), key.size());
        if (kind == json::Scalar::True) std::memcpy(e.val, "true", 4U);
        else if (kind == json::Scalar::False) std::memcpy(e.val, "false", 5U);
        else std::memcpy(e.val, text.data(), text.size());
        e.kind = kind;
        e.set = true;
    }

    HAUS_API_NOINLINE const Entry *find(std::string_view k) const {
        for (std::size_t i = 0U; i < count; ++i)
            if (entries[i].set && std::string_view(entries[i].key) == k) return &entries[i];
        return nullptr;
    }
    HAUS_API_NOINLINE const Entry *find(const char *k) const {
        return k != nullptr ? find(std::string_view(k)) : nullptr;
    }
    HAUS_API_NOINLINE const char *str(const char *k) const {
        const auto *e = find(k);
        return (e != nullptr && e->kind == json::Scalar::String) ? e->val : nullptr;
    }
    HAUS_API_NOINLINE bool isBool(const char *k) const {
        const auto *e = find(k);
        return e && (e->kind == json::Scalar::True || e->kind == json::Scalar::False);
    }
    HAUS_API_NOINLINE bool flag(const char *k, bool def = false) const {
        const auto *e = find(k);
        if (e == nullptr) return def;
        if (e->kind == json::Scalar::True) return true;
        if (e->kind == json::Scalar::False) return false;
        return def;
    }
    HAUS_API_NOINLINE bool optionalInt(const char *k, std::int64_t &out) const {
        return !find(k) || hasInt(k, out);
    }
    HAUS_API_NOINLINE bool hasInt(const char *k, std::int64_t &out) const {
        const auto *e = find(k);
        if (e == nullptr || e->kind != json::Scalar::Number) return false;
        const auto v = wire::integer(e->val);
        if (!v.has_value()) return false;
        out = *v;
        return true;
    }
};

HAUS_API_NOINLINE inline bool parseFlatJson(const char *body, std::size_t len, FlatJson &out) {
    out = FlatJson{};
    if (body == nullptr || len == 0U) return true;
    if (len > HAUS_API_MAX_REQ_BODY) return false;
    json::Reader<8U, 96U> r{};
    const auto span = std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(body), len);
    if (r.feed(span, out) == json::Status::Malformed || r.status() == json::Status::TooDeep) return false;
    return r.finish(out) == json::Status::Done;
}

HAUS_API_NOINLINE inline void kvKey(wire::Text &w, bool &first, const char *k) {
    if (!first) w.put(',');
    first = false;
    json::string(w, k != nullptr ? std::string_view(k) : std::string_view{});
    w.put(':');
}

HAUS_API_NOINLINE inline void kvStr(wire::Text &w, bool &first, const char *k, std::string_view v) {
    kvKey(w, first, k);
    json::string(w, v);
}

HAUS_API_NOINLINE inline void kvStr(wire::Text &w, bool &first, const char *k, const char *v) {
    kvStr(w, first, k, v != nullptr ? std::string_view(v) : std::string_view{});
}

HAUS_API_NOINLINE inline void kvU64(wire::Text &w, bool &first, const char *k, std::uint64_t v) {
    kvKey(w, first, k);
    w.decimal(v);
}

HAUS_API_NOINLINE inline void kvI64(wire::Text &w, bool &first, const char *k, std::int64_t v) {
    kvKey(w, first, k);
    if (v < 0) {
        w.put('-');
        w.decimal(static_cast<std::uint64_t>(-(v + 1)) + 1U);
    } else {
        w.decimal(static_cast<std::uint64_t>(v));
    }
}

HAUS_API_NOINLINE inline void kvBool(wire::Text &w, bool &first, const char *k, bool v) {
    kvKey(w, first, k);
    w.text(v ? "true" : "false");
}

HAUS_API_NOINLINE inline void writeError(haus_api_response_t &res, std::uint16_t status, const char *code,
                                         const char *extraKey, const char *extraVal) {
    res.status = status;
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    w.put('{');
    bool f = true;
    kvStr(w, f, "error", code);
    if (extraKey != nullptr && extraKey[0] != '\0') kvStr(w, f, extraKey, extraVal);
    w.put('}');
    res.body_len = w.finish();
}

HAUS_API_NOINLINE inline void writeError(haus_api_response_t &res, std::uint16_t status, const char *code) {
    writeError(res, status, code, nullptr, nullptr);
}

HAUS_API_NOINLINE inline bool finishJson(haus_api_response_t &res, wire::Text &w, std::uint16_t status = 200U) {
    res.status = status;
    res.body_len = w.finish();
    return true;
}

HAUS_API_NOINLINE inline bool routeIs(std::string_view method, std::string_view path, const char *wantMethod,
                                      const char *wantPath) {
    return method == wantMethod && path == wantPath;
}

HAUS_API_NOINLINE inline bool parseIpv4(std::string_view s, std::uint16_t port, haus_net_addr_t &out) {
    std::uint8_t oct[4]{};
    std::size_t idx = 0U, start = 0U;
    for (std::size_t i = 0U; i <= s.size(); ++i) {
        if (i == s.size() || s[i] == '.') {
            if (idx >= 4U || i == start) return false;
            const auto v = wire::integer(std::string_view(s.data() + start, i - start));
            if (!v.has_value() || *v < 0 || *v > 255) return false;
            oct[idx++] = static_cast<std::uint8_t>(*v);
            start = i + 1U;
        }
    }
    if (idx != 4U) return false;
    out = haus_addr_ipv4(oct[0], oct[1], oct[2], oct[3], port);
    return true;
}

HAUS_API_NOINLINE inline bool parseHexBytes(std::string_view hex, std::uint8_t *out, std::size_t cap, std::size_t &outLen) {
    if ((hex.size() & 1U) != 0U || hex.size() / 2U > cap) return false;
    auto nib = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (std::size_t i = 0U; i < hex.size(); i += 2U) {
        const int hi = nib(hex[i]), lo = nib(hex[i + 1U]);
        if (hi < 0 || lo < 0) return false;
        out[i / 2U] = static_cast<std::uint8_t>((hi << 4) | lo);
    }
    outLen = hex.size() / 2U;
    return true;
}

HAUS_API_NOINLINE inline bool queryParam(std::string_view query, std::string_view key, std::string_view &outVal) {
    std::size_t i = 0U;
    while (i < query.size()) {
        std::size_t amp = i;
        while (amp < query.size() && query[amp] != '&') ++amp;
        std::size_t eq = i;
        while (eq < amp && query[eq] != '=') ++eq;
        if (eq < amp && std::string_view(query.data() + i, eq - i) == key) {
            outVal = std::string_view(query.data() + eq + 1U, amp - (eq + 1U));
            return true;
        }
        i = amp + 1U;
    }
    return false;
}

HAUS_API_NOINLINE inline haus_local_proto_t parseProtoName(std::string_view s) {
    struct Alias {
        const char *name;
        haus_local_proto_t proto;
    };
    static constexpr Alias kAliases[] = {
        {"wled", HAUS_PROTO_WLED_HTTP},       {"wled_http", HAUS_PROTO_WLED_HTTP},
        {"shelly_gen1", HAUS_PROTO_SHELLY_GEN1}, {"shelly1", HAUS_PROTO_SHELLY_GEN1},
        {"shelly_gen2", HAUS_PROTO_SHELLY_GEN2}, {"shelly2", HAUS_PROTO_SHELLY_GEN2},
        {"shelly", HAUS_PROTO_SHELLY_GEN2},   {"hap", HAUS_PROTO_HAP_IP},
        {"homekit", HAUS_PROTO_HAP_IP},       {"matter", HAUS_PROTO_MATTER_WIFI},
        {"matter_wifi", HAUS_PROTO_MATTER_WIFI}, {"matter_thread", HAUS_PROTO_MATTER_EXT_THREAD},
        {"mqtt", HAUS_PROTO_MQTT},            {"govee", HAUS_PROTO_GOVEE_LAN},
        {"tuya", HAUS_PROTO_TUYA_LAN},        {"kasa", HAUS_PROTO_TPLINK_KASA},
        {"tplink", HAUS_PROTO_TPLINK_KASA},   {"sonoff", HAUS_PROTO_SONOFF_LAN},
        {"wiz", HAUS_PROTO_WIZ_UDP},          {"yeelight", HAUS_PROTO_YEELIGHT},
        {"lifx", HAUS_PROTO_LIFX},            {"broadlink", HAUS_PROTO_BROADLINK},
        {"homewizard", HAUS_PROTO_HOMEWIZARD},{"blebox", HAUS_PROTO_BLEBOX},
        {"echonet", HAUS_PROTO_ECHONET},      {"echonetlite", HAUS_PROTO_ECHONET},
        {"xiaomi", HAUS_PROTO_XIAOMI_MIOT},   {"xiaomi_miio", HAUS_PROTO_XIAOMI_MIOT},
        {"xiaomi_miot", HAUS_PROTO_XIAOMI_MIOT},
        {"esphome", HAUS_PROTO_ESPHOME},      {"foxyir", HAUS_PROTO_ESPHOME},
    };
    for (const auto &a : kAliases)
        if (s == a.name) return a.proto;
    return HAUS_PROTO_NONE;
}

HAUS_API_NOINLINE inline const char *protoName(std::uint8_t p) {
    switch (static_cast<haus_local_proto_t>(p)) {
    case HAUS_PROTO_WLED_HTTP: return "wled";
    case HAUS_PROTO_SHELLY_GEN1: return "shelly_gen1";
    case HAUS_PROTO_SHELLY_GEN2: return "shelly_gen2";
    case HAUS_PROTO_HAP_IP: return "hap";
    case HAUS_PROTO_MATTER_WIFI: return "matter";
    case HAUS_PROTO_MATTER_EXT_THREAD: return "matter_thread";
    case HAUS_PROTO_MQTT: return "mqtt";
    case HAUS_PROTO_GOVEE_LAN: return "govee";
    case HAUS_PROTO_TUYA_LAN: return "tuya";
    case HAUS_PROTO_TPLINK_KASA: return "kasa";
    case HAUS_PROTO_SONOFF_LAN: return "sonoff";
    case HAUS_PROTO_WIZ_UDP: return "wiz";
    case HAUS_PROTO_YEELIGHT: return "yeelight";
    case HAUS_PROTO_LIFX: return "lifx";
    case HAUS_PROTO_BROADLINK: return "broadlink";
    case HAUS_PROTO_HOMEWIZARD: return "homewizard";
    case HAUS_PROTO_BLEBOX: return "blebox";
    case HAUS_PROTO_ECHONET: return "echonetlite";
    case HAUS_PROTO_XIAOMI_MIOT: return "xiaomi";
    case HAUS_PROTO_ESPHOME: return "esphome";
    default: return "unknown";
    }
}

HAUS_API_NOINLINE inline std::uint16_t defaultPortForProto(haus_local_proto_t p) {
    switch (p) {
    case HAUS_PROTO_GOVEE_LAN: return 4003U;
    case HAUS_PROTO_TUYA_LAN: return 6668U;
    case HAUS_PROTO_TPLINK_KASA: return 9999U;
    case HAUS_PROTO_SONOFF_LAN: return 8081U;
    case HAUS_PROTO_WIZ_UDP: return 38899U;
    case HAUS_PROTO_YEELIGHT: return 55443U;
    case HAUS_PROTO_LIFX: return 56700U;
    case HAUS_PROTO_ECHONET: return 3610U;
    case HAUS_PROTO_XIAOMI_MIOT: return 54321U;
    case HAUS_PROTO_ESPHOME: return 6053U;
    default: return 80U;
    }
}

HAUS_API_NOINLINE inline bool pathPrefixId(std::string_view path, std::string_view prefix, std::string_view suffix, std::uint32_t &outId) {
    if (path.size() <= prefix.size() + suffix.size()) return false;
    if (std::string_view(path.data(), prefix.size()) != prefix) return false;
    if (!suffix.empty() && std::string_view(path.data() + path.size() - suffix.size(), suffix.size()) != suffix)
        return false;
    const std::string_view mid(path.data() + prefix.size(), path.size() - prefix.size() - suffix.size());
    const auto v = wire::integer(mid);
    if (!v.has_value() || *v <= 0 || *v > UINT32_MAX) return false;
    outId = static_cast<std::uint32_t>(*v);
    return true;
}

HAUS_API_NOINLINE inline void finishRegistryMutation(wire::Text &w, const haus_hub_t &hub) {
    w.text(R"(,"configRevision":")");
    w.decimal(hub.store.next_seq ? hub.store.next_seq - 1U : 0U);
    w.text("\"}");
}

HAUS_API_NOINLINE inline bool handleRoomsAndDiag(haus_hub_t &hub, std::string_view method, std::string_view path,
                                                 const FlatJson &body, haus_api_response_t &res) {
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (routeIs(method, path, "GET", "/api/rooms")) {
        w.text("{\"rooms\":[");
        bool first = true;
        if (hub.rooms != nullptr) {
            for (std::size_t idx = 0U; idx < HAUS_HUB_MAX_ROOMS; ++idx) {
                const auto &r = hub.rooms[idx];
                if (!r.in_use) continue;
                if (!first) w.put(',');
                first = false;
                w.put('{');
                bool f = true;
                kvStr(w, f, "id", r.room_id);
                kvStr(w, f, "name", r.name);
                w.put('}');
            }
        }
        w.text("]}");
        return finishJson(res, w);
    }
    if (routeIs(method, path, "POST", "/api/rooms")) {
        const char *rid = body.str("id"), *name = body.str("name");
        if (!rid || !name || std::strlen(rid) >= HAUS_HUB_ROOM_ID_MAX || !haus_hub_room_upsert(&hub, rid, name)) {
            writeError(res, 400U, "invalid_room");
            return true;
        }
        w.text("{\"saved\":true,\"id\":");
        json::string(w, rid);
        finishRegistryMutation(w, hub);
        return finishJson(res, w, 201U);
    }
    if (routeIs(method, path, "GET", "/api/diagnostics")) {
        w.text("{\"total\":");
        w.decimal(hub.diag.total_logged);
        w.text(",\"entries\":[");
        bool first = true;
        for (std::uint32_t i = 0U; i < hub.diag.count && i < 16U; ++i) {
            haus_diag_entry_t e{};
            if (!haus_diag_get_oldest(&hub.diag, i, &e)) break;
            if (!first) w.put(',');
            first = false;
            w.put('{');
            bool f = true;
            kvU64(w, f, "monoMs", e.mono_ms);
            kvU64(w, f, "subsystem", e.subsystem);
            kvU64(w, f, "code", e.code);
            kvI64(w, f, "detail", e.detail);
            w.put('}');
        }
        w.text("]}");
        return finishJson(res, w);
    }
    return false;
}

} // namespace haus::api_detail
