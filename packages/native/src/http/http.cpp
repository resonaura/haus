/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the HTTP client (haus/net/http.h) over haus/net/http.hpp and haus/platform/net.h. */

#include "haus/net/http.hpp"
#include "haus/platform/net.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>

namespace {

namespace http = haus::http;
namespace net = haus::net;

constexpr std::string_view text(const char *s) { return s != nullptr ? std::string_view{s} : std::string_view{}; }

/** One request: its head and its body (none when the body is NULL or empty). */
struct Request {
    std::array<char, HAUS_HTTP_MAX_HEAD> head{};
    std::size_t length = 0U;
    std::span<const char> body;
    constexpr std::span<const char> line() const { return std::span{head}.first(length); }
};

constexpr bool prepare(const haus_net_addr_t &addr, const char *method, const char *path, const char *contentType,
                       const char *body, std::size_t bodyLen, Request &r) {
    if (body != nullptr && bodyLen > 0U) r.body = {body, bodyLen};
    const std::string_view type = contentType != nullptr ? text(contentType) : http::kJson;
    r.length = http::formatRequest(addr, text(method), text(path), type, r.body.size(), r.head);
    return r.length > 0U;
}

/** A replayed response, received a few bytes at a time, recording what was sent. */
struct Script {
    std::array<char, 256> sent{};
    std::size_t sentLength = 0U;
    std::string_view reply;
    std::size_t at = 0U;
    std::size_t chunk = 3U;
    int failAt = -1; // receive call that fails
    int calls = 0;
    std::size_t overclaim = 0U;

