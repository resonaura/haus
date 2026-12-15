/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the haus.driver.v1 runtime (haus/kitsune/driver.h) over haus/kitsune/driver.hpp. */

#include "haus/kitsune/driver.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

namespace {

namespace driver = haus::driver;

template <std::size_t N> constexpr void put(char (&field)[N], std::string_view text) {
    for (std::size_t i = 0; i < N; ++i) field[i] = i < text.size() ? text[i] : '\0';
}

/** The fixture's plug: a state probe and one command with an argument. */
constexpr haus_driver_spec_t plug() {
    haus_driver_spec_t s{};
    put(s.driver_id, "shelly-plug-v1");
    s.spec_version = 1U;
    s.required_net_caps = HAUS_NET_CAP_HTTP;
    put(s.mdns_service, "_shelly._tcp");
    put(s.probe_path, "/status");
    put(s.state_json_key, "power");
    s.max_calls_per_min = 2U;
    s.cmd_count = 1U;
    s.cmds[0].cmd_id = HAUS_DRV_CMD_SET_LEVEL;
    put(s.cmds[0].method, "POST");
    put(s.cmds[0].path, "/set");
    put(s.cmds[0].body_tmpl, "{\"bri\":%d}");
    return s;
}

constexpr bool valid(const haus_driver_spec_t &raw) {
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    return driver::view(raw, cmds, s) && driver::validate(s);
}

template <class Edit> constexpr bool validAfter(Edit edit) {
    haus_driver_spec_t s = plug();
    edit(s);
    return valid(s);
}

static_assert(valid(plug()) && validAfter([](auto &s) { s.probe_path[0] = '\0'; }) &&
                  validAfter([](auto &s) { put(s.cmds[0].path, "/set?level=1&x=%41"); }),
              "the fixture's plug is valid, with or without a state probe");

static_assert(!validAfter([](auto &s) { put(s.probe_path, "/../etc/passwd"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].path, "/a..b"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].path, "set"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].path, "/a\r\nX-Injected: 1"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].path, "/a b"); }) &&
                  !validAfter([](auto &s) { put(s.probe_path, "/a\tb"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].path, "/a\x7F"); }),
              "paths: origin form, no '..', and nothing the HTTP client would refuse to send");

static_assert(!validAfter([](auto &s) { put(s.cmds[0].body_tmpl, "{\"x\":\"%s\"}"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].body_tmpl, "%d%d"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].body_tmpl, "100%"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].body_tmpl, "%%d"); }) &&
                  validAfter([](auto &s) { put(s.cmds[0].body_tmpl, "{\"on\":true}"); }),
              "a body template has no format directive but one %d");

static_assert(!validAfter([](auto &s) { s.spec_version = 2U; }) && !validAfter([](auto &s) { s.driver_id[0] = '\0'; }) &&
                  !validAfter([](auto &s) { s.required_net_caps = 0U; }) &&
                  !validAfter([](auto &s) { s.cmd_count = 0U; }) &&
                  !validAfter([](auto &s) { s.cmd_count = HAUS_DRIVER_MAX_CMDS + 1U; }) &&
                  !validAfter([](auto &s) { s.cmds[0].cmd_id = 0U; }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].method, "DELETE"); }) &&
                  !validAfter([](auto &s) { put(s.cmds[0].method, "get"); }),
              "version 1, an id, network capabilities, one to four commands with known methods");

static_assert(!validAfter([](auto &s) {
    for (char &c : s.mdns_txt_val) c = 'v';
}) && !validAfter([](auto &s) {
    for (char &c : s.cmds[0].body_tmpl) c = 'b';
}) && !validAfter([](auto &s) {
    for (char &c : s.driver_id) c = 'd';
}), "a text field without a terminator makes the spec invalid");

constexpr bool admits(haus_driver_quota_t &q, std::uint16_t perMinute, std::initializer_list<std::uint64_t> times,
                      std::initializer_list<bool> want) {
    auto w = want.begin();
    for (const std::uint64_t t : times)
        if (driver::admit(&q, perMinute, t) != *w++) return false;
    return true;
}

