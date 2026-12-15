/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the HTTP client: the C ABI build (src/http over platform/posix), the C++
 * API with the embedded record and with host buffers, and the retired C11 code
 * (tests/reference/net/http.c), over real loopback sockets. Two behaviours differ on purpose:
 *   - a status that reaches 100..599 only through int overflow in atoi (4294967496 read as 200)
 *     is refused; every other status is read as atoi reads it;
 *   - a method, path or content type that would change the request head's structure (CR, LF,
 *     spaces, other control characters, a method that is not a token) is refused before
 *     connecting, where the C code sent it.
 * A refused response leaves a zeroed record, where the C code could leave a status and a body;
 * no caller reads a record after a failure.
 */

#include "haus/host/http.hpp"
#include "haus/net/http.hpp"
#include "http/inputs.hpp"
#include "http/peer.hpp"

#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string>
#include <vector>

extern "C" {
bool ref_http_parse_response(const char *raw, size_t raw_len, haus_http_response_t *out);
bool ref_http_request(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *method,
                      const char *path, const char *content_type, const char *body, size_t body_len,
                      const haus_tls_ops_t *tls, uint32_t timeout_ms, haus_http_response_t *out);
bool ref_extract_json_key(const char *json, size_t len, const char *key, char *out, size_t cap);
int ref_net_tcp_connect(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t required_cap,
                        uint32_t timeout_ms);
int ref_net_addr_format(const haus_net_addr_t *addr, char *buf, size_t cap);
bool ref_wled_get_info(const haus_net_policy_t *, const haus_net_addr_t *, char *, size_t, char *, size_t);
bool ref_wled_set_state(const haus_net_policy_t *, const haus_net_addr_t *, bool, uint8_t, const uint8_t[3]);
bool ref_shelly_gen1_set_relay(const haus_net_policy_t *, const haus_net_addr_t *, uint8_t, bool, bool *);
bool ref_shelly_gen2_set_switch(const haus_net_policy_t *, const haus_net_addr_t *, uint8_t, bool, bool *);
bool ref_shelly_gen2_get_info(const haus_net_policy_t *, const haus_net_addr_t *, char *, size_t, char *, size_t);
}

