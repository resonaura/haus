/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The regional LAN drivers' C ABI over haus/net/lan.hpp, the platform's UDP and TCP and HTTP. */

#include "haus/net/lan.h"
#include "haus/net/http.h"
#include "haus/net/lan.hpp"
#include "haus/platform/net.h"

#include <array>
#include <cstring>
#include <limits>
#include <optional>
#include <span>
#include <string_view>

namespace {

using namespace haus;

template <std::size_t N> constexpr bool same(std::span<const char> got, std::size_t n, const char (&want)[N]) {
    if (n != N - 1U || got[n] != '\0') return false;
    for (std::size_t i = 0; i < n; ++i)
        if (got[i] != want[i]) return false;
    return true;
}

template <std::size_t Cap, class Build> constexpr bool builds(Build build, const auto &want) {
    std::array<char, Cap> out{};
    const std::size_t n = build(std::span<char>{out});
    return same(out, n, want);
}

template <std::size_t Cap, class Build> constexpr bool refused(Build build) {
    std::array<char, Cap> out{};
    out.fill('x');
    return build(std::span<char>{out}) == 0U && out[Cap - 1U] == '\0';
}

constexpr std::int64_t kMin = std::numeric_limits<std::int64_t>::min(), kMax = std::numeric_limits<std::int64_t>::max();
static_assert(wire::integer("-9223372036854775808") == kMin && wire::integer("-9223372036854775809") == kMin &&
                  wire::integer("9223372036854775807") == kMax && wire::integer("9223372036854775808") == kMax,
              "strtol saturates at the limits");
static_assert(wire::integer(" \t\n+12x") == 12 && wire::integer("-0") == 0 && !wire::integer("+") &&
              !wire::integer("- 1") && !wire::integer("") && !wire::integer("x1"));
static_assert(wire::cstr(std::string_view{"ab\0c", 4}) == "ab" && wire::cstr("abc") == "abc");

static_assert(builds<64>([](auto o) { return lan::goveeTurn(o, true); }, R"({"msg":{"cmd":"turn","data":{"value":1}}})"));
static_assert(builds<42>([](auto o) { return lan::goveeTurn(o, false); }, R"({"msg":{"cmd":"turn","data":{"value":0}}})"));
static_assert(refused<41>([](auto o) { return lan::goveeTurn(o, false); }), "the text and its terminator must fit");
static_assert(builds<96>([](auto o) { return lan::goveeBrightness(o, 0U); }, R"({"msg":{"cmd":"brightness","data":{"value":1}}})"));
static_assert(builds<96>([](auto o) { return lan::goveeBrightness(o, 255U); },
                         R"({"msg":{"cmd":"brightness","data":{"value":100}}})"));
static_assert(builds<160>([](auto o) { return lan::goveeColor(o, 255U, 0U, 7U, 65535U); },
                          R"({"msg":{"cmd":"colorwc","data":{"color":{"r":255,"g":0,"b":7},"colorTemInKelvin":65535}}})"));

constexpr auto scan = lan::goveeScan(R"({"msg":{"cmd":"scan","data":{"ip":"10.0.0.4","device":"AA:BB","sku":"H6"}}})");
static_assert(scan && scan->ip == "10.0.0.4" && scan->device == "AA:BB" && scan->sku == "H6");
static_assert(!lan::goveeScan(R"({"cmd":"x","ip":"1","device":"2","sku":"3"})"), "a scan reply names scan");
static_assert(!lan::goveeScan(R"({"scan":1,"ip":"","device":"2","sku":"3"})"), "strings are not empty");
static_assert(!lan::goveeScan(R"({"scan":1,"ip":"1","device":"2","sku":"3)"), "strings are closed");
static_assert(!lan::goveeScan(std::string_view{"{\"scan\":1,\"ip\":\"1\",\0\"device\":\"2\",\"sku\":\"3\"}", 41}),
              "a reply ends at its first NUL");
static_assert(lan::goveeScan(R"({"scan":1,"ip" :"0","ip":"1","device":"2","sku":"3"})")->ip == "1",
              "a key is followed by its colon");

constexpr auto status = lan::goveeStatus(R"({"onOff":1,"brightness": 72,"color":{"r":+255,"g":0,"b":9}})");
static_assert(status && status->on && status->brightness == 72U && status->r == 255U && status->b == 9U &&
              status->kelvin == 0U);
static_assert(!lan::goveeStatus(R"({"brightness":10})"), "onOff is required");
static_assert(!lan::goveeStatus(R"({"onOff":2})") && !lan::goveeStatus(R"({"onOff":-1})"), "onOff is 0 or 1");
static_assert(!lan::goveeStatus(R"({"onOff":1,"brightness":300})"), "300 does not fit a byte");
static_assert(!lan::goveeStatus(R"({"onOff":1,"r":-1})") && !lan::goveeStatus(R"({"onOff":0,"colorTemInKelvin":65536})"));
static_assert(lan::goveeStatus(R"({"onOff":0,"brightness":null,"colorTemInKelvin":65535})")->kelvin == 65535U,
              "a field that is not a number stays 0");

constexpr bool kasaRoundTrip() {
    constexpr std::string_view cmd = R"({"system":{"get_sysinfo":{}}})";
    std::array<std::uint8_t, 64> frame{};
    if (lan::kasaFrame(cmd, frame) != 4U + cmd.size() || frame[3] != cmd.size() || frame[4] != (171U ^ '{'))
        return false;
    if (lan::kasaExpected(std::span{frame}.first(3)) != 0U || lan::kasaExpected(frame) != 4U + cmd.size()) return false;
    std::array<std::uint8_t, 64> plain{};
    lan::kasaDecode(std::span{frame}.subspan(4U, cmd.size()), plain);
    for (std::size_t i = 0; i < cmd.size(); ++i)
        if (plain[i] != static_cast<std::uint8_t>(cmd[i])) return false;
    std::array<std::uint8_t, 64> again{};
    lan::kasaEncode(std::span{plain}.first(cmd.size()), again);
    for (std::size_t i = 0; i < cmd.size(); ++i)
        if (again[i] != frame[4U + i]) return false;
    std::array<std::uint8_t, 8> small{};
    return lan::kasaFrame(cmd, small) == 0U && lan::kasaFrame("", frame) == 0U &&
           lan::kasaFrame("abcd", small) == 8U && lan::kasaFrame("abcde", small) == 0U;
}
static_assert(kasaRoundTrip());
static_assert(lan::kasaExpected(std::array<std::uint8_t, 4>{0xFFU, 0xFFU, 0xFFU, 0xFFU}) == 0x100000003ULL,
              "the announced length does not wrap");

static_assert(builds<160>([](auto o) { return lan::sonoffBody(o, "1000ab12", true); },
                          R"({"deviceid":"1000ab12","data":{"switch":"on"}})"));
static_assert(
    [] {
        std::array<char, 160> out{};
        out.fill('x');
        return lan::sonoffBody(out, R"(x","data":{"switch":"on"}})", false) == 0U && out[0] == '\0';
    }(),
    "an id cannot add JSON");
static_assert(!lan::sonoffId("a\\b") && !lan::sonoffId("a\nb") && !lan::sonoffId("\x7F") && lan::sonoffId("") &&
              lan::sonoffId("\xC3\xA9"));
static_assert(lan::sonoffDone(R"({"seq":3,"error":0})") && !lan::sonoffDone(R"({"error":400})"));

static_assert(builds<128>([](auto o) { return lan::wizPilot(o, true, 5U); },
                          R"({"method":"setPilot","params":{"state":true,"dimming":10}})"));
static_assert(builds<128>([](auto o) { return lan::wizPilot(o, false, 200U); },
                          R"({"method":"setPilot","params":{"state":false,"dimming":100}})"));
static_assert(lan::wizDone(R"({"result":{"success":true}})") && !lan::wizDone(R"({"success":false})"));
static_assert(builds<128>([](auto o) { return lan::yeelightPower(o, false); },
                          "{\"id\":1,\"method\":\"set_power\",\"params\":[\"off\",\"smooth\",300]}\r\n"));
static_assert(lan::yeelightDone(R"({"id":1,"result":["ok"]})") && !lan::yeelightDone(R"({"id":1,"error":{}})"));

constexpr bool lifx() {
    std::array<std::uint8_t, lan::kLifxSetPowerSize> p{};
    p.fill(0xAAU);
    lan::lifxSetPower(p, 0x48415553U, true, 250U);
    return p[0] == 42U && p[1] == 0U && p[2] == 0U && p[3] == 0x14U && p[4] == 0x53U && p[7] == 0x48U && p[8] == 0U &&
           p[32] == 117U && p[36] == 0xFFU && p[37] == 0xFFU && p[38] == 250U && p[39] == 0U && p[41] == 0U;
}
static_assert(lifx());

constexpr bool broadlink() {
    std::array<std::uint8_t, lan::kBroadlinkHelloSize> p{};
    lan::broadlinkHello(p, std::array<std::uint8_t, 4>{192U, 168U, 1U, 2U}, 0x3039U);
    std::uint32_t sum = 0xBEAFU;
    for (std::size_t i = 0; i < p.size(); ++i) sum += i == 0x20U || i == 0x21U ? 0U : p[i];
    return p[0x18] == 192U && p[0x1B] == 2U && p[0x1C] == 0x39U && p[0x1D] == 0x30U && p[0x26] == 6U &&
           p[0x20] == (sum & 0xFFU) && p[0x21] == ((sum >> 8U) & 0xFFU);
}
static_assert(broadlink());

static_assert(lan::homewizardPower(R"({"active_power_w":1240.5})") == 1240);
static_assert(lan::homewizardPower(R"({"active_power_w": -350})") == -350, "an export is negative");
static_assert(!lan::homewizardPower(R"({"active_power_w":null})"), "no number is no reading");
static_assert(!lan::homewizardPower(R"({"active_power_w":2147483648})") &&
              lan::homewizardPower(R"({"active_power_w":-2147483648})") == -2147483648LL);

constexpr bool echonet() {
    constexpr std::array<std::uint8_t, 3> aircon{0x01U, 0x30U, 0x01U};
    constexpr std::array<std::uint8_t, 1> on{0x30U};
    std::array<std::uint8_t, 15> f{};
    if (lan::echonetFrame(f, 0x1234U, aircon, 0x61U, 0x80U, on) != 15U) return false;
    if (f[0] != 0x10U || f[2] != 0x12U || f[3] != 0x34U || f[4] != 0x05U || f[6] != 0x01U || f[7] != 0x01U ||
        f[9] != 0x01U || f[10] != 0x61U || f[11] != 1U || f[12] != 0x80U || f[13] != 1U || f[14] != 0x30U)
        return false;
    return lan::echonetFrame(std::span{f}.first(14), 1U, aircon, 0x61U, 0x80U, on) == 0U &&
           lan::echonetFrame(std::span{f}.first(14), 1U, aircon, 0x62U, 0x80U, {}) == 14U;
}
static_assert(echonet());
static_assert(lan::echonetSetDone(std::array<std::uint8_t, 12>{0x10U, 0x81U, 0, 0, 0, 0, 0, 0, 0, 0, 0x71U, 0}) &&
              !lan::echonetSetDone(std::array<std::uint8_t, 11>{0x10U, 0x81U, 0, 0, 0, 0, 0, 0, 0, 0, 0x71U}));

constexpr bool xiaomi() {
    std::array<std::uint8_t, 32> h{};
    lan::xiaomiHello(h);
    std::array<std::uint8_t, 32> reply = h;
    reply[8] = 1U;
    reply[11] = 4U;
    return h[0] == 0x21U && h[3] == 0x20U && h[4] == 0xFFU && h[31] == 0xFFU && lan::xiaomiDevice(reply) == 0x01FFFF04U &&
           !lan::xiaomiDevice(std::span{reply}.first(31));
}
static_assert(xiaomi());

std::string_view text(const char *s) { return s != nullptr ? std::string_view{s} : std::string_view{}; }

std::span<const std::uint8_t> bytes(const char *s, std::size_t n) {
    return {reinterpret_cast<const std::uint8_t *>(s), n};
}

std::string_view chars(std::span<const std::uint8_t> b) { return {reinterpret_cast<const char *>(b.data()), b.size()}; }

/**
 * One datagram to `addr` and, when `rx` is given, the first that comes back (its length).
 * Policy first; IPv4 addresses with a port only.
 */
std::optional<std::size_t> exchange(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                    std::span<const std::uint8_t> tx, uint32_t timeoutMs, std::span<std::uint8_t> rx) {
    if (policy == nullptr || addr == nullptr || tx.empty() || addr->family != HAUS_ADDR_IPV4 || addr->port == 0U ||
        !haus_net_policy_check(policy, addr, HAUS_NET_CAP_HTTP))
        return std::nullopt;
    const haus_socket_t fd = haus_platform_udp_open(addr, timeoutMs);
    if (!haus_socket_valid(fd)) return std::nullopt;
    std::optional<std::size_t> got;
    if (haus_platform_udp_send(fd, addr, tx.data(), tx.size()) == static_cast<int>(tx.size())) {
        if (rx.empty()) {
            got = 0U;
        } else {
            const int n = haus_platform_udp_recv(fd, rx.data(), rx.size());
            if (n > 0) got = static_cast<std::size_t>(n);
        }
    }
    haus_platform_close(fd);
    return got;
}

template <std::size_t N> bool copy(std::string_view v, char (&out)[N]) {
    if (v.size() >= N) return false;
    for (std::size_t i = 0; i < v.size(); ++i) out[i] = v[i];
    out[v.size()] = '\0';
    return true;
}

bool goveeSend(const haus_net_policy_t *policy, const haus_net_addr_t *addr, std::span<const char> body, std::size_t n) {
    return n > 0U && haus_govee_lan_send(policy, addr, body.data(), n);
}

/** One request over TCP and the first bytes back, as a C string in `rx`; their length. */
std::optional<std::size_t> once(const haus_net_policy_t *policy, const haus_net_addr_t *addr, std::string_view tx,
                                uint32_t timeoutMs, std::span<char> rx) {
    const haus_socket_t fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeoutMs);
    if (!haus_socket_valid(fd)) return std::nullopt;
    std::optional<std::size_t> got;
    if (haus_net_send_all(fd, nullptr, reinterpret_cast<const std::uint8_t *>(tx.data()), tx.size())) {
        const int n = haus_net_recv_some(fd, nullptr, reinterpret_cast<std::uint8_t *>(rx.data()), rx.size() - 1U);
        if (n > 0) {
            rx[static_cast<std::size_t>(n)] = '\0';
            got = static_cast<std::size_t>(n);
        }
    }
    haus_platform_close(fd);
    return got;
}

