/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Generated device replies for the LAN driver test, and models of what each side takes from them.
 * The C11 drivers read a number with strtol and cast it into its field (through int for Govee);
 * the native core refuses a number that does not fit and, for HomeWizard, a reading that is not
 * a number at all.
 */

#pragma once

#include "../net/random.hpp"
#include "haus/net/lan.h"

#include <algorithm>
#include <climits>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <string>
#include <vector>

namespace lantest {

using nettest::Random;

inline std::string decimal(long long v) { return std::to_string(v); }

/** A number in [lo, hi] as a device sends it, or something else where one belongs. */
inline std::string number(Random &rng, long long lo, long long hi) {
    const auto inRange = [&] { return decimal(lo + static_cast<long long>(rng.next() % static_cast<uint64_t>(hi - lo + 1))); };
    switch (rng.below(20)) {
    case 0: return "null";
    case 1: return "\"" + decimal(rng.below(100)) + "\"";
    case 2: return " " + inRange();
    case 3: return "\t+" + inRange();
    case 4: return decimal(lo - 1 - rng.below(1000));
    case 5: return decimal(hi + 1 + rng.below(100000));
    case 6: return rng.chance(2) ? "99999999999999999999999" : "-99999999999999999999999";
    case 7: return "-0";
    case 8: return inRange() + ".5";
    case 9: return "true";
    case 10: return decimal(hi);
    case 11: return decimal(lo);
    case 12: return decimal(4294967296LL + rng.below(3)); // wraps to a small int in C
    default: return inRange();
    }
}

inline std::string field(const char *key, const std::string &value) { return "\"" + std::string(key) + "\":" + value; }

inline std::string join(const std::vector<std::string> &parts) {
    std::string out;
    for (const auto &p : parts) {
        if (p.empty()) continue;
        if (!out.empty()) out += ',';
        out += p;
    }
    return out;
}

/**
 * A key that only nearly matches `key`: no closing quote before the colon, a space before it, a
 * longer name, or (for a string) a value that is not a string. Placed before the real key, a
 * reader that takes it reads the wrong value.
 */
inline std::string nearMiss(Random &rng, std::string_view key, bool text) {
    const std::string k{key}, value = text ? "\"decoy\"" : "7";
    switch (rng.below(4)) {
    case 0: return "\"" + k + "x:" + value;
    case 1: return "\"" + k + "\" :" + value;
    case 2: return "\"x" + k + "\":" + value;
    default: return "\"" + k + "\":" + (text ? "null" : "\"7\"");
    }
}

/** Flaws every reply kind can have: filler, a NUL, a cut, a key written with a space. */
inline std::string flaw(Random &rng, std::string reply) {
    if (rng.chance(8)) {
        const std::string filler = "\"pad\":\"" + std::string(150 + rng.below(500), 'p') + "\",";
        reply.insert(rng.chance(2) ? 1U : reply.size() - std::min<size_t>(reply.size(), 3U), filler);
    }
    if (rng.chance(12)) reply.insert(rng.below(static_cast<uint32_t>(reply.size()) + 1U), 1, '\0');
    if (rng.chance(14)) reply.resize(rng.below(static_cast<uint32_t>(reply.size()) + 1U));
    if (rng.chance(10)) {
        const size_t colon = reply.find("\":", rng.below(static_cast<uint32_t>(reply.size()) + 1U));
        if (colon != std::string::npos) reply.insert(colon + 1U, " ");
    }
    return reply;
}

/** A Govee devStatus reply. */
inline std::string statusReply(Random &rng) {
    const auto maybe = [&](const char *key, long long lo, long long hi) {
        return rng.chance(6) ? std::string{} : field(key, number(rng, lo, hi));
    };
    std::string onOff = rng.chance(12) ? std::string{} : field("onOff", number(rng, 0, 1));
    std::string color = "\"color\":{" + join({maybe("r", 0, 255), maybe("g", 0, 255), maybe("b", 0, 255)}) + "}";
    std::vector<std::string> parts{onOff, maybe("brightness", 0, 100), color, maybe("colorTemInKelvin", 0, 9000)};
    if (rng.chance(10)) parts.insert(parts.begin(), field(rng.chance(2) ? "onOff" : "brightness", number(rng, 0, 1)));
    if (rng.chance(4)) {
        const auto keys = std::array<std::string_view, 6>{"onOff", "brightness", "r", "g", "b", "colorTemInKelvin"};
        parts.insert(parts.begin(), nearMiss(rng, rng.pick(keys), false));
    }
    return flaw(rng, R"({"msg":{"cmd":"devStatus","data":{)" + join(parts) + "}}}");
}

/** What strstr and strtol find for `"key":` in `json` (as C sees it, up to its first NUL). */
inline std::optional<long> cNumber(const std::string &json, const char *key) {
    const std::string pattern = "\"" + std::string(key) + "\":";
    const char *p = std::strstr(json.c_str(), pattern.c_str());
    if (p == nullptr) return std::nullopt;
    p += pattern.size();
    char *end = nullptr;
    const long v = std::strtol(p, &end, 10);
    if (end == p) return std::nullopt;
    return v;
}

struct StatusModel {
    bool refOk = false, mineOk = false;
    haus_govee_status_t status{};
};

/** The C11 driver's status for a received reply, and whether the native core takes it too. */
inline StatusModel statusModel(const std::string &reply) {
    StatusModel m;
    const auto on = cNumber(reply, "onOff");
    if (!on) return m;
    m.refOk = true;
    m.status.on = static_cast<int>(*on) != 0;
    bool fits = *on == 0 || *on == 1;
    const auto take = [&](const char *key, auto &out, long max) {
        const auto v = cNumber(reply, key);
        if (!v) return;
        out = static_cast<std::remove_reference_t<decltype(out)>>(static_cast<int>(*v));
        fits = fits && *v >= 0 && *v <= max;
    };
    take("brightness", m.status.brightness, 255);
    take("r", m.status.r, 255);
    take("g", m.status.g, 255);
    take("b", m.status.b, 255);
    take("colorTemInKelvin", m.status.kelvin, 65535);
    m.mineOk = fits;
    return m;
}

/** A HomeWizard /api/v1/data body. */
inline std::string powerBody(Random &rng) {
    std::string value;
    switch (rng.below(8)) {
    case 0: value = rng.pick(std::array<std::string_view, 4>{"2147483647", "2147483648", "-2147483648", "-2147483649"}); break;
    case 1: value = number(rng, INT32_MIN, INT32_MAX); break;
    default: value = number(rng, -5000, 20000); break;
    }
    std::vector<std::string> parts{R"("wifi_ssid":"home")", rng.chance(10) ? std::string{} : field("active_power_w", value),
                                   R"("total_power_import_kwh":123.4)"};
    if (rng.chance(8)) std::swap(parts[0], parts[1]);
    if (rng.chance(4)) parts.insert(parts.begin(), nearMiss(rng, "active_power_w", false));
    return flaw(rng, "{" + join(parts) + "}");
}

struct PowerModel {
    bool refOk = false, mineOk = false, number = false;
    int32_t watts = 0;
};

/** The C11 reading (strtol without an end check, cast to int32) and whether the native core takes it. */
inline PowerModel powerModel(const std::string &body) {
    PowerModel m;
    const char *p = std::strstr(body.c_str(), "\"active_power_w\":");
    if (p == nullptr) return m;
    m.refOk = true;
    m.watts = static_cast<int32_t>(std::strtol(p + 17, nullptr, 10));
    const auto v = cNumber(body, "active_power_w");
    m.number = v.has_value();
    m.mineOk = v && *v >= INT32_MIN && *v <= INT32_MAX;
    return m;
}

inline std::string letters(Random &rng, size_t n, std::string_view alphabet = "0123456789abcdef:.-ABCDEF") {
    std::string s;
    for (size_t i = 0; i < n; ++i) s += alphabet[rng.below(static_cast<uint32_t>(alphabet.size()))];
    return s;
}

/** A Govee scan reply with strings around the record's capacities. */
inline std::string scanReply(Random &rng) {
    const auto size = [&](size_t cap) -> size_t {
        switch (rng.below(6)) {
        case 0: return 0U;
        case 1: return cap - 1U;
        case 2: return cap + rng.below(4);
        default: return 1U + rng.below(static_cast<uint32_t>(cap - 2U));
        }
    };
    std::vector<std::string> parts{"\"ip\":\"" + letters(rng, size(40)) + "\"",
                                   "\"device\":\"" + letters(rng, size(24)) + "\"",
                                   "\"sku\":\"" + letters(rng, size(16)) + "\"", R"("bleVersionHard":"3.01.01")"};
    for (size_t i = parts.size(); i > 1U; --i) std::swap(parts[i - 1U], parts[rng.below(static_cast<uint32_t>(i))]);
    if (rng.chance(10)) parts[rng.below(4)].clear();
    if (rng.chance(10)) parts.insert(parts.begin(), R"("note":"ip")");
    if (rng.chance(4)) parts.insert(parts.begin(), nearMiss(rng, rng.pick(std::array<std::string_view, 3>{"ip", "device", "sku"}), true));
    std::string reply = std::string(rng.chance(12) ? R"({"msg":{"cmd":"scam","data":{)" : R"({"msg":{"cmd":"scan","data":{)") +
                        join(parts) + "}}}";
    if (rng.chance(15)) reply += std::string(1000, ' ');
    return flaw(rng, reply);
}

/** A status whose onOff digit is at byte 509 to 512: the 511 bytes read keep it or cut it off. */
inline std::string edgeStatus(Random &rng) {
    const std::string head = R"({"msg":{"cmd":"devStatus","data":{"pad":")", tail = R"(","onOff":)";
    const size_t digit = 509U + rng.below(4);
    return head + std::string(digit - head.size() - tail.size(), 'p') + tail + (rng.chance(2) ? "1" : "0") + "}}}";
}

/** The ids the native core puts into a body: no quote, backslash, control character or DEL. */
inline bool plainId(const std::string &id) {
    return std::none_of(id.begin(), id.end(), [](char c) {
        const auto u = static_cast<unsigned char>(c);
        return c == '"' || c == '\\' || u < 0x20U || u == 0x7FU;
    });
}

/** A Sonoff device id: mostly ten hex digits, sometimes one that would change the JSON body. */
inline std::string sonoffId(Random &rng) {
    switch (rng.below(12)) {
    case 0: return R"(1000ab","data":{"switch":"on"}})";
    case 1: return "10\\00ab";
    case 2: return "1000" + std::string(rng.pick(std::array<std::string_view, 6>{"\r\n", "\t", "\x01", "\x1F", "\x7F", "\x0B"}));
    case 3: return letters(rng, 100 + rng.below(80));
    case 4: return "";
    case 5: return "caf\xC3\xA9";
    default: return letters(rng, 10, "0123456789abcdef");
    }
}

} // namespace lantest