namespace {

using httptest::Random;
using httptest::Tls;
namespace http = haus::http;

uint64_t gSeed = 0, gOps = 0;
uint64_t gParsed = 0, gRefused = 0, gWrapped = 0, gInjections = 0, gRequests = 0, gHostMore = 0, gDevices = 0,
         gV6 = 0;

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "http differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

bool same(const haus_http_response_t &a, const haus_http_response_t &b) {
    return a.status_code == b.status_code && a.body_len == b.body_len &&
           std::memcmp(a.body, b.body, a.body_len + 1U) == 0;
}

bool zeroed(const haus_http_response_t &r) {
    static const haus_http_response_t zero{};
    return std::memcmp(&r, &zero, sizeof r) == 0;
}

/** Whether atoi overflows on the status the C code would read (it is then undefined). */
bool wraps(std::string_view raw, bool *intoRange = nullptr) {
    const size_t sp = raw.find_first_of(std::string_view{" \0", 2});
    if (sp == std::string_view::npos || raw[sp] != ' ') return false;
    size_t i = sp + 1U;
    while (i < raw.size() && (raw[i] == ' ' || (raw[i] >= '\t' && raw[i] <= '\r'))) ++i;
    bool negative = false;
    if (i < raw.size() && (raw[i] == '+' || raw[i] == '-')) negative = raw[i++] == '-';
    uint64_t v = 0;
    for (; i < raw.size() && raw[i] >= '0' && raw[i] <= '9'; ++i) {
        v = v * 10U + static_cast<uint64_t>(raw[i] - '0');
        if (v > (1ULL << 40U)) return true;
    }
    const bool over = negative ? v > 2147483648ULL : v > 2147483647ULL;
    if (over && intoRange != nullptr) {
        const auto truncated = static_cast<int32_t>(static_cast<uint32_t>(negative ? 0U - v : v));
        *intoRange = truncated >= 100 && truncated <= 599;
    }
    return over;
}

bool token(std::string_view m) {
    if (m.empty()) return false;
    for (const char c : m) {
        const bool alnum = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
        if (!alnum && std::string_view{"!#$%&'*+-.^_`|~"}.find(c) == std::string_view::npos) return false;
    }
    return true;
}
bool control(char c) { return static_cast<unsigned char>(c) < 0x20U || c == 0x7F; }
bool safe(const httptest::Request &q, size_t bodyLen) {
    if (!token(q.method) || q.path.empty() || q.path[0] != '/') return false;
    for (const char c : q.path)
        if (c == ' ' || control(c)) return false;
    if (bodyLen > 0U && q.hasType)
        for (const char c : q.type)
            if (control(c) && c != '\t') return false;
    return true;
}

void parseOp(Random &rng) {
    const std::string raw = httptest::response(rng, httptest::body(rng));
    haus_http_response_t a, c, r;
    std::memset(&a, rng.byte(), sizeof a);
    std::memset(&c, rng.byte(), sizeof c);
    const bool oa = haus_http_parse_response(raw.data(), raw.size(), &a);
    const bool oc = http::parseResponse(raw, c.status_code, c.body, c.body_len);
    check(oa == oc && c.status_code == a.status_code && c.body_len == a.body_len &&
              std::memcmp(c.body, a.body, a.body_len + 1U) == 0,
          "parse: C ABI and C++");
    std::vector<char> hb(raw.size() + 1U);
    int hs = 0;
    size_t hl = 0;
    const bool oh = http::parseResponse(raw, hs, hb, hl);
    check(oh == oa && (!oa || (hs == a.status_code && a.body_len == std::min<size_t>(hl, HAUS_HTTP_MAX_BODY - 1U) &&
                               std::memcmp(hb.data(), a.body, a.body_len) == 0)),
          "parse: the host keeps the whole body, the record its first 4095 bytes");
    gHostMore += oa && hl > a.body_len;
    bool intoRange = false;
    if (wraps(raw, &intoRange)) {
        check(!oa, "a status beyond int is refused");
        gWrapped += intoRange;
        return;
    }
    std::memset(&r, 0, sizeof r);
    const bool orr = ref_http_parse_response(raw.c_str(), raw.size(), &r); // the C code read up to a NUL after
    check(oa == orr, "parse: result");
    check(oa ? same(a, r) : zeroed(a), "parse: the record (zeroed when refused)");
    (oa ? gParsed : gRefused)++;
}

haus_net_addr_t address(Random &rng) {
    uint8_t b[16];
    for (uint8_t &v : b) v = static_cast<uint8_t>(rng.byte());
    const uint16_t port = static_cast<uint16_t>(rng.below(0x10000U));
    switch (rng.below(5)) {
    case 0: return haus_addr_ipv4(b[0], b[1], b[2], b[3], port);
    case 1: b[0] = 0xFE, b[1] = 0x80; return haus_addr_ipv6(b, rng.chance(3) ? 0U : rng.below(100000U), port);
    case 2: {
        haus_net_addr_t a = haus_addr_ipv4(b[0], b[1], b[2], b[3], port);
        if (rng.chance(4)) a.family = HAUS_ADDR_NONE;
        return a;
    }
    default: return haus_addr_ipv6(b, rng.below(3), port);
    }
}

/** The request head as the C code wrote it (its snprintf, copied). */
std::string mirror(const haus_net_addr_t &addr, const httptest::Request &q, size_t bodyLen) {
    char host[64];
    if (ref_net_addr_format(&addr, host, sizeof host) <= 0) return {};
    const bool v6 = addr.family == HAUS_ADDR_IPV6;
    char req[2048];
    const int n = bodyLen > 0U
                      ? std::snprintf(req, sizeof req,
                                      "%s %s HTTP/1.1\r\nHost: %s%s%s:%u\r\nContent-Type: %s\r\n"
                                      "Content-Length: %zu\r\nConnection: close\r\n\r\n",
                                      q.method.c_str(), q.path.c_str(), v6 ? "[" : "", host, v6 ? "]" : "",
                                      static_cast<unsigned>(addr.port), q.hasType ? q.type.c_str() : "application/json",
                                      bodyLen)
                      : std::snprintf(req, sizeof req, "%s %s HTTP/1.1\r\nHost: %s%s%s:%u\r\nConnection: close\r\n\r\n",
                                      q.method.c_str(), q.path.c_str(), v6 ? "[" : "", host, v6 ? "]" : "",
                                      static_cast<unsigned>(addr.port));
    return n > 0 && static_cast<size_t>(n) < sizeof req ? std::string(req, static_cast<size_t>(n)) : std::string{};
}

void formatOp(Random &rng) {
    const httptest::Request q = httptest::request(rng);
    const haus_net_addr_t addr = address(rng);
    const size_t bodyLen = rng.chance(3) ? 0U : rng.below(100000U);
    const std::string want = safe(q, bodyLen) ? mirror(addr, q, bodyLen) : std::string{};
    size_t cap = HAUS_HTTP_MAX_HEAD;
    if (rng.chance(4)) cap = want.empty() ? rng.below(200) : want.size() + rng.below(2);
    std::vector<char> a(cap + 1U, 'x'), c(cap + 1U, 'x');
    const size_t na = haus_http_format_request(&addr, q.method.c_str(), q.path.c_str(), q.typeArg(), bodyLen, a.data(), cap);
    const size_t nc = http::formatRequest(addr, q.method, q.path, q.hasType ? std::string_view{q.type} : http::kJson,
                                          bodyLen, std::span<char>{c.data(), cap});
    check(na == nc && a == c, "format: C ABI and C++");
    if (want.empty()) check(na == 0U && (cap == 0U || a[0] == '\0'), "format: refused");
    else if (want.size() < cap)
        check(na == want.size() && std::memcmp(a.data(), want.data(), na) == 0 && a[na] == '\0', "format: the C11 head");
    else check(na == 0U && a[cap - 1U] == '\0', "format: too long, cut with a terminator");
    check(a[cap] == 'x', "format: nothing past the buffer");
}

void jsonOp(Random &rng) {
    static constexpr std::array<std::string_view, 7> keys = {"mac", "name", "ison", "was_on", "id", "ma", ""};
    const std::string body = httptest::json(rng);
    const std::string key(rng.pick(keys));
    const size_t cap = rng.below(48);
    const bool none = rng.chance(10);
    std::array<char, 48> r{}, c{};
    r.fill(rng.byte());
    c = r;
    const bool orr = ref_extract_json_key(body.data(), body.size(), key.c_str(), none ? nullptr : r.data(), cap);
    const bool oc = http::jsonValue(body, key.c_str(), none ? std::span<char>{} : std::span<char>{c.data(), cap});
    check(orr == oc && r == c, "JSON reply values");
}

/** The scripted TLS peer as a stream, sending as haus_net_send_all does. */
struct TlsStream {
    Tls &t;
    bool sendAll(std::span<const char> b) {
        for (size_t sent = 0; sent < b.size();) {
            const int n = Tls::onSend(&t, reinterpret_cast<const uint8_t *>(b.data()) + sent, b.size() - sent);
            if (n <= 0) return false;
            sent += static_cast<size_t>(n);
        }
        return true;
    }
    int recvSome(std::span<char> b) { return Tls::onRecv(&t, reinterpret_cast<uint8_t *>(b.data()), b.size()); }
};
bool streamSend(void *ctx, const uint8_t *buf, size_t len) {
    TlsStream s{Tls::self(ctx)};
    return s.sendAll({reinterpret_cast<const char *>(buf), len});
}

Tls script(Random &rng, const httptest::Listener *listener) {
    Tls t;
    t.listener = listener;
    t.handshake = rng.chance(14) ? -1 : 0;
    if (rng.chance(5))
        for (uint32_t i = 1U + rng.below(4); i > 0; --i) t.sendLimits.push_back(rng.chance(6) ? -static_cast<int>(rng.below(2)) : 1 + static_cast<int>(rng.below(64)));
    if (rng.chance(8)) t.failAt = rng.below(1100); // in the head or in the body
    do t.reply = httptest::response(rng, rng.chance(3) ? httptest::json(rng) : httptest::body(rng));
    while (wraps(t.reply)); // the C code is undefined there; parseOp covers it
    for (size_t total = 0; total < t.reply.size() + 1U;) {
        const int step = rng.chance(40) ? -static_cast<int>(rng.below(2)) : 1 + static_cast<int>(rng.below(rng.chance(2) ? 16U : 1500U));
        t.steps.push_back(step);
        total += step > 0 ? static_cast<size_t>(step) : 0U;
        if (t.steps.size() > 400U) break;
    }
    return t;
}

void requestOp(Random &rng, const httptest::Listener &v4, const httptest::Listener *v6) {
    const httptest::Request q = httptest::request(rng);
    const bool six = v6 != nullptr && rng.chance(3);
    static constexpr uint8_t kLoopback[16] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1};
    haus_net_addr_t addr = six ? haus_addr_ipv6(kLoopback, 0U, v6->port) : haus_addr_ipv4(127, 0, 0, 1, v4.port);
    if (rng.chance(30)) addr.port = 0;
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    policy.allow_loopback = !rng.chance(12);
    if (rng.chance(20)) policy.allowed_caps &= ~static_cast<uint32_t>(HAUS_NET_CAP_HTTPS);
    const Tls base = script(rng, six ? v6 : &v4);
    Tls ref = base.fresh(), port = base.fresh();
    const haus_tls_ops_t rops = ref.ops(), pops = port.ops();
    haus_http_response_t rr, pr;
    std::memset(&rr, rng.byte(), sizeof rr);
    std::memset(&pr, rng.byte(), sizeof pr);
    const bool orr = ref_http_request(&policy, &addr, q.method.c_str(), q.path.c_str(), q.typeArg(), q.bodyArg(),
                                      q.bodyLen, &rops, 2000U, &rr);
    const bool op = haus_http_request(&policy, &addr, q.method.c_str(), q.path.c_str(), q.typeArg(), q.bodyArg(),
                                      q.bodyLen, &pops, 2000U, &pr);
    const size_t bodyLen = q.hasBody && q.bodyLen > 0U ? q.bodyLen : 0U;
    char head[HAUS_HTTP_MAX_HEAD];
    const size_t headLen = haus_http_format_request(&addr, q.method.c_str(), q.path.c_str(), q.typeArg(), bodyLen, head, sizeof head);
    if (headLen == 0U) {
        check(!op && port.handshakes == 0 && port.sent.empty() && zeroed(pr), "a refused request does not connect");
        check(!safe(q, bodyLen) || ref.sent.empty(), "a head too long was not sent by the C code either");
        gInjections += !safe(q, bodyLen) && !ref.sent.empty();
        return;
    }
    check(op == orr, "request: result");
    check(port.sent == ref.sent, "request: bytes sent");
    check(port.sni == ref.sni && port.handshakes == ref.handshakes && port.closes == ref.closes, "request: TLS calls");
    check(op ? same(pr, rr) : zeroed(pr), "request: the record (zeroed when refused)");
    gV6 += six;
    ++gRequests;
    if (port.handshakes == 0 || base.handshake != 0) return;
    // Once connected, the stream ABI and the host buffers over the same script agree.
    Tls s = base.fresh();
    const haus_http_stream_t stream{&s, streamSend, Tls::onRecv};
    haus_http_response_t sr;
    const bool os = haus_http_exchange(&stream, &addr, q.method.c_str(), q.path.c_str(), q.typeArg(), q.bodyArg(), q.bodyLen, &sr);
    check(os == op && s.sent == port.sent && (os ? same(sr, pr) : zeroed(sr)), "the stream exchange equals the request");
    Tls h = base.fresh();
    TlsStream hs{h};
    http::HostExchange host(64U * 1024U);
    const bool oh = host.run(hs, std::span<const char>{head, headLen}, bodyLen > 0U ? std::span<const char>{q.body.data(), bodyLen} : std::span<const char>{});
    check(!op || (oh && host.status() == pr.status_code && host.body().substr(0, pr.body_len) == std::string_view{pr.body, pr.body_len}),
          "the host keeps what the record keeps");
    gHostMore += oh && (!op || host.body().size() > pr.body_len);
}