bool get(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *path, uint32_t timeoutMs,
         haus_http_response_t &resp) {
    return haus_http_request(policy, addr, "GET", path, nullptr, nullptr, 0U, nullptr, timeoutMs, &resp) &&
           resp.status_code == 200;
}

} // namespace

extern "C" {

size_t haus_govee_build_turn_json(char *out, size_t cap, bool on) {
    return out != nullptr ? lan::goveeTurn({out, cap}, on) : 0U;
}

size_t haus_govee_build_brightness_json(char *out, size_t cap, uint8_t value) {
    return out != nullptr ? lan::goveeBrightness({out, cap}, value) : 0U;
}

size_t haus_govee_build_colorwc_json(char *out, size_t cap, uint8_t r, uint8_t g, uint8_t b, uint16_t kelvin) {
    return out != nullptr ? lan::goveeColor({out, cap}, r, g, b, kelvin) : 0U;
}

bool haus_govee_parse_scan_reply(const char *json, size_t len, haus_govee_scan_dev_t *out) {
    if (json == nullptr || out == nullptr || len == 0U || len >= 1024U) return false;
    *out = {};
    const auto scan = lan::goveeScan({json, len});
    if (scan && copy(scan->ip, out->ip) && copy(scan->device, out->device) && copy(scan->sku, out->sku)) return true;
    *out = {};
    return false;
}

bool haus_govee_lan_send(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *json, size_t len) {
    if (json == nullptr || len > 1024U) return false;
    return exchange(policy, addr, bytes(json, len), 0U, {}).has_value();
}

bool haus_govee_lan_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on) {
    std::array<char, 96> body{};
    return goveeSend(policy, addr, body, lan::goveeTurn(body, on));
}

