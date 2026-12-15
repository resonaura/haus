/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Generated haus.driver.v1 specs for the driver differential test: valid ones, and ones with
 * flaws. Each says what the C runtime must answer and whether it can be asked at all (a text
 * field without a terminator made it read past the field).
 */

#pragma once

#include "../net/random.hpp"
#include "haus/kitsune/driver.h"

#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace drivertest {

using nettest::Random;

enum class Flaw : uint8_t {
    kNone,
    kPathChars,    // a space or control character the HTTP client refuses: the C runtime accepted it
    kUnterminated, // a text field without a terminator: the C runtime read past it
    kCount,
};

struct Made {
    haus_driver_spec_t spec{};
    bool valid = true;    // what the new runtime answers
    bool refValid = true; // what the C runtime answers, when it can be asked
    Flaw flaw = Flaw::kNone;
};

template <size_t N> void put(char (&field)[N], std::string_view text) {
    for (size_t i = 0; i < N; ++i) field[i] = i < text.size() ? text[i] : '\0';
}

inline std::string letters(Random &rng, uint32_t lo, uint32_t hi) {
    std::string s(lo + rng.below(hi - lo + 1U), 'a');
    for (char &c : s) c = static_cast<char>('a' + rng.below(26U));
    return s;
}

inline std::string goodPath(Random &rng) {
    static constexpr std::array<std::string_view, 6> kPaths = {
        "/status", "/set", "/relay/0?turn=on", "/api/v1/state", "/s/1", "/json/state"};
    if (rng.chance(3)) return "/" + letters(rng, 0U, 40U);
    return std::string(rng.pick(kPaths));
}

inline std::string goodTemplate(Random &rng) {
    static constexpr std::array<std::string_view, 6> kBodies = {
        "", "{\"on\":true}", "{\"bri\":%d}", "%d", "x%dy", "{\"level\":%d,\"fade\":0}"};
    return std::string(rng.pick(kBodies));
}

/** A path broken in one way; `chars` tells whether it is the correction's kind. */
inline std::string badPath(Random &rng, bool &chars) {
    const std::string base = goodPath(rng);
    const size_t at = 1U + rng.below(static_cast<uint32_t>(base.size()));
    chars = false;
    switch (rng.below(8U)) {
    case 0: return base.substr(0, at) + "/../x";
    case 1: return base.substr(1);
    case 2: return base.substr(0, at) + "\r\nX: 1";
    case 3: return base.substr(0, at) + "\n";
    case 4: chars = true; return base.substr(0, at) + " x";
    case 5: chars = true; return base.substr(0, at) + "\t";
    case 6: chars = true; return base.substr(0, at) + std::string(1, static_cast<char>(1U + rng.below(8U)));
    default: chars = true; return base.substr(0, at) + "\x7F";
    }
}

inline std::string badTemplate(Random &rng) {
    static constexpr std::array<std::string_view, 6> kBad = {"{\"x\":\"%s\"}", "%d%d", "100%", "%%d", "%x", "a%"};
    return std::string(rng.pick(kBad));
}

inline haus_driver_spec_t validSpec(Random &rng) {
    haus_driver_spec_t s{};
    put(s.driver_id, letters(rng, 1U, 31U));
    s.spec_version = 1U;
    static constexpr std::array<uint32_t, 4> kCaps = {
        HAUS_NET_CAP_HTTP, HAUS_NET_CAP_HTTP | HAUS_NET_CAP_MQTT, HAUS_NET_CAP_HTTPS, HAUS_NET_CAP_HAP};
    s.required_net_caps = kCaps[rng.below(4U)];
    put(s.mdns_service, rng.chance(4) ? "" : "_" + letters(rng, 2U, 12U) + "._tcp");
    if (rng.chance(2)) put(s.mdns_txt_key, letters(rng, 1U, 10U));
    if (rng.chance(2)) put(s.mdns_txt_val, letters(rng, 1U, 20U));
    if (!rng.chance(5)) put(s.probe_path, goodPath(rng));
    put(s.state_json_key, rng.chance(8) ? "" : letters(rng, 1U, 12U));
    s.max_calls_per_min = static_cast<uint16_t>(rng.below(5U));
    s.cmd_count = static_cast<uint8_t>(1U + rng.below(HAUS_DRIVER_MAX_CMDS));
    static constexpr std::array<std::string_view, 3> kMethods = {"GET", "POST", "PUT"};
    for (uint8_t i = 0; i < HAUS_DRIVER_MAX_CMDS; ++i) {
        haus_driver_cmd_spec_t &c = s.cmds[i];
        c.cmd_id = static_cast<uint8_t>(1U + rng.below(5U));
        put(c.method, rng.pick(kMethods));
        put(c.path, goodPath(rng));
        put(c.body_tmpl, goodTemplate(rng));
    }
    // Slots past cmd_count are never read: one of them without terminators shows it.
    if (s.cmd_count < HAUS_DRIVER_MAX_CMDS && rng.chance(4))
        for (char &c : s.cmds[HAUS_DRIVER_MAX_CMDS - 1U].path) c = 'p';
    return s;
}