/** A connection gets the send and receive timeouts asked for, or 3 s for 0, like the C code's. */
void timeoutOp(Random &rng, const httptest::Listener &listener) {
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    policy.allow_loopback = true;
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, listener.port);
    const uint32_t asked = rng.chance(3) ? 0U : 100U * (1U + rng.below(100));
    const uint32_t want = asked != 0U ? asked : HAUS_HTTP_DEFAULT_TIMEOUT_MS;
    for (const bool ref : {true, false}) {
        const int fd = ref ? ref_net_tcp_connect(&policy, &addr, HAUS_NET_CAP_HTTP, asked)
                           : haus_net_tcp_connect(&policy, &addr, HAUS_NET_CAP_HTTP, asked);
        check(fd >= 0, "a loopback connection");
        for (const int option : {SO_RCVTIMEO, SO_SNDTIMEO}) {
            timeval tv{};
            socklen_t len = sizeof tv;
            check(getsockopt(fd, SOL_SOCKET, option, &tv, &len) == 0, "getsockopt");
            // Within 10 ms: Linux keeps socket timeouts in jiffies.
            const auto got = static_cast<int64_t>(tv.tv_sec) * 1000 + tv.tv_usec / 1000;
            check(got + 10 >= static_cast<int64_t>(want) && got <= static_cast<int64_t>(want) + 10, "socket timeouts");
        }
        haus_platform_close(fd);
        const int peer = listener.next(2000);
        if (peer >= 0) close(peer);
    }
    haus_net_policy_t closed = policy;
    closed.allow_loopback = false;
    haus_net_addr_t zero = addr;
    zero.port = 0;
    check(haus_net_tcp_connect(&closed, &addr, HAUS_NET_CAP_HTTP, 0U) < 0 &&
              haus_net_tcp_connect(&policy, &zero, HAUS_NET_CAP_HTTP, 0U) < 0 &&
              haus_net_tcp_connect(nullptr, &addr, HAUS_NET_CAP_HTTP, 0U) < 0,
          "refused connections");
}

