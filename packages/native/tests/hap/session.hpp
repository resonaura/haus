/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The test accessory's session requests: the database, characteristic reads and writes with
 * notifications, and an admin's pairing management. Request bodies are scanned here without the
 * core's JSON reader, and kept as sent so a test can see what a client put on the wire.
 */

#pragma once

#include "accessory.hpp"

namespace hapt {

/** One object of a write: its ids, and its value (JSON text) or notification switch. */
struct PutItem {
    std::uint64_t aid = 0U, iid = 0U;
    std::optional<std::string> value;
    std::optional<bool> ev;
};

/** A JSON token from `pos`: a string with its escapes as written, or a bare word. */
inline std::string token(const std::string &s, std::size_t &pos) {
    const std::size_t start = pos;
    if (pos < s.size() && s[pos] == '"') {
        for (++pos; pos < s.size() && s[pos] != '"'; ++pos)
            if (s[pos] == '\\') ++pos;
        ++pos;
    } else {
        while (pos < s.size() && s[pos] != ',' && s[pos] != '}' && s[pos] != ']') ++pos;
    }
    return s.substr(start, pos - start);
}

/** The objects of {"characteristics":[...]}, as this accessory's clients write them (no spaces). */
inline std::vector<PutItem> putItems(const std::string &s) {
    std::vector<PutItem> items;
    std::size_t pos = s.find('[');
    while (pos != std::string::npos && (pos = s.find('{', pos)) != std::string::npos) {
        PutItem item;
        ++pos;
        while (pos < s.size() && s[pos] != '}') {
            if (s[pos] == ',') ++pos;
            const std::string key = token(s, pos);
            need(pos < s.size() && s[pos] == ':', "write body");
            ++pos;
            const std::string v = token(s, pos);
            if (key == "\"aid\"") item.aid = std::strtoull(v.c_str(), nullptr, 10);
            else if (key == "\"iid\"") item.iid = std::strtoull(v.c_str(), nullptr, 10);
            else if (key == "\"value\"") item.value = v;
            else if (key == "\"ev\"") item.ev = v == "true";
        }
        items.push_back(item);
    }
    return items;
}

inline std::string item(std::uint64_t aid, std::uint64_t iid, const std::string &rest) {
    return "{\"aid\":" + std::to_string(aid) + ",\"iid\":" + std::to_string(iid) + rest + "}";
}

inline std::string Accessory::database() const {
    std::string out = "{\"accessories\":[";
    for (std::size_t a = 1U; a <= opt.bridged; ++a) {
        if (a > 1U) out += ',';
        out += "{\"aid\":" + std::to_string(a) + ",\"services\":[";
        out += "{\"iid\":1,\"type\":\"0000003E-0000-1000-8000-0026BB765291\",\"characteristics\":["
               "{\"iid\":2,\"type\":\"23\",\"perms\":[\"pr\"],\"format\":\"string\",\"value\":\"Lamp " +
               std::to_string(a) + "\",\"maxLen\":64}]},";
        out += "{\"iid\":9,\"type\":\"43\",\"primary\":true,\"characteristics\":["
               "{\"iid\":10,\"type\":\"25\",\"perms\":[\"pr\",\"pw\",\"ev\"],\"format\":\"bool\",\"value\":false},"
               "{\"iid\":11,\"type\":\"8\",\"perms\":[\"pr\",\"pw\",\"ev\"],\"format\":\"int\",\"value\":50,"
               "\"minValue\":0,\"maxValue\":100,\"unit\":\"percentage\",\"valid-values\":[0,50,100]},"
               "{\"iid\":12,\"type\":\"23\",\"perms\":[\"pr\"],\"format\":\"string\",\"value\":\"Lamp\"}]}";
        if (a == 1U && opt.includeCamera) // a camera's stream management, which no table here should hold
            out += ",{\"iid\":20,\"type\":\"110\",\"characteristics\":["
                   "{\"iid\":21,\"type\":\"114\",\"perms\":[\"pr\"],\"format\":\"tlv8\",\"value\":\"AQ==\"}]}";
        out += "]}";
    }
    return out + "]}";
}

inline std::string Accessory::readAnswer(const std::string &query, bool &partial) const {
    std::vector<std::pair<std::uint64_t, std::uint64_t>> ids;
    for (std::size_t pos = 0U; pos < query.size();) {
        const std::size_t dot = query.find('.', pos), comma = query.find(',', pos);
        need(dot != std::string::npos, "read query");
        ids.emplace_back(std::strtoull(query.c_str() + pos, nullptr, 10),
                         std::strtoull(query.c_str() + dot + 1U, nullptr, 10));
        pos = comma == std::string::npos ? query.size() : comma + 1U;
    }
    partial = false;
    for (const auto &id : ids) partial = partial || !values.contains(id);
    std::string out = "{\"characteristics\":[";
    for (std::size_t i = 0; i < ids.size(); ++i) {
        if (i > 0U) out += ',';
        const auto it = values.find(ids[i]);
        if (it == values.end()) out += item(ids[i].first, ids[i].second, ",\"status\":-70409");
        else out += item(ids[i].first, ids[i].second, (partial ? ",\"status\":0" : "") + std::string(",\"value\":") + it->second);
    }
    return out + "]}";
}

inline void Accessory::pairingsRequest(Conn &c, const Request &r, const std::string &peerId) {
    const auto method = tlvGet(r.body, 0U);
    need(method && method->size() == 1U, "pairings method");
    bool admin = false;
    for (const auto &p : pairings) admin = admin || (p.id == peerId && p.admin);
    if (!admin) return tlvError(c, 2U, 2U);
    Bytes t;
    tlvByte(t, 6U, 2U);
    if ((*method)[0] == 3U) {
        const auto id = tlvGet(r.body, 1U), pub = tlvGet(r.body, 3U), perm = tlvGet(r.body, 11U);
        need(id && pub && pub->size() == 32U && perm && perm->size() == 1U, "add pairing");
        pairings.push_back({text(*id), *pub, (*perm)[0] == 1U});
    } else if ((*method)[0] == 4U) {
        const auto id = tlvGet(r.body, 1U);
        need(id.has_value(), "remove pairing");
        std::erase_if(pairings, [&](const Pairing &p) { return p.id == text(*id); });
    } else if ((*method)[0] == 5U) {
        for (std::size_t i = 0; i < pairings.size(); ++i) {
            if (i > 0U) tlvAdd(t, 0xffU, nullptr, 0U);
            tlvAdd(t, 1U, pairings[i].id);
            tlvAdd(t, 3U, pairings[i].pub);
            tlvByte(t, 11U, pairings[i].admin ? 1U : 0U);
        }
    } else {
        return tlvError(c, 2U, 1U);
    }
    tlvAnswer(c, t);
}

inline void Accessory::session(Conn &c, const Request &r, const std::string &peerId) {
    puts.push_back(text(r.body));
    const auto notify = [&](std::uint64_t aid, std::uint64_t iid) {
        const auto it = values.find({aid, iid});
        const std::string body =
            "{\"characteristics\":[" + item(aid, iid, ",\"value\":" + (it != values.end() ? it->second : "null")) + "]}";
        c.put(message("EVENT/1.0 200 OK", "application/hap+json", bytes(body), opt.chunked));
    };
    const auto json = [&](const char *start, const std::string &body) {
        c.put(message(start, "application/hap+json", bytes(body), opt.chunked));
    };
    if (opt.eventFirst) notify(1U, 10U);
    if (r.method == "GET" && r.path == "/accessories") return json("HTTP/1.1 200 OK", database());
    if (r.method == "GET" && r.path.starts_with("/characteristics?id=")) {
        bool partial = false;
        const std::string body = readAnswer(r.path.substr(20), partial);
        c.oversize = opt.oversize;
        json(partial ? "HTTP/1.1 207 Multi-Status" : "HTTP/1.1 200 OK", body);
        c.oversize = false;
        return;
    }
    if (r.method == "PUT" && r.path == "/characteristics") {
        const auto items = putItems(text(r.body));
        std::string body = "{\"characteristics\":[";
        bool refused = opt.status207;
        for (std::size_t i = 0; i < items.size(); ++i) {
            const auto &it = items[i];
            const bool known = values.contains({it.aid, it.iid});
            refused = refused || !known;
            if (i > 0U) body += ',';
            body += item(it.aid, it.iid, ",\"status\":" + std::string(opt.status207 ? "-70402" : known ? "0" : "-70409"));
        }
        if (refused) return json("HTTP/1.1 207 Multi-Status", body + "]}");
        for (const auto &it : items)
            if (it.value) values[{it.aid, it.iid}] = *it.value;
        c.put(message("HTTP/1.1 204 No Content", "", {}, false));
        for (const auto &it : items)
            if (it.ev.value_or(false)) notify(it.aid, it.iid); // the current value, at once
        return;
    }
    if (r.method == "POST" && r.path == "/pairings") return pairingsRequest(c, r, peerId);
    json("HTTP/1.1 404 Not Found", "{\"status\":-70409}");
}

} // namespace hapt