    constexpr bool sendAll(std::span<const char> b) {
        for (const char c : b) sent[sentLength++] = c;
        return true;
    }
    constexpr int recvSome(std::span<char> b) {
        if (calls++ == failAt) return -1;
        const std::size_t n = std::min({chunk, b.size(), reply.size() - at});
        for (std::size_t i = 0; i < n; ++i) b[i] = reply[at + i];
        at += n;
        return static_cast<int>(n + (n > 0U ? overclaim : 0U));
    }
    constexpr std::string_view output() const { return {sent.data(), sentLength}; }
};

constexpr std::string_view head(const haus_net_addr_t &addr, std::string_view method, std::string_view path,
                                std::string_view type, std::size_t bodyLen, std::span<char> out) {
    return {out.data(), http::formatRequest(addr, method, path, type, bodyLen, out)};
}

constexpr haus_net_addr_t kLamp = net::ipv4(192, 168, 1, 60, 80);
constexpr haus_net_addr_t kLinkLocal = net::ipv6(std::array<std::uint8_t, 16>{0xFE, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1}, 7U, 8080U);

static_assert([] {
    std::array<char, HAUS_HTTP_MAX_HEAD> out{};
    return head(kLamp, "GET", "/json/info", http::kJson, 0U, out) ==
               "GET /json/info HTTP/1.1\r\nHost: 192.168.1.60:80\r\nConnection: close\r\n\r\n" &&
           head(kLinkLocal, "POST", "/rpc/Switch.Set", http::kJson, 21U, out) ==
               "POST /rpc/Switch.Set HTTP/1.1\r\nHost: [fe80:0:0:0:0:0:0:1%7]:8080\r\nContent-Type: application/json\r\n"
               "Content-Length: 21\r\nConnection: close\r\n\r\n" &&
           head(kLamp, "GET", "/", "a\r\nb", 0U, out).size() > 0U && // no body: the type is not sent
           head(kLamp, "PUT", "/", "text/plain;\tq=1", 1U, out).size() > 0U;
}(), "request heads: exact bytes, brackets and zone for IPv6, body headers only with a body");

static_assert([] {
    std::array<char, HAUS_HTTP_MAX_HEAD> out{};
    for (const std::string_view method : {"", "GE T", "GET\r\nX: y", "G\x01T", "GET/"})
        if (http::formatRequest(kLamp, method, "/", http::kJson, 0U, out) != 0U || out[0] != '\0') return false;
    for (const std::string_view path : {"", "x", "/a b", "/a\r\nX: y", "/\x7F", "/a\tb"})
        if (http::formatRequest(kLamp, "GET", path, http::kJson, 0U, out) != 0U) return false;
    haus_net_addr_t none = kLamp;
    none.family = HAUS_ADDR_NONE;
    return http::formatRequest(kLamp, "POST", "/", "a\r\nInjected: 1", 4U, out) == 0U &&
           http::formatRequest(none, "GET", "/", http::kJson, 0U, out) == 0U;
}(), "a method, path, content type or address that would change the head's structure is refused");

static_assert([] {
    std::array<char, HAUS_HTTP_MAX_HEAD> out{};
    const std::size_t length = http::formatRequest(kLamp, "GET", "/json/info", http::kJson, 0U, out);
    std::array<char, 128> buffer{};
    std::array<char, 800> path{};
    path[0] = '/';
    for (std::size_t i = 1; i < path.size(); ++i) path[i] = 'a';
    return http::formatRequest(kLamp, "GET", "/json/info", http::kJson, 0U, std::span{buffer}.first(length + 1U)) ==
               length &&
           http::formatRequest(kLamp, "GET", "/json/info", http::kJson, 0U, std::span{buffer}.first(length)) == 0U &&
           buffer[length - 1U] == '\0' &&
           http::formatRequest(kLamp, "GET", std::string_view{path.data(), 720U}, http::kJson, 0U, out) == 0U;
}(), "a head fits only with its terminator; a long path is refused");

constexpr bool parses(std::string_view raw, int status, std::string_view body, std::size_t cap = 64U) {
    std::array<char, 64> buffer{};
    int code = -1;
    std::size_t length = 99U;
    const bool ok = http::parseResponse(raw, code, std::span{buffer}.first(cap), length);
    if (status == 0) return !ok && code == 0 && length == 0U && buffer[0] == '\0';
    return ok && code == status && std::string_view{buffer.data(), length} == body && buffer[length] == '\0';
}

static_assert(parses("HTTP/1.1 200 OK\r\nA: b\r\n\r\nhello", 200, "hello") &&
                  parses("HTTP/1.0 404 Not Found\r\n\r\n", 404, "") &&
                  parses("HTTP/1.1  +201\r\n\r\nx", 201, "x") && parses("HTTP/1.1 \v599x\r\n\r\n", 599, "") &&
                  parses("HTTP/1.1 200 OK\r\n\r\nhello", 200, "hel", 4U) &&
                  parses(std::string_view{"HTTP/1.1 200 OK\r\n\r\na\0b", 22U}, 200, std::string_view{"a\0b", 3U}),
              "responses: status like atoi, the body copied as far as it fits, NULs kept");

static_assert(parses("HTTP/1.1 4294967496 OK\r\n\r\nx", 0, "") && parses("HTTP/1.1 0000000200000\r\n\r\n", 0, "") &&
                  parses("HTTP/1.1 99 X\r\n\r\n", 0, "") && parses("HTTP/1.1 600 X\r\n\r\n", 0, "") &&
                  parses("HTTP/1.1 -200\r\n\r\n", 0, "") && parses("HTTP/2 200 OK\r\n\r\n", 0, "") &&
                  parses("HTTP/1.1 200 OK\n\n", 0, "") && parses("HTTP/1.1\r\n\r\n 200", 0, "") &&
                  parses("HTTP/1.1 2\r\n\r\n", 0, "") && parses("HTTP/1\r\n\r\n", 0, "") &&
                  parses(std::string_view{"HTTP/1.\0 200\r\n\r\n", 16U}, 0, "") &&
                  parses("http/1.1 200 OK\r\n\r\n", 0, ""),
              "refused: a status that only wraps into range, other numbers, protocols and framings");

static_assert([] {
    constexpr std::string_view reply = "HTTP/1.1 200 OK\r\n\r\n{\"ison\":true}";
    Script s;
    s.reply = reply;
    std::array<char, 128> raw{};
    std::size_t got = 0U;
    const std::array<char, 2> body = {'{', '}'};
    if (!http::exchange(s, std::string_view{"HEAD"}, body, raw, got) || got != reply.size() ||
        std::string_view{raw.data(), got} != reply || raw[got] != '\0' || s.output() != "HEAD{}")
        return false;
    Script late;
    late.reply = reply;
    late.failAt = 2;
    if (!http::exchange(late, std::string_view{"H"}, {}, raw, got) || got != 6U || late.output() != "H") return false;
    Script early;
    early.reply = reply;
    early.failAt = 0;
    if (http::exchange(early, std::string_view{"H"}, {}, raw, got) || got != 0U) return false;
    Script full;
    full.reply = reply;
    if (!http::exchange(full, std::string_view{"H"}, {}, std::span{raw}.first(8), got) || got != 7U) return false;
    Script liar;
    liar.reply = reply;
    liar.overclaim = 100U;
    return http::exchange(liar, std::string_view{"H"}, {}, std::span{raw}.first(8), got) && got == 7U;
}(), "an exchange: head then body, reads to the end or a full buffer, an error ends or fails it");

static_assert([] {
    std::array<char, 128> out{};
    const auto is = [&](std::size_t n, std::string_view want) { return std::string_view{out.data(), n} == want; };
    return is(http::wledState(true, 180, std::array<std::uint8_t, 3>{1, 2, 3}, out),
              "{\"on\":true,\"bri\":180,\"seg\":[{\"col\":[[1,2,3]]}]}") &&
           is(http::wledState(false, 0, std::nullopt, out), "{\"on\":false,\"bri\":0}") &&
           is(http::shellyRelay(0, true, out), "/relay/0?turn=on") &&
           is(http::shellyRelay(255, false, out), "/relay/255?turn=off") &&
           is(http::shellySwitch(255, false, out), "{\"id\":255,\"on\":false}") &&
           http::shellySwitch(1, true, std::span{out}.first(5)) == 0U;
}(), "WLED and Shelly payloads");

static_assert([] {
    constexpr std::string_view body = "{\"mac\":\"aa:bb\",\"name\":\"Lamp\",\"ison\":true}";
    std::array<char, 16> out{};
    if (!http::jsonValue(body, "name", out) || std::string_view{out.data()} != "Lamp") return false;
    if (!http::jsonValue(body, "name", std::span{out}.first(3)) || std::string_view{out.data()} != "La") return false;
    if (http::jsonValue(body, "nam", out) || !http::jsonValue(body, "mac", {})) return false;
    return http::jsonValue(body, "ison", out) && http::isTrue(out) && !http::isTrue(std::string_view{"trueish"});
}(), "reply values: found, truncated, absent; true only for the literal");

/** A connected socket, through TLS when given. */
struct Socket {
    haus_socket_t fd;
    const haus_tls_ops_t *tls;
    bool sendAll(std::span<const char> b) const {
        return haus_net_send_all(fd, tls, reinterpret_cast<const std::uint8_t *>(b.data()), b.size());
    }
    int recvSome(std::span<char> b) const {
        return haus_net_recv_some(fd, tls, reinterpret_cast<std::uint8_t *>(b.data()), b.size());
    }
};

/** A caller's stream callbacks. */
struct Callbacks {
    const haus_http_stream_t &s;
    bool sendAll(std::span<const char> b) const {
        return s.send_all(s.ctx, reinterpret_cast<const std::uint8_t *>(b.data()), b.size());
    }
    int recvSome(std::span<char> b) const {
        return s.recv_some(s.ctx, reinterpret_cast<std::uint8_t *>(b.data()), b.size());
    }
};

bool parse(std::span<const char> raw, haus_http_response_t &out) {
    return http::parseResponse(raw, out.status_code, out.body, out.body_len);
}

std::span<const char> body(const haus_http_response_t &r) { return {r.body, r.body_len}; }
std::span<char> buffer(char *p, std::size_t cap) { return p != nullptr ? std::span<char>{p, cap} : std::span<char>{}; }

bool get(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *path, haus_http_response_t &resp) {
    return haus_http_request(policy, addr, "GET", path, nullptr, nullptr, 0U, nullptr, HAUS_HTTP_DEFAULT_TIMEOUT_MS,
                             &resp) &&
           resp.status_code == 200;
}

bool post(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *path,
          std::span<const char> payload, haus_http_response_t &resp) {
    return !payload.empty() &&
           haus_http_request(policy, addr, "POST", path, "application/json", payload.data(), payload.size(),
                             nullptr, HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) &&
           resp.status_code == 200;
}

} // namespace