void deviceOp(Random &rng, httptest::Server &srv, const haus_net_addr_t &addr) {
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    policy.allow_loopback = true;
    std::string reply;
    do reply = rng.chance(4) ? httptest::response(rng, httptest::json(rng))
                             : "HTTP/1.1 " + std::string(rng.chance(8) ? "404" : "200") + " OK\r\nContent-Type: application/json\r\n\r\n" + httptest::json(rng);
    while (wraps(reply));
    std::array<char, 48> r1{}, r2{}, p1{}, p2{};
    r1.fill(rng.byte());
    r2.fill(rng.byte());
    p1 = r1;
    p2 = r2;
    const size_t c1 = rng.below(48), c2 = rng.below(48);
    const bool n1 = rng.chance(8), n2 = rng.chance(8);
    bool rf = rng.chance(2), pf = rf;
    const bool on = rng.chance(2), noFlag = rng.chance(8);
    const auto index = static_cast<uint8_t>(rng.below(256));
    const uint8_t rgb[3] = {static_cast<uint8_t>(rng.byte()), static_cast<uint8_t>(rng.byte()), static_cast<uint8_t>(rng.byte())};
    const uint8_t *colour = rng.chance(2) ? rgb : nullptr;
    const uint32_t kind = rng.below(5);
    const auto call = [&](bool ref, char *a, char *b, bool *flag) {
        char *x = n1 ? nullptr : a, *y = n2 ? nullptr : b;
        bool *f = noFlag ? nullptr : flag;
        switch (kind) {
        case 0: return ref ? ref_wled_get_info(&policy, &addr, x, c1, y, c2) : haus_wled_get_info(&policy, &addr, x, c1, y, c2);
        case 1: return ref ? ref_wled_set_state(&policy, &addr, on, index, colour) : haus_wled_set_state(&policy, &addr, on, index, colour);
        case 2: return ref ? ref_shelly_gen1_set_relay(&policy, &addr, index, on, f) : haus_shelly_gen1_set_relay(&policy, &addr, index, on, f);
        case 3: return ref ? ref_shelly_gen2_set_switch(&policy, &addr, index, on, f) : haus_shelly_gen2_set_switch(&policy, &addr, index, on, f);
        default: return ref ? ref_shelly_gen2_get_info(&policy, &addr, x, c1, y, c2) : haus_shelly_gen2_get_info(&policy, &addr, x, c1, y, c2);
        }
    };
    srv.expect(reply);
    const bool orr = call(true, r1.data(), r2.data(), &rf);
    const std::string rreq = srv.take();
    srv.expect(reply);
    const bool op = call(false, p1.data(), p2.data(), &pf);
    const std::string preq = srv.take();
    check(orr == op && rreq == preq && r1 == p1 && r2 == p2 && rf == pf, "WLED and Shelly calls");
    ++gDevices;
}

} // namespace