bool haus_govee_lan_set_brightness(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint8_t brightness) {
    std::array<char, 96> body{};
    return goveeSend(policy, addr, body, lan::goveeBrightness(body, brightness));
}

bool haus_govee_lan_set_color(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint8_t r, uint8_t g,
                              uint8_t b, uint16_t kelvin) {
    std::array<char, 160> body{};
    return goveeSend(policy, addr, body, lan::goveeColor(body, r, g, b, kelvin));
}

bool haus_govee_lan_query_status(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t timeout_ms,
                                 haus_govee_status_t *out) {
    if (out == nullptr) return false;
    std::memset(out, 0, sizeof *out); // padding too: C callers compare records bytewise
    std::array<std::uint8_t, 511> rx{};
    const auto req = lan::kGoveeStatusRequest;
    const auto got = exchange(policy, addr, bytes(req.data(), req.size()), timeout_ms, rx);
    const auto s = got ? lan::goveeStatus(chars(std::span{rx}.first(*got))) : std::nullopt;
    if (!s) return false;
    out->on = s->on;
    out->brightness = s->brightness;
    out->r = s->r;
    out->g = s->g;
    out->b = s->b;
    out->kelvin = s->kelvin;
    return true;
}

void haus_kasa_xor_encode(const uint8_t *in, uint8_t *out, size_t len) {
    if (in != nullptr && out != nullptr) lan::kasaEncode({in, len}, {out, len});
}

