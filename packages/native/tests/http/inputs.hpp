/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Inputs of the HTTP differential test: responses (status lines in every shape atoi reads,
 * statuses that only wrap into range, missing or broken framing, NULs, long bodies,
 * truncation), JSON bodies for the WLED and Shelly replies, and requests with safe and unsafe
 * methods, paths, content types and bodies.
 */

#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace httptest {

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
    bool chance(uint32_t oneIn) { return below(oneIn) == 0U; }
    char byte() { return static_cast<char>(next() >> 56U); }
    char letter() { return static_cast<char>('a' + below(26)); }
    template <size_t N> std::string_view pick(const std::array<std::string_view, N> &pool) { return pool[below(N)]; }
};

inline std::string statusLine(Random &rng) {
    static constexpr std::array<std::string_view, 7> versions = {"HTTP/1.1", "HTTP/1.0", "HTTP/1.1", "HTTP/2",
                                                                 "http/1.1", "HTTP/1.", "HTTP/1.9"};
    static constexpr std::array<std::string_view, 8> gaps = {" ", " ", " ", "  ", "\t", "", " \v", " \r"};
    static constexpr std::array<std::string_view, 6> signs = {"", "", "", "", "+", "-"};
    std::string s(rng.chance(4) ? rng.pick(versions) : "HTTP/1.1");
    s += rng.chance(5) ? rng.pick(gaps) : " ";
    if (rng.chance(10)) s += rng.pick(signs);
    static constexpr std::array<std::string_view, 8> edges = {"99", "100", "599", "600", "0", "1000", "0599", "2147483647"};
    switch (rng.below(13)) {
    case 0: s += std::to_string(rng.below(1000)); break;
    case 5: s += rng.pick(edges); break;
    case 1: s += std::to_string(4294967296ULL * (1U + rng.below(3)) + 100U + rng.below(500)); break; // wraps into range
    case 2: s += std::to_string(rng.next() % 100000000000ULL); break;
    case 3: s += std::string(rng.below(8), '0') + std::to_string(100 + rng.below(500)); break;
    case 4: s += "abc"; break;
    default: s += std::to_string(100 + rng.below(500)); break;
    }
    if (rng.chance(3)) s += rng.chance(2) ? " OK" : " Not Found";
    if (rng.chance(30)) s.insert(rng.below(static_cast<uint32_t>(s.size())), 1, '\0');
    return s;
}

inline std::string garbage(Random &rng, size_t n) {
    std::string s;
    for (size_t i = 0; i < n; ++i) s += rng.chance(4) ? rng.byte() : rng.letter();
    return s;
}

/** A response around `body`: a status line, headers, framing; sometimes broken or cut. */
inline std::string response(Random &rng, std::string body) {
    std::string s = statusLine(rng);
    s += "\r\n";
    for (uint32_t i = rng.below(4); i > 0; --i) s += "X-" + std::string(1, rng.letter()) + ": " + garbage(rng, rng.below(20)) + "\r\n";
    switch (rng.below(16)) {
    case 0: s += "\n"; break;     // LF only
    case 1: break;                // no empty line
    case 2: s += "\r\n "; break; // a space after the header end
    default: s += "\r\n"; break;
    }
    s += body;
    if (rng.chance(12)) s.resize(rng.below(static_cast<uint32_t>(s.size() + 1U)));
    return s;
}

inline std::string body(Random &rng) {
    const uint32_t kind = rng.below(10);
    const size_t n = kind == 0 ? 3000U + rng.below(4000) : kind == 1 ? 4000U + rng.below(200) : rng.below(80);
    return garbage(rng, n);
}

/** A JSON object with the reply keys of WLED and Shelly in any order, values of every shape. */
inline std::string json(Random &rng) {
    static constexpr std::array<std::string_view, 7> keys = {"mac", "name", "ison", "was_on", "id", "MAC", "ma"};
    static constexpr std::array<std::string_view, 9> values = {"true",  "false", "\"true\"", "1",     "null",
                                                               "\"\"", "truex", " true ",   "\"t\\\"r\""};
    std::string s = rng.chance(10) ? "" : "{";
    for (uint32_t i = rng.below(7); i > 0; --i) {
        if (s.size() > 1U) s += rng.chance(8) ? " ," : ",";
        s += "\"" + std::string(rng.pick(keys)) + "\"" + (rng.chance(5) ? " : " : ":");
        if (rng.chance(2)) s += rng.pick(values);
        else {
            s += '"';
            for (uint32_t k = rng.chance(6) ? 40U + rng.below(60) : rng.below(20); k > 0; --k)
                s += rng.chance(30) ? '\0' : rng.chance(12) ? ':' : rng.letter();
            s += rng.chance(20) ? "" : "\"";
        }
    }
    if (!rng.chance(10)) s += "}";
    if (rng.chance(10)) s = garbage(rng, rng.below(30)) + s;
    return s;
}

struct Request {
    std::string method, path, type, body;
    bool hasType = true, hasBody = true;
    size_t bodyLen = 0;
    const char *typeArg() const { return hasType ? type.c_str() : nullptr; }
    const char *bodyArg() const { return hasBody ? body.data() : nullptr; }
};

inline std::string safePath(Random &rng, size_t n) {
    static constexpr std::string_view chars = "abcxyz019/?=&%._-~";
    std::string s = "/";
    for (size_t i = 0; i < n; ++i) s += chars[rng.below(static_cast<uint32_t>(chars.size()))];
    return s;
}

inline Request request(Random &rng) {
    static constexpr std::array<std::string_view, 6> methods = {"GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"};
    static constexpr std::array<std::string_view, 6> badMethods = {"", "GE T", "GET\r\nX: 1", "G\x01T", "GET/", "G\xC3\x84T"};
    static constexpr std::array<std::string_view, 6> badPaths = {"", "x", "/a b", "/a\r\nX: 1", "/\x7F", "/a\tb"};
    static constexpr std::array<std::string_view, 6> types = {"application/json", "text/plain; charset=utf-8",
                                                              "a\tb", "a\r\nInjected: 1", "\x01", ""};
    Request r;
    r.method = rng.chance(12) ? std::string(rng.pick(badMethods)) : std::string(rng.pick(methods));
    if (rng.chance(40)) r.method = std::string(300, 'M');
    r.path = rng.chance(12) ? std::string(rng.pick(badPaths)) : safePath(rng, rng.chance(15) ? 650U + rng.below(150) : rng.below(40));
    r.hasType = !rng.chance(4);
    r.type = rng.chance(3) ? std::string(rng.pick(types)) : "application/json";
    switch (rng.below(10)) {
    case 0:
    case 1:
    case 2: r.hasBody = false; break;
    case 3: r.bodyLen = 0; break;
    case 4:
        r.hasBody = false;
        r.bodyLen = 1U + rng.below(50); // a length without a body
        break;
    default:
        r.body = garbage(rng, 1U + rng.below(300));
        r.bodyLen = r.body.size();
    }
    return r;
}

} // namespace httptest
