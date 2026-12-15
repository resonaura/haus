/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HTTP/1.1 client core: request heads, response parsing, one exchange over any byte stream, and
 * the WLED and Shelly payloads and replies. Every buffer is a span, so the embedded build keeps
 * its fixed records and hosts choose their own capacities (haus/host/http.hpp). Constant
 * expressions, no heap, exceptions or RTTI.
 */

#pragma once

#include "haus/net/http.h"
#include "haus/policy.hpp"
#include "haus/pool.hpp"

#include <algorithm>
#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>

namespace haus::http {

inline constexpr std::string_view kJson = "application/json";

namespace detail {

/** Text written into a span with a terminator, counting what did not fit, like snprintf. */
struct Writer {
    std::span<char> out;
    std::size_t size = 0U;

    constexpr void put(char c) {
        if (size + 1U < out.size()) out[size] = c;
        ++size;
    }
    constexpr void text(std::string_view s) {
        for (const char c : s) put(c);
    }
    constexpr void decimal(std::uint64_t v) {
        char digits[20] = {};
        std::size_t n = 0;
        do digits[n++] = static_cast<char>('0' + v % 10U);
        while ((v /= 10U) != 0U);
        while (n > 0U) put(digits[--n]);
    }
    /** The length written, or 0 when the text and its terminator did not fit. */
    constexpr std::size_t finish() {
        if (out.empty()) return 0U;
        if (size >= out.size()) {
            out[out.size() - 1U] = '\0';
            return 0U;
        }
        out[size] = '\0';
        return size;
    }
};

constexpr bool control(char c) {
    const auto u = static_cast<unsigned char>(c);
    return u < 0x20U || u == 0x7FU;
}

/** A method token (RFC 9110 §5.6.2). */
constexpr bool method(std::string_view m) {
    if (m.empty()) return false;
    for (const char c : m) {
        const bool alnum = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
        if (!alnum && std::string_view{"!#$%&'*+-.^_`|~"}.find(c) == std::string_view::npos) return false;
    }
    return true;
}

/** An origin-form target: a leading '/', no spaces, no control characters. */
constexpr bool target(std::string_view p) {
    if (p.empty() || p[0] != '/') return false;
    for (const char c : p)
        if (c == ' ' || control(c)) return false;
    return true;
}

/** A header value: no control characters but a tab. */
constexpr bool value(std::string_view v) {
    for (const char c : v)
        if (control(c) && c != '\t') return false;
    return true;
}

/** Blanks that atoi skips in the C locale. */
constexpr bool blank(char c) { return c == ' ' || (c >= '\t' && c <= '\r'); }

} // namespace detail

/** A request target this client sends: origin form, no spaces or control characters. */
constexpr bool target(std::string_view p) { return detail::target(p); }

/**
 * Writes a request head for `addr` into `out` with a terminator. Returns its length, or 0 when
 * it does not fit or a part would change the head's structure (see haus_http_format_request).
 * `bodyLen` 0: no body headers, and `contentType` is not used.
 */
constexpr std::size_t formatRequest(const haus_net_addr_t &addr, std::string_view method, std::string_view path,
                                    std::string_view contentType, std::size_t bodyLen, std::span<char> out) {
    detail::Writer w{out};
    std::array<char, 64> host{};
    if (!detail::method(method) || !detail::target(path) || (bodyLen > 0U && !detail::value(contentType)) ||
        net::format(addr, host) <= 0) {
        if (!out.empty()) out[0] = '\0';
        return 0U;
    }
    const bool v6 = addr.family == HAUS_ADDR_IPV6;
    w.text(method);
    w.put(' ');
    w.text(path);
    w.text(" HTTP/1.1\r\nHost: ");
    if (v6) w.put('[');
    w.text(host.data());
    if (v6) w.put(']');
    w.put(':');
    w.decimal(addr.port);
    w.text("\r\n");
    if (bodyLen > 0U) {
        w.text("Content-Type: ");
        w.text(contentType);
        w.text("\r\nContent-Length: ");
        w.decimal(bodyLen);
        w.text("\r\n");
    }
    w.text("Connection: close\r\n\r\n");
    return w.finish();
}

/**
 * Parses a response: "HTTP/1.", a status after the first space (read like atoi: blanks, a sign,
 * digits; a NUL ends the line), headers, an empty line, then the body, copied into `body` as far
 * as it fits with a terminator. False, with a zero status and an empty body, for a missing
 * header end, fewer than 12 bytes, another protocol, a space after the header end, or a status
 * outside 100..599, however many digits it has.
 */
constexpr bool parseResponse(std::span<const char> raw, int &status, std::span<char> body, std::size_t &bodyLen) {
    status = 0;
    bodyLen = 0U;
    if (body.empty()) return false;
    body[0] = '\0';
    std::size_t end = raw.size();
    for (std::size_t i = 0; i + 3U < raw.size(); ++i) {
        if (raw[i] == '\r' && raw[i + 1U] == '\n' && raw[i + 2U] == '\r' && raw[i + 3U] == '\n') {
            end = i;
            break;
        }
    }
    if (end == raw.size() || raw.size() < 12U) return false;
    constexpr std::string_view kVersion = "HTTP/1.";
    for (std::size_t i = 0; i < kVersion.size(); ++i)
        if (raw[i] != kVersion[i]) return false;
    std::size_t sp = kVersion.size();
    while (sp < raw.size() && raw[sp] != ' ' && raw[sp] != '\0') ++sp;
    if (sp >= raw.size() || raw[sp] != ' ' || sp >= end) return false;
    std::size_t i = sp + 1U;
    while (i < raw.size() && detail::blank(raw[i])) ++i;
    bool negative = false;
    if (i < raw.size() && (raw[i] == '+' || raw[i] == '-')) negative = raw[i++] == '-';
    std::uint32_t code = 0U;
    for (; i < raw.size() && raw[i] >= '0' && raw[i] <= '9'; ++i)
        code = std::min<std::uint32_t>(code * 10U + static_cast<std::uint32_t>(raw[i] - '0'), 10000U);
    if (negative || code < 100U || code > 599U) return false;
    status = static_cast<int>(code);
    const std::size_t from = end + 4U;
    const std::size_t n = std::min(raw.size() - from, body.size() - 1U);
    for (std::size_t k = 0; k < n; ++k) body[k] = raw[from + k];
    body[n] = '\0';
    bodyLen = n;
    return true;
}

/** A byte stream for one exchange: send everything or fail; receive some (> 0), end (0) or fail. */
template <typename S>
concept Stream = requires(S &s, std::span<const char> out, std::span<char> in) {
    { s.sendAll(out) } -> std::same_as<bool>;
    { s.recvSome(in) } -> std::same_as<int>;
};

/**
 * Sends `head`, then `body` when it is not empty, and reads the response into `raw` until the
 * stream ends or `raw` is full; one byte stays for a terminator, which follows the `got` bytes.
 * An error after some bytes ends the response; a failed send or an error before any byte fails.
 */
template <Stream S>
constexpr bool exchange(S &s, std::span<const char> head, std::span<const char> body, std::span<char> raw,
                        std::size_t &got) {
    got = 0U;
    if (raw.empty()) return false;
    bool ok = s.sendAll(head);
    if (ok && !body.empty()) ok = s.sendAll(body);
    while (ok && got + 1U < raw.size()) {
        const std::size_t room = raw.size() - 1U - got;
        const int n = s.recvSome(raw.subspan(got, room));
        if (n == 0) break;
        if (n < 0) {
            ok = got > 0U;
            break;
        }
        got += std::min(static_cast<std::size_t>(n), room); // a stream that claims more is not believed
    }
    raw[got] = '\0';
    return ok;
}

/** The WLED state body: {"on":..,"bri":..} and, with a colour, its first segment. 0: no fit. */
constexpr std::size_t wledState(bool on, std::uint8_t brightness, std::optional<std::array<std::uint8_t, 3>> rgb,
                                std::span<char> out) {
    detail::Writer w{out};
    w.text(on ? "{\"on\":true,\"bri\":" : "{\"on\":false,\"bri\":");
    w.decimal(brightness);
    if (rgb) {
        w.text(",\"seg\":[{\"col\":[[");
        for (std::size_t i = 0; i < 3U; ++i) {
            if (i > 0U) w.put(',');
            w.decimal((*rgb)[i]);
        }
        w.text("]]}]");
    }
    w.put('}');
    return w.finish();
}

/** The Shelly Gen1 relay path /relay/N?turn=on|off. 0: no fit. */
constexpr std::size_t shellyRelay(std::uint8_t relay, bool on, std::span<char> out) {
    detail::Writer w{out};
    w.text("/relay/");
    w.decimal(relay);
    w.text(on ? "?turn=on" : "?turn=off");
    return w.finish();
}

/** The Shelly Gen2 Switch.Set body {"id":N,"on":..}. 0: no fit. */
constexpr std::size_t shellySwitch(std::uint8_t id, bool on, std::span<char> out) {
    detail::Writer w{out};
    w.text("{\"id\":");
    w.decimal(id);
    w.text(on ? ",\"on\":true}" : ",\"on\":false}");
    return w.finish();
}

/**
 * Copies the first value of `key` in a JSON body into `out` (as far as it fits, with a
 * terminator, up to a NUL in the value); false when the key is not found.
 */
constexpr bool jsonValue(std::span<const char> body, const char *key, std::span<char> out) {
    haus_json_stream_t s{};
    pool::init(s, key, body.size() + 16U);
    std::array<std::uint8_t, 64> chunk{};
    for (std::size_t at = 0; at < body.size(); at += chunk.size()) {
        const std::size_t n = std::min(chunk.size(), body.size() - at);
        for (std::size_t i = 0; i < n; ++i) chunk[i] = static_cast<std::uint8_t>(body[at + i]);
        pool::feed(s, std::span<const std::uint8_t>(chunk).first(n));
    }
    if (!pool::found(s)) return false;
    if (!out.empty()) {
        std::size_t n = 0;
        for (; n + 1U < out.size() && n < sizeof s.value && s.value[n] != '\0'; ++n) out[n] = s.value[n];
        out[n] = '\0';
    }
    return true;
}

/** Whether a reply value is the JSON literal true. */
constexpr bool isTrue(std::span<const char> value) {
    constexpr std::string_view kTrue = "true";
    std::size_t n = 0;
    while (n < value.size() && value[n] != '\0') ++n;
    return std::string_view(value.data(), n) == kTrue;
}

} // namespace haus::http