void haus_kasa_xor_decode(const uint8_t *in, uint8_t *out, size_t len) {
    if (in != nullptr && out != nullptr) lan::kasaDecode({in, len}, {out, len});
}

bool haus_tplink_kasa_cmd(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *json_cmd,
                          uint32_t timeout_ms, char *out_json, size_t out_cap) {
    if (out_json == nullptr || out_cap == 0U) return false;
    const std::string_view cmd = text(json_cmd);
    std::array<std::uint8_t, 504> tx{};
    const std::size_t len = cmd.size() <= 500U ? lan::kasaFrame(cmd, tx) : 0U;
    if (len == 0U) return false;
    const haus_socket_t fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeout_ms);
    if (!haus_socket_valid(fd)) return false;
    bool ok = false;
    if (haus_net_send_all(fd, nullptr, tx.data(), len)) {
        std::array<std::uint8_t, 516> rx{};
        std::size_t got = 0U;
        std::uint64_t expected = 0U;
        while (got < rx.size() && (expected == 0U || got < expected)) {
            const int n = haus_net_recv_some(fd, nullptr, rx.data() + got, rx.size() - got);
            if (n <= 0) break;
            got += static_cast<std::size_t>(n);
            if (expected == 0U) expected = lan::kasaExpected(std::span{rx}.first(got));
        }
        if (expected >= 5U && got >= expected && expected - 4U < out_cap) {
            const auto size = static_cast<std::size_t>(expected - 4U);
            lan::kasaDecode(std::span{rx}.subspan(4U, size), {reinterpret_cast<std::uint8_t *>(out_json), size});
            out_json[size] = '\0';
            ok = true;
        }
    }
    haus_platform_close(fd);
    return ok;
}