/** Makes one text field of `s` lose its terminator. */
inline void unterminate(Random &rng, haus_driver_spec_t &s) {
    const uint32_t i = s.cmd_count >= 1U && s.cmd_count <= HAUS_DRIVER_MAX_CMDS ? rng.below(s.cmd_count) : 0U;
    char *field = nullptr;
    size_t size = 0;
    const auto pick = [&](auto &f) {
        field = f;
        size = sizeof f;
    };
    const uint32_t which = rng.below(9U);
    switch (which) {
    case 0: pick(s.driver_id); break;
    case 1: pick(s.mdns_service); break;
    case 2: pick(s.mdns_txt_key); break;
    case 3: pick(s.mdns_txt_val); break;
    case 4: pick(s.probe_path); break;
    case 5: pick(s.state_json_key); break;
    case 6: pick(s.cmds[i].method); break;
    case 7: pick(s.cmds[i].path); break;
    default: pick(s.cmds[i].body_tmpl); break;
    }
    for (size_t k = 0; k < size; ++k) field[k] = static_cast<char>('a' + rng.below(26U));
    if (which == 4 || which == 7) field[0] = '/';
}

/** The C runtime's rule for a path: a leading '/', no "..", no CR or LF. */
inline bool cPath(std::string_view p) {
    return !p.empty() && p[0] == '/' && p.find("..") == std::string_view::npos && p.find_first_of("\r\n") == std::string_view::npos;
}

/** Characters the HTTP client refuses in a path: space and control characters. */
inline bool unsafe(std::string_view p) {
    for (const char c : p)
        if (c == ' ' || static_cast<unsigned char>(c) < 0x20U || c == 0x7F) return true;
    return false;
}

inline bool cTemplate(std::string_view t) {
    const size_t at = t.find('%');
    return at == std::string_view::npos ||
           (at + 1U < t.size() && t[at + 1U] == 'd' && t.find('%', at + 2U) == std::string_view::npos);
}

/** What the C runtime answers for a spec whose text fields all have terminators. */
inline bool cValid(const haus_driver_spec_t &s) {
    if (s.spec_version != 1U || s.driver_id[0] == '\0' || s.required_net_caps == 0U || s.cmd_count == 0U ||
        s.cmd_count > HAUS_DRIVER_MAX_CMDS)
        return false;
    if (s.probe_path[0] != '\0' && !cPath(s.probe_path)) return false;
    for (uint8_t i = 0; i < s.cmd_count; ++i) {
        const haus_driver_cmd_spec_t &c = s.cmds[i];
        const std::string_view m = c.method;
        if (c.cmd_id == 0U || (m != "GET" && m != "POST" && m != "PUT") || !cPath(c.path) || !cTemplate(c.body_tmpl))
            return false;
    }
    return true;
}

/** Whether a path the C runtime accepts has characters the HTTP client refuses. */
inline bool unsafePaths(const haus_driver_spec_t &s) {
    if (unsafe(s.probe_path)) return true;
    for (uint8_t i = 0; i < s.cmd_count && i < HAUS_DRIVER_MAX_CMDS; ++i)
        if (unsafe(s.cmds[i].path)) return true;
    return false;
}

/** A spec with up to two flaws, and what each runtime answers. */
inline Made make(Random &rng) {
    Made m;
    m.spec = validSpec(rng);
    haus_driver_spec_t &s = m.spec;
    const uint32_t flaws = rng.chance(3) ? 0U : 1U + rng.below(2U);
    for (uint32_t f = 0; f < flaws; ++f) {
        const uint32_t i = s.cmd_count >= 1U && s.cmd_count <= HAUS_DRIVER_MAX_CMDS ? rng.below(s.cmd_count) : 0U;
        bool chars = false;
        switch (rng.below(10U)) {
        case 0: s.spec_version = static_cast<uint16_t>(rng.chance(2) ? 0U : 2U + rng.below(10U)); break;
        case 1: s.driver_id[0] = '\0'; break;
        case 2: s.required_net_caps = 0U; break;
        case 3: s.cmd_count = rng.chance(2) ? 0U : static_cast<uint8_t>(HAUS_DRIVER_MAX_CMDS + 1U + rng.below(250U)); break;
        case 4: s.cmds[i].cmd_id = 0U; break;
        case 5: put(s.cmds[i].method, rng.chance(2) ? "DELETE" : rng.chance(2) ? "get" : ""); break;
        case 6:
        case 7: put(rng.chance(2) ? s.probe_path : s.cmds[i].path, badPath(rng, chars)); break;
        case 8: put(s.cmds[i].body_tmpl, badTemplate(rng)); break;
        default: s.probe_path[0] = '\0'; break; // no state probe: still valid
        }
    }
    m.refValid = cValid(s);
    m.valid = m.refValid && !unsafePaths(s);
    if (rng.chance(6)) {
        unterminate(rng, s);
        m.valid = false;
        m.flaw = Flaw::kUnterminated;
    } else if (m.refValid && !m.valid) m.flaw = Flaw::kPathChars;
    return m;
}

} // namespace drivertest