int main() {
    std::signal(SIGPIPE, SIG_IGN);
    const httptest::Listener tls4(false), tls6(true);
    httptest::Server srv4(false), srv6(true);
    check(tls4.port != 0 && srv4.port() != 0, "IPv4 loopback listeners");
    const bool v6 = tls6.port != 0 && srv6.port() != 0;
    static constexpr uint8_t kLoopback[16] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1};
    for (gSeed = 1; gSeed <= 400; ++gSeed) {
        Random rng{gSeed * 0x9e3779b97f4a7c15ULL + 7U};
        for (int i = 0; i < 100; ++i, gOps += 3) {
            parseOp(rng);
            formatOp(rng);
            jsonOp(rng);
        }
        for (int i = 0; i < 10; ++i, ++gOps) requestOp(rng, tls4, v6 ? &tls6 : nullptr);
        timeoutOp(rng, tls4);
        ++gOps;
        for (int i = 0; i < 2; ++i, ++gOps) {
            const bool six = v6 && rng.chance(3);
            deviceOp(rng, six ? srv6 : srv4, six ? haus_addr_ipv6(kLoopback, 0U, srv6.port()) : haus_addr_ipv4(127, 0, 0, 1, srv4.port()));
        }
    }
    check(gParsed > 0U && gRefused > 0U && gWrapped > 0U && gInjections > 0U && gRequests > 0U && gHostMore > 0U && gDevices > 0U,
          "every path was reached");
    std::printf("http differential passed: %llu operations; C ABI == C++ == host == C11 (parse, heads, requests over "
                "loopback with scripted TLS, WLED and Shelly calls over sockets); %llu parsed, %llu refused; %llu "
                "statuses refused that wrap into range in atoi; %llu unsafe heads refused that the C code sent; %llu "
                "requests (%llu over IPv6%s); %llu device calls; host kept more %llu times\n",
                static_cast<unsigned long long>(gOps), static_cast<unsigned long long>(gParsed),
                static_cast<unsigned long long>(gRefused), static_cast<unsigned long long>(gWrapped),
                static_cast<unsigned long long>(gInjections), static_cast<unsigned long long>(gRequests),
                static_cast<unsigned long long>(gV6), v6 ? "" : ", IPv6 loopback unavailable",
                static_cast<unsigned long long>(gDevices), static_cast<unsigned long long>(gHostMore));
    return 0;
}