bool haus_sonoff_lan_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *device_id,
                            bool on, uint32_t timeout_ms) {
    if (device_id == nullptr) return false;
    std::array<char, 160> body{};
    const std::size_t n = lan::sonoffBody(body, device_id, on);
    if (n == 0U) return false;
    haus_http_response_t resp;
    return haus_http_request(policy, addr, "POST", lan::kSonoffPath, "application/json", body.data(), n, nullptr,
                             timeout_ms, &resp) &&
           resp.status_code == 200 && lan::sonoffDone({resp.body, resp.body_len});
}

bool haus_wiz_set_pilot(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on, uint8_t dimming,
                        uint32_t timeout_ms) {
    std::array<char, 128> tx{};
    const std::size_t n = lan::wizPilot(tx, on, dimming);
    std::array<std::uint8_t, 255> rx{};
    const auto got = n > 0U ? exchange(policy, addr, bytes(tx.data(), n), timeout_ms, rx) : std::nullopt;
    return got && lan::wizDone(chars(std::span{rx}.first(*got)));
}

bool haus_yeelight_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                             uint32_t timeout_ms) {
    std::array<char, 128> tx{};
    const std::size_t n = lan::yeelightPower(tx, on);
    std::array<char, 256> rx{};
    const auto got = n > 0U ? once(policy, addr, {tx.data(), n}, timeout_ms, rx) : std::nullopt;
    return got && lan::yeelightDone({rx.data(), *got});
}

