/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * haus.driver.v1 rules over views, so the embedded record (haus/kitsune/driver.h) and a host's
 * strings run the same checks: spec validation, mDNS matching, the per-minute quota, the command
 * body and the two calls. The calls take the HTTP exchange as a callable, so the transport stays
 * with the caller.
 */

#pragma once

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

#include "haus/kitsune/driver.h"
#include "haus/net/http.hpp"
#include "haus/pool.hpp"

namespace haus::driver {

struct Command {
    std::uint8_t id = 0U;
    std::string_view method, path, body;
};

/** A driver spec as views; it has no size limits of its own. */
struct Spec {
    std::string_view id;
    std::uint16_t version = 0U;
    std::uint32_t caps = 0U;
    std::string_view service, txtKey, txtValue, probe, stateKey;
    std::uint16_t perMinute = 0U;
    std::span<const Command> commands;
};

inline constexpr std::uint64_t kWindowMs = 60000U;

namespace detail {

/** The text of a fixed-size field; false when it has no terminator. */
template <std::size_t N> constexpr bool text(const char (&field)[N], std::string_view &out) {
    for (std::size_t i = 0; i < N; ++i) {
        if (field[i] == '\0') {
            out = std::string_view(field, i);
            return true;
        }
    }
    return false;
}

inline constexpr std::size_t npos = std::string_view::npos;

/**
 * Index of `what` in `s` from `from` on, or npos. By index: GCC does not fold string_view::find
 * over a field of a temporary in a constant expression.
 */
constexpr std::size_t find(std::string_view s, std::string_view what, std::size_t from = 0U) {
    for (std::size_t i = from; i <= s.size() && what.size() <= s.size() - i; ++i) {
        std::size_t k = 0;
        while (k < what.size() && s[i + k] == what[k]) ++k;
        if (k == what.size()) return i;
    }
    return npos;
}

} // namespace detail

/**
 * Views of the embedded record: its commands go to `cmds`. False when a text field has no
 * terminator (the C runtime read past it) or the record claims more commands than it holds.
 */
constexpr bool view(const haus_driver_spec_t &raw, std::array<Command, HAUS_DRIVER_MAX_CMDS> &cmds, Spec &out) {
    if (raw.cmd_count > cmds.size()) return false;
    bool ok = detail::text(raw.driver_id, out.id) && detail::text(raw.mdns_service, out.service) &&
              detail::text(raw.mdns_txt_key, out.txtKey) && detail::text(raw.mdns_txt_val, out.txtValue) &&
              detail::text(raw.probe_path, out.probe) && detail::text(raw.state_json_key, out.stateKey);
    for (std::size_t i = 0; i < raw.cmd_count && ok; ++i) {
        const haus_driver_cmd_spec_t &c = raw.cmds[i];
        cmds[i].id = c.cmd_id;
        ok = detail::text(c.method, cmds[i].method) && detail::text(c.path, cmds[i].path) &&
             detail::text(c.body_tmpl, cmds[i].body);
    }
    out.version = raw.spec_version;
    out.caps = raw.required_net_caps;
    out.perMinute = raw.max_calls_per_min;
    out.commands = std::span<const Command>(cmds).first(raw.cmd_count);
    return ok;
}

/** A path the HTTP client sends as it is (no spaces or control characters), without "..". */
constexpr bool path(std::string_view p) { return http::target(p) && detail::find(p, "..") == detail::npos; }

constexpr bool method(std::string_view m) { return m == "GET" || m == "POST" || m == "PUT"; }

/** A body template: no '%' but at most one "%d", where the argument goes. */
constexpr bool tmpl(std::string_view t) {
    const std::size_t at = detail::find(t, "%");
    if (at == detail::npos) return true;
    return at + 1U < t.size() && t[at + 1U] == 'd' && detail::find(t, "%", at + 2U) == detail::npos;
}

constexpr bool validate(const Spec &s) {
    if (s.version != 1U || s.id.empty() || s.caps == 0U || s.commands.empty()) return false;
    if (!s.probe.empty() && !path(s.probe)) return false;
    return std::all_of(s.commands.begin(), s.commands.end(), [](const Command &c) {
        return c.id != 0U && method(c.method) && path(c.path) && tmpl(c.body);
    });
}

/**
 * Whether a service named `name` is the driver's: the name contains its service, and when the
 * driver names a TXT key, `txt(key, value)` finds it with the driver's value (if one is given).
 */
template <class Txt> constexpr bool match(const Spec &s, std::string_view name, Txt &&txt) {
    if (s.service.empty() || detail::find(name, s.service) == detail::npos) return false;
    if (s.txtKey.empty()) return true;
    std::string_view value;
    if (!txt(s.txtKey, value)) return false;
    return s.txtValue.empty() || value == s.txtValue;
}

/**
 * Admits a call under `perMinute` calls a minute (0: no limit; no quota: every call). A window
 * starts with its first call and lasts a minute; a clock that went back starts a new one.
 */
constexpr bool admit(haus_driver_quota_t *q, std::uint16_t perMinute, std::uint64_t now) {
    if (q == nullptr || perMinute == 0U) return true;
    if (q->calls_in_window == 0U || now < q->window_start_mono_ms || now - q->window_start_mono_ms >= kWindowMs) {
        q->window_start_mono_ms = now;
        q->calls_in_window = 0U;
    }
    if (q->calls_in_window >= perMinute) {
        ++q->rate_limited;
        return false;
    }
    ++q->calls_in_window;
    ++q->total_calls;
    return true;
}

/** The template with its "%d" replaced by `arg`; the body's size, or 0 when it does not fit `out`. */
constexpr std::size_t render(std::span<char> out, std::string_view t, std::int32_t arg) {
    std::array<char, 12> digits{};
    std::size_t n = 0;
    auto v = static_cast<std::int64_t>(arg);
    const bool negative = v < 0;
    if (negative) v = -v;
    do {
        digits[n++] = static_cast<char>('0' + v % 10);
        v /= 10;
    } while (v != 0);
    if (negative) digits[n++] = '-';

    std::size_t size = 0;
    const auto put = [&](char c) {
        if (size < out.size()) out[size] = c;
        ++size;
    };
    const std::size_t at = detail::find(t, "%d");
    for (std::size_t i = 0; i < t.size(); ++i) {
        if (i != at) {
            put(t[i]);
            continue;
        }
        while (n > 0U) put(digits[--n]);
        ++i;
    }
    return size < out.size() ? size : 0U; // room is left for a terminator, as on the C side
}

/**
 * Reads the device state. `get(path, body)` sends the GET and gives the body of a 200 reply.
 * The value of the state key goes to `out` with a terminator; false when it does not fit there
 * (an empty `out` only asks whether the key is present). `stream` holds the value while it is
 * read: its buffer bounds the value's size.
 */
template <class Get, pool::Stream S>
constexpr bool poll(const Spec &s, bool allowed, haus_driver_quota_t *q, std::uint64_t now, Get &&get, S &stream,
                    std::span<char> out) {
    if (s.probe.empty() || s.stateKey.empty()) return false;
    if (!allowed) {
        if (q != nullptr) ++q->policy_denied;
        return false;
    }
    if (!admit(q, s.perMinute, now)) return false;
    std::span<const char> body;
    if (!get(s.probe, body)) return false;
    pool::init(stream, nullptr, body.size() + 16U);
    stream.key = s.stateKey.data();
    stream.key_len = s.stateKey.size();
    std::array<std::uint8_t, 64> chunk{};
    for (std::size_t at = 0; at < body.size(); at += chunk.size()) {
        const std::size_t n = std::min(chunk.size(), body.size() - at);
        for (std::size_t i = 0; i < n; ++i) chunk[i] = static_cast<std::uint8_t>(body[at + i]);
        pool::feed(stream, std::span<const std::uint8_t>(chunk).first(n));
    }
    if (!pool::found(stream)) return false;
    if (out.empty()) return true;
    if (stream.value_len >= out.size()) return false;
    std::copy_n(stream.value, stream.value_len, out.begin());
    out[stream.value_len] = '\0';
    return true;
}

/**
 * Runs command `id` with `arg`: `send(method, path, body)` sends it (JSON when `body` is not
 * empty) and tells whether the reply was 2xx. `buffer` holds the body.
 */
template <class Send>
constexpr bool exec(const Spec &s, bool allowed, haus_driver_quota_t *q, std::uint64_t now, std::uint8_t id,
                    std::int32_t arg, Send &&send, std::span<char> buffer) {
    if (!allowed) {
        if (q != nullptr) ++q->policy_denied;
        return false;
    }
    const auto c = std::find_if(s.commands.begin(), s.commands.end(), [&](const Command &k) { return k.id == id; });
    if (c == s.commands.end() || !admit(q, s.perMinute, now)) return false;
    std::size_t size = 0;
    if (!c->body.empty()) {
        size = render(buffer, c->body, arg);
        if (size == 0U) return false;
    }
    return send(c->method, c->path, std::string_view(buffer.data(), size));
}

} // namespace haus::driver