static_assert([] {
    haus_driver_quota_t q{};
    const bool window = admits(q, 2U, {1000U, 2000U, 3000U, 60999U, 61000U, 61001U, 61002U},
                               {true, true, false, false, true, true, false});
    const bool counted = q.total_calls == 4U && q.rate_limited == 3U;
    const bool back = admits(q, 2U, {500U}, {true}) && q.window_start_mono_ms == 500U;
    return window && counted && back && driver::admit(nullptr, 1U, 0U) && admits(q, 0U, {1U, 1U, 1U}, {true, true, true});
}(), "two calls a minute: the third waits for the next window; a clock that went back starts one");

static_assert([] {
    haus_driver_quota_t q{};
    return admits(q, 2U, {0U, 0U, 0U, 59999U, 60000U}, {true, true, false, false, true}) && q.rate_limited == 2U;
}(), "a window that starts at time 0 holds its limit (the C runtime reset it on every call)");

constexpr bool rendered(std::string_view t, std::int32_t arg, std::string_view want, std::size_t cap = 160U) {
    std::array<char, 160> out{};
    const std::size_t n = driver::render(std::span{out}.first(cap), t, arg);
    return n == want.size() && std::string_view(out.data(), n) == want;
}

static_assert(rendered("{\"bri\":%d}", 128, "{\"bri\":128}") && rendered("%d", -2147483647 - 1, "-2147483648") &&
                  rendered("x%dy", 0, "x0y") && rendered("plain", 5, "plain") && rendered("%d", 12, "12", 3U) &&
                  rendered("%d", 123, "", 3U),
              "the argument replaces %d; a body needs room for a terminator");

struct Service {
    std::string_view key, value;
    constexpr bool operator()(std::string_view k, std::string_view &v) const {
        if (k != key) return false;
        v = value;
        return true;
    }
};

static_assert([] {
    haus_driver_spec_t raw = plug();
    put(raw.mdns_txt_key, "app");
    put(raw.mdns_txt_val, "Plug");
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    (void)driver::view(raw, cmds, s);
    const std::string_view name = "shellyplug-1._shelly._tcp.local";
    const bool both = driver::match(s, name, Service{"app", "Plug"});
    const bool value = !driver::match(s, name, Service{"app", "Bulb"}) && !driver::match(s, name, Service{"gen", "Plug"});
    const bool service = !driver::match(s, "lamp._hap._tcp.local", Service{"app", "Plug"});
    s.txtValue = {};
    const bool anyValue = driver::match(s, name, Service{"app", "Bulb"});
    s.service = {};
    return both && value && service && anyValue && !driver::match(s, name, Service{"app", "Plug"});
}(), "mDNS: the service name, then the TXT key and its value when the driver names them");

struct Reply {
    std::string_view body;
    bool ok = true;
    int *calls = nullptr;
    constexpr bool operator()(std::string_view path, std::span<const char> &out) const {
        ++*calls;
        out = body;
        return ok && path == "/status";
    }
};

constexpr bool polled(std::string_view body, std::span<char> out, int &calls, bool allowed = true) {
    const haus_driver_spec_t raw = plug();
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    (void)driver::view(raw, cmds, s);
    haus_json_stream_t stream{};
    return driver::poll(s, allowed, nullptr, 0U, Reply{body, true, &calls}, stream, out);
}

static_assert([] {
    int calls = 0;
    std::array<char, 8> out{};
    const bool value = polled("{\"power\":\"on\",\"x\":1}", out, calls) && out[0] == 'o' && out[1] == 'n' && out[2] == '\0';
    const bool exact = polled("{\"power\":1234567}", out, calls) && out[6] == '7' && out[7] == '\0';
    const bool tooLong = !polled("{\"power\":12345678}", out, calls);
    const bool missing = !polled("{\"other\":1}", out, calls) && polled("{\"power\":1}", {}, calls);
    const bool denied = !polled("{\"power\":1}", out, calls, false) && calls == 5;
    return value && exact && tooLong && missing && denied;
}(), "poll: the state value with its terminator; a value that does not fit fails instead of being cut");

struct Sent {
    std::string_view method, path, body;
    constexpr bool operator()(std::string_view m, std::string_view p, std::string_view b) {
        method = m;
        path = p;
        body = b;
        return true;
    }
};