size_t haus_lifx_build_set_power(uint8_t out[42], uint32_t source_id, bool on, uint32_t duration_ms) {
    if (out == nullptr) return 0U;
    lan::lifxSetPower(std::span<std::uint8_t, lan::kLifxSetPowerSize>{out, lan::kLifxSetPowerSize}, source_id, on,
                      duration_ms);
    return lan::kLifxSetPowerSize;
}

bool haus_lifx_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on) {
    std::array<std::uint8_t, lan::kLifxSetPowerSize> pkt{};
    lan::lifxSetPower(pkt, 0x48415553U, on, 250U); // source "HAUS"
    return exchange(policy, addr, pkt, 0U, {}).has_value();
}

size_t haus_broadlink_build_hello(uint8_t out[48], const uint8_t local_ip[4], uint16_t local_port) {
    if (out == nullptr || local_ip == nullptr) return 0U;
    lan::broadlinkHello(std::span<std::uint8_t, lan::kBroadlinkHelloSize>{out, lan::kBroadlinkHelloSize},
                        std::span<const std::uint8_t, 4>{local_ip, 4U}, local_port);
    return lan::kBroadlinkHelloSize;
}

bool haus_broadlink_send_hello(const haus_net_policy_t *policy, const haus_net_addr_t *addr) {
    std::array<std::uint8_t, lan::kBroadlinkHelloSize> pkt{};
    lan::broadlinkHello(pkt, std::array<std::uint8_t, 4>{127U, 0U, 0U, 1U}, 0U);
    return exchange(policy, addr, pkt, 0U, {}).has_value();
}

bool haus_homewizard_read_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t timeout_ms,
                                int32_t *out_watts) {
    if (out_watts == nullptr) return false;
    haus_http_response_t resp;
    if (!get(policy, addr, lan::kHomewizardPath, timeout_ms, resp)) return false;
    const auto watts = lan::homewizardPower({resp.body, resp.body_len});
    if (!watts) return false;
    *out_watts = *watts;
    return true;
}

bool haus_blebox_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                           uint32_t timeout_ms) {
    haus_http_response_t resp;
    return get(policy, addr, lan::bleboxPath(on), timeout_ms, resp);
}

size_t haus_echonet_build_frame(uint8_t *out, size_t cap, uint16_t tid, const uint8_t deoj[3], uint8_t esv,
                                uint8_t epc, const uint8_t *edt, uint8_t pdc) {
    if (out == nullptr || deoj == nullptr || (edt == nullptr && pdc > 0U)) return 0U;
    return lan::echonetFrame({out, cap}, tid, std::span<const std::uint8_t, 3>{deoj, 3U}, esv, epc, {edt, pdc});
}

bool haus_echonet_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const uint8_t deoj[3],
                            bool on, uint32_t timeout_ms) {
    if (deoj == nullptr) return false;
    std::array<std::uint8_t, 20> tx{};
    const std::array<std::uint8_t, 1> edt{on ? std::uint8_t{0x30U} : std::uint8_t{0x31U}};
    const std::size_t n = lan::echonetFrame(tx, 1U, std::span<const std::uint8_t, 3>{deoj, 3U}, 0x61U, 0x80U, edt);
    std::array<std::uint8_t, 64> rx{};
    const auto got = exchange(policy, addr, std::span{tx}.first(n), timeout_ms, rx);
    return got && lan::echonetSetDone(std::span{rx}.first(*got));
}

size_t haus_xiaomi_build_hello(uint8_t out[32]) {
    if (out == nullptr) return 0U;
    lan::xiaomiHello(std::span<std::uint8_t, lan::kXiaomiHelloSize>{out, lan::kXiaomiHelloSize});
    return lan::kXiaomiHelloSize;
}

bool haus_xiaomi_miot_ping(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t timeout_ms,
                           uint32_t *out_did) {
    std::array<std::uint8_t, lan::kXiaomiHelloSize> tx{};
    lan::xiaomiHello(tx);
    std::array<std::uint8_t, 64> rx{};
    const auto got = exchange(policy, addr, tx, timeout_ms, rx);
    const auto did = got ? lan::xiaomiDevice(std::span{rx}.first(*got)) : std::nullopt;
    if (!did) return false;
    if (out_did != nullptr) *out_did = *did;
    return true;
}

} // extern "C"