extern "C" {

haus_socket_t haus_net_tcp_connect(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t required_cap,
                                   uint32_t timeout_ms) {
    if (policy == nullptr || addr == nullptr || !net::allowed(*policy, *addr, required_cap) || addr->port == 0U)
        return HAUS_INVALID_SOCKET;
    return haus_platform_tcp_open(addr, timeout_ms != 0U ? timeout_ms : HAUS_HTTP_DEFAULT_TIMEOUT_MS);
}

bool haus_net_send_all(haus_socket_t fd, const haus_tls_ops_t *tls, const uint8_t *buf, size_t len) {
    if (buf == nullptr) return len == 0U;
    size_t sent = 0U;
    while (sent < len) {
        const int n = tls != nullptr ? tls->send_tls(tls->tls_ctx, buf + sent, len - sent)
                                     : haus_platform_send(fd, buf + sent, len - sent);
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

int haus_net_recv_some(haus_socket_t fd, const haus_tls_ops_t *tls, uint8_t *buf, size_t cap) {
    if (buf == nullptr && cap > 0U) return -1;
    return tls != nullptr ? tls->recv_tls(tls->tls_ctx, buf, cap) : haus_platform_recv(fd, buf, cap);
}

size_t haus_http_format_request(const haus_net_addr_t *addr, const char *method, const char *path,
                                const char *content_type, size_t body_len, char *out, size_t cap) {
    if (out == nullptr || cap == 0U) return 0U;
    if (addr == nullptr || method == nullptr || path == nullptr) {
        out[0] = '\0';
        return 0U;
    }
    const std::string_view type = content_type != nullptr ? text(content_type) : http::kJson;
    return http::formatRequest(*addr, method, path, type, body_len, std::span<char>{out, cap});
}

bool haus_http_parse_response(const char *raw, size_t raw_len, haus_http_response_t *out) {
    if (out == nullptr) return false;
    *out = haus_http_response_t{};
    if (raw == nullptr) return false;
    return parse({raw, raw_len}, *out);
}

bool haus_http_exchange(const haus_http_stream_t *stream, const haus_net_addr_t *addr, const char *method,
                        const char *path, const char *content_type, const char *body, size_t body_len,
                        haus_http_response_t *out) {
    if (stream == nullptr || stream->send_all == nullptr || stream->recv_some == nullptr || addr == nullptr ||
        out == nullptr)
        return false;
    *out = haus_http_response_t{};
    Request r;
    if (!prepare(*addr, method, path, content_type, body, body_len, r)) return false;
    Callbacks s{*stream};
    char raw[HAUS_HTTP_MAX_RESPONSE];
    std::size_t got = 0U;
    return http::exchange(s, r.line(), r.body, raw, got) && parse({raw, got}, *out);
}

bool haus_http_request(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *method,
                       const char *path, const char *content_type, const char *body, size_t body_len,
                       const haus_tls_ops_t *tls, uint32_t timeout_ms, haus_http_response_t *out) {
    if (policy == nullptr || addr == nullptr || out == nullptr) return false;
    if (tls != nullptr && (tls->connect_tls == nullptr || tls->send_tls == nullptr || tls->recv_tls == nullptr ||
                           tls->close_tls == nullptr))
        return false;
    *out = haus_http_response_t{};
    Request r;
    if (!prepare(*addr, method, path, content_type, body, body_len, r)) return false;
    const haus_socket_t fd =
        haus_net_tcp_connect(policy, addr, tls != nullptr ? HAUS_NET_CAP_HTTPS : HAUS_NET_CAP_HTTP, timeout_ms);
    if (!haus_socket_valid(fd)) return false;
    std::array<char, 64> host{};
    (void)net::format(*addr, host); // the head has it, so it fits
    if (tls != nullptr && tls->connect_tls(tls->tls_ctx, fd, host.data()) != 0) {
        haus_platform_close(fd);
        return false;
    }
    const Socket s{fd, tls};
    char raw[HAUS_HTTP_MAX_RESPONSE];
    std::size_t got = 0U;
    const bool ok = http::exchange(s, r.line(), r.body, raw, got);
    if (tls != nullptr) tls->close_tls(tls->tls_ctx);
    haus_platform_close(fd);
    return ok && parse({raw, got}, *out);
}

bool haus_wled_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr, char *out_mac, size_t mac_cap,
                        char *out_name, size_t name_cap) {
    haus_http_response_t resp;
    if (!get(policy, addr, "/json/info", resp)) return false;
    const bool mac = http::jsonValue(body(resp), "mac", buffer(out_mac, mac_cap));
    (void)http::jsonValue(body(resp), "name", buffer(out_name, name_cap));
    return mac;
}

bool haus_wled_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on, uint8_t brightness,
                         const uint8_t rgb[3]) {
    std::optional<std::array<std::uint8_t, 3>> colour;
    if (rgb != nullptr) colour = std::array<std::uint8_t, 3>{rgb[0], rgb[1], rgb[2]};
    char payload[128];
    const std::size_t n = http::wledState(on, brightness, colour, payload);
    haus_http_response_t resp;
    return post(policy, addr, "/json/state", {payload, n}, resp);
}

bool haus_shelly_gen1_set_relay(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint8_t relay_idx,
                                bool on, bool *out_ison) {
    char path[48];
    (void)http::shellyRelay(relay_idx, on, path); // at most 19 characters
    haus_http_response_t resp;
    char value[16];
    if (!get(policy, addr, path, resp) || !http::jsonValue(body(resp), "ison", value)) return false;
    if (out_ison != nullptr) *out_ison = http::isTrue(value);
    return true;
}

bool haus_shelly_gen2_set_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint8_t switch_id,
                                 bool on, bool *out_was_on) {
    char payload[64];
    const std::size_t n = http::shellySwitch(switch_id, on, payload);
    haus_http_response_t resp;
    char value[16];
    if (!post(policy, addr, "/rpc/Switch.Set", {payload, n}, resp) || !http::jsonValue(body(resp), "was_on", value))
        return false;
    if (out_was_on != nullptr) *out_was_on = http::isTrue(value);
    return true;
}

bool haus_shelly_gen2_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr, char *out_id,
                               size_t id_cap, char *out_mac, size_t mac_cap) {
    haus_http_response_t resp;
    if (!get(policy, addr, "/rpc/Shelly.GetDeviceInfo", resp)) return false;
    const bool id = http::jsonValue(body(resp), "id", buffer(out_id, id_cap));
    const bool mac = http::jsonValue(body(resp), "mac", buffer(out_mac, mac_cap));
    return id && mac;
}

} // extern "C"