static_assert([] {
    const haus_driver_spec_t raw = plug();
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    (void)driver::view(raw, cmds, s);
    haus_driver_quota_t q{};
    std::array<char, 160> buffer{};
    Sent sent;
    const bool first = driver::exec(s, true, &q, 1000U, HAUS_DRV_CMD_SET_LEVEL, 128, sent, buffer) &&
                       sent.method == "POST" && sent.path == "/set" && sent.body == "{\"bri\":128}";
    const bool unknown = !driver::exec(s, true, &q, 1000U, HAUS_DRV_CMD_ON, 0, sent, buffer) && q.total_calls == 1U;
    const bool denied = !driver::exec(s, false, &q, 1000U, HAUS_DRV_CMD_SET_LEVEL, 1, sent, buffer) && q.policy_denied == 1U;
    const bool limited = driver::exec(s, true, &q, 2000U, HAUS_DRV_CMD_SET_LEVEL, 64, sent, buffer) &&
                         !driver::exec(s, true, &q, 3000U, HAUS_DRV_CMD_SET_LEVEL, 32, sent, buffer) && q.rate_limited == 1U;
    return first && unknown && denied && limited;
}(), "exec: the command's method, path and body; unknown commands and denied calls are not counted as calls");

/** Views of a valid record; false when the record is invalid. */
bool load(const haus_driver_spec_t *raw, std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> &cmds, driver::Spec &s) {
    return raw != nullptr && driver::view(*raw, cmds, s) && driver::validate(s);
}

} // namespace

extern "C" {

bool haus_driver_validate(const haus_driver_spec_t *spec) {
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    return load(spec, cmds, s);
}

bool haus_driver_match_mdns(const haus_driver_spec_t *spec, const haus_mdns_service_t *svc) {
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    std::string_view name;
    if (spec == nullptr || svc == nullptr || !driver::view(*spec, cmds, s) || !driver::detail::text(svc->service_name, name))
        return false;
    return driver::match(s, name, [svc](std::string_view key, std::string_view &value) {
        const char *v = haus_mdns_txt_find(svc, key.data()); // key views a terminated field of the record
        if (v == nullptr) return false;
        value = v;
        return true;
    });
}

bool haus_driver_poll_state(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                            const haus_net_addr_t *addr, haus_driver_quota_t *quota, uint64_t now_mono_ms,
                            char *out_val, size_t val_cap) {
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    if (!load(spec, cmds, s) || policy == nullptr || addr == nullptr) return false;
    const bool allowed = haus_net_policy_check(policy, addr, s.caps);
    haus_http_response_t resp;
    const auto get = [&](std::string_view path, std::span<const char> &body) {
        // path views the record's terminated probe path
        if (!haus_http_request(policy, addr, "GET", path.data(), nullptr, nullptr, 0U, nullptr,
                               HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) ||
            resp.status_code != 200)
            return false;
        body = std::span<const char>(resp.body, resp.body_len);
        return true;
    };
    haus_json_stream_t stream{};
    const std::span<char> out = out_val != nullptr ? std::span<char>(out_val, val_cap) : std::span<char>{};
    return driver::poll(s, allowed, quota, now_mono_ms, get, stream, out);
}

bool haus_driver_exec_cmd(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                          const haus_net_addr_t *addr, haus_driver_quota_t *quota, uint64_t now_mono_ms,
                          haus_drv_cmd_id_t cmd_id, int32_t arg_value) {
    std::array<driver::Command, HAUS_DRIVER_MAX_CMDS> cmds{};
    driver::Spec s;
    if (!load(spec, cmds, s) || policy == nullptr || addr == nullptr) return false;
    const bool allowed = haus_net_policy_check(policy, addr, s.caps);
    const auto send = [&](std::string_view method, std::string_view path, std::string_view body) {
        haus_http_response_t resp; // method and path view terminated fields of the record
        return haus_http_request(policy, addr, method.data(), path.data(), body.empty() ? nullptr : "application/json",
                                 body.empty() ? nullptr : body.data(), body.size(), nullptr,
                                 HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) &&
               resp.status_code >= 200 && resp.status_code < 300;
    };
    std::array<char, 160> buffer{};
    return driver::exec(s, allowed, quota, now_mono_ms, static_cast<std::uint8_t>(cmd_id), arg_value, send, buffer);
}

} // extern "C"
