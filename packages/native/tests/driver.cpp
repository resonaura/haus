/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the haus.driver.v1 runtime: the C ABI over haus/kitsune/driver.hpp
 * against the retired C11 runtime (tests/reference/net/driver.c, linked against the C11 HTTP, mDNS,
 * policy and JSON oracles).
 *   specs  - generated valid and flawed specs. The answers agree, but for paths the HTTP client
 *            refuses to send and for fields without a terminator (the C runtime read past them).
 *   mdns   - services built around the driver's service and TXT entries. TXT keys that match
 *            only by case follow the mDNS fix.
 *   calls  - poll and exec against a loopback HTTP server with scripted replies, clock
 *            histories and policies that deny: results, values, quota counters and the requests
 *            on the wire agree, but for state values that do not fit the caller's buffer.
 *   window - a quota window that starts at time 0.
 */

#include "driver/specs.hpp"
#include "haus/kitsune/driver.h"
#include "haus/net/mdns.h"
#include "haus/policy.h"
#include "net/server.hpp"

#include <cctype>
#include <climits>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <string>
#include <vector>

extern "C" {
bool ref_driver_validate(const haus_driver_spec_t *spec);
bool ref_driver_match_mdns(const haus_driver_spec_t *spec, const haus_mdns_service_t *svc);
bool ref_driver_poll_state(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                           const haus_net_addr_t *addr, haus_driver_quota_t *quota, uint64_t now_mono_ms,
                           char *out_val, size_t val_cap);
bool ref_driver_exec_cmd(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                         const haus_net_addr_t *addr, haus_driver_quota_t *quota, uint64_t now_mono_ms,
                         haus_drv_cmd_id_t cmd_id, int32_t arg_value);
}

namespace {

using namespace drivertest;
using nettest::Server;

uint64_t gSeed = 0;

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "driver differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

struct Stats {
    unsigned specs = 0, valid = 0, pathChars = 0, unterminated = 0;
    unsigned services = 0, matched = 0, byCase = 0, unterminatedNames = 0;
    unsigned polls = 0, execs = 0, requests = 0, cut = 0, denied = 0, limited = 0, unsent = 0;
} gStats;

void specOp(Random &rng) {
    const Made m = make(rng);
    ++gStats.specs;
    check(haus_driver_validate(&m.spec) == m.valid, "validate: the expected answer");
    if (m.flaw == Flaw::kUnterminated) {
        ++gStats.unterminated;
        return;
    }
    check(ref_driver_validate(&m.spec) == m.refValid, "validate: the C runtime's answer");
    if (m.flaw == Flaw::kPathChars) ++gStats.pathChars;
    if (m.valid) ++gStats.valid;
}

bool sameIgnoringCase(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i)
        if (std::tolower(static_cast<unsigned char>(a[i])) != std::tolower(static_cast<unsigned char>(b[i]))) return false;
    return true;
}

std::string flipCase(std::string s) {
    for (char &c : s) c = static_cast<char>(std::isupper(static_cast<unsigned char>(c)) ? std::tolower(c) : std::toupper(c));
    return s;
}

void mdnsOp(Random &rng) {
    ++gStats.services;
    const haus_driver_spec_t s = validSpec(rng);
    const std::string service = s.mdns_service, key = s.mdns_txt_key, value = s.mdns_txt_val;
    haus_mdns_service_t svc{};
    std::string name;
    const std::string instance = letters(rng, 1U, 20U);
    switch (rng.below(5U)) {
    case 0: name = instance + "." + service + ".local"; break;
    case 1: name = instance + "._" + letters(rng, 2U, 8U) + "._tcp.local"; break;
    case 2: name = service; break;
    case 3: name = instance + "." + flipCase(service) + ".local"; break;
    default: name = instance + service.substr(service.size() / 2U) + ".local"; break;
    }
    put(svc.service_name, name.substr(0, sizeof svc.service_name - 1U));
    const uint32_t entries = rng.below(HAUS_MDNS_MAX_TXT + 1U);
    for (uint32_t i = 0; i < entries; ++i) {
        const uint32_t k = rng.below(6U);
        const std::string kk = key.empty() || k >= 3U ? letters(rng, 1U, 10U) : k == 2U ? flipCase(key) : key;
        put(svc.txt[i].key, kk);
        put(svc.txt[i].value, rng.chance(2) && !value.empty() ? value : letters(rng, 0U, 20U));
    }
    svc.txt_count = static_cast<uint8_t>(entries);

    if (rng.chance(20)) { // a service name without a terminator, the driver's service in it: refused
        const std::string full = (instance + "." + service + ".local" + std::string(sizeof svc.service_name, 's'));
        std::memcpy(svc.service_name, full.data(), sizeof svc.service_name);
        ++gStats.unterminatedNames;
        check(!haus_driver_match_mdns(&s, &svc), "match: a name without a terminator");
        return;
    }
    const std::string shown = svc.service_name;
    const bool named = !service.empty() && shown.find(service) != std::string::npos;
    const auto expect = [&](bool byCase) {
        if (!named) return false;
        if (key.empty()) return true;
        for (uint32_t i = 0; i < entries; ++i) {
            const std::string_view k = svc.txt[i].key;
            if (byCase ? sameIgnoringCase(k, key) : k == key) return value.empty() || value == svc.txt[i].value;
        }
        return false;
    };
    const bool mine = haus_driver_match_mdns(&s, &svc), ref = ref_driver_match_mdns(&s, &svc);
    check(mine == expect(true), "match: the service and its TXT key ignoring case (the mDNS fix)");
    check(ref == expect(false), "match: the C runtime with exact TXT keys");
    if (mine) ++gStats.matched;
    if (mine != ref) ++gStats.byCase;
}

/** A reply of the device: a status and a JSON body that may carry the state key. */
std::string reply(Random &rng, std::string_view key) {
    static constexpr std::array<std::string_view, 5> kStatus = {"404 Not Found", "500 Internal Server Error",
                                                                "204 No Content", "302 Found", "201 Created"};
    const std::string status = rng.chance(4) ? std::string(rng.pick(kStatus)) : "200 OK";
    std::string value;
    switch (rng.below(5U)) {
    case 0: value = std::to_string(static_cast<int32_t>(rng.next())); break;
    case 1: value = "\"" + letters(rng, 0U, 14U) + "\""; break;
    case 2: value = rng.chance(2) ? "true" : "false"; break;
    case 3: value = std::string(1U + rng.below(70U), '7'); break;
    default: value = "\"" + letters(rng, 1U, 4U) + "\""; break;
    }
    std::string body = "{";
    if (rng.chance(3)) body += "\"other\":1,";
    if (!rng.chance(6)) body += "\"" + std::string(key) + "\":" + value;
    else body += "\"x\":0";
    body += "}";
    return "HTTP/1.1 " + status + "\r\nContent-Type: application/json\r\nContent-Length: " +
           std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
}

struct Result {
    bool ok = false;
    std::string out, request;
    haus_driver_quota_t quota{};
};

bool sameQuota(const haus_driver_quota_t &a, const haus_driver_quota_t &b) {
    return a.window_start_mono_ms == b.window_start_mono_ms && a.calls_in_window == b.calls_in_window &&
           a.total_calls == b.total_calls && a.rate_limited == b.rate_limited && a.policy_denied == b.policy_denied;
}

/** One device: a spec, a policy and a run of calls on a clock that mostly moves forward. */
void callsOp(Random &rng, Server &server) {
    Made m = make(rng); // mostly devices that run: an invalid spec only shows that nothing runs
    while (m.flaw == Flaw::kUnterminated || (!m.valid && m.flaw != Flaw::kPathChars && !rng.chance(5))) m = make(rng);
    const haus_driver_spec_t &s = m.spec;
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    policy.allow_loopback = true;
    if (rng.chance(6)) policy.allowed_caps &= ~(rng.chance(2) ? s.required_net_caps : static_cast<uint32_t>(HAUS_NET_CAP_HTTP));
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, server.port());
    haus_driver_quota_t mineQuota{}, refQuota{};
    uint64_t now = 1U + rng.below(1000000U);
    const uint32_t calls = m.flaw == Flaw::kPathChars ? 1U : 1U + rng.below(8U);
    for (uint32_t c = 0; c < calls; ++c) {
        const uint32_t step = rng.below(10U);
        now = step == 0U && now > 30000U ? now - rng.below(30000U) : now + (step == 1U ? 60000U : rng.below(20000U));
        const bool poll = rng.chance(2);
        const size_t cap = rng.chance(6) ? 0U : 1U + rng.below(rng.chance(2) ? 12U : 64U);
        const auto cmd = static_cast<haus_drv_cmd_id_t>(rng.below(6U));
        const int32_t arg = rng.chance(8) ? (rng.chance(2) ? INT32_MIN : INT32_MAX) : static_cast<int32_t>(rng.next());
        const std::string answer = reply(rng, s.state_json_key);
        const bool noBuffer = cap == 0U && rng.chance(2);
        const auto run = [&](bool ref, haus_driver_quota_t &q) {
            Result r;
            std::vector<char> out(cap + 1U, '\x55');
            server.expect(answer);
            const unsigned before = server.accepted();
            char *buffer = noBuffer ? nullptr : out.data();
            if (poll)
                r.ok = (ref ? ref_driver_poll_state : haus_driver_poll_state)(&s, &policy, &addr, &q, now, buffer, cap);
            else
                r.ok = (ref ? ref_driver_exec_cmd : haus_driver_exec_cmd)(&s, &policy, &addr, &q, now, cmd, arg);
            if (server.accepted() != before) r.request = server.take();
            if (r.ok && poll && buffer != nullptr && cap > 0U) r.out = buffer;
            r.quota = q;
            return r;
        };
        const uint32_t denied = mineQuota.policy_denied, limited = mineQuota.rate_limited;
        const Result mine = run(false, mineQuota), ref = run(true, refQuota);
        ++(poll ? gStats.polls : gStats.execs);
        if (!mine.request.empty()) ++gStats.requests;
        if (m.flaw == Flaw::kPathChars) {
            check(!mine.ok && mine.request.empty() && mine.quota.total_calls == 0U,
                  "a path the HTTP client refuses: no call is counted or sent");
            if (!ref.request.empty()) ++gStats.unsent;
            return;
        }
        if (!m.valid) {
            check(!mine.ok && !ref.ok && mine.request.empty() && ref.request.empty(), "an invalid spec runs nothing");
            return;
        }
        check(mine.request == ref.request, "the request on the wire");
        check(sameQuota(mine.quota, ref.quota), "quota counters");
        if (poll && mine.ok != ref.ok) {
            // The value did not fit: the C runtime cut it to the buffer.
            check(!mine.ok && ref.ok && cap > 0U && ref.out.size() == cap - 1U, "poll: only a value that does not fit differs");
            ++gStats.cut;
            continue;
        }
        check(mine.ok == ref.ok, "the call's result");
        check(mine.out == ref.out, "poll: the state value");
        if (mine.quota.policy_denied != denied) ++gStats.denied;
        if (mine.quota.rate_limited != limited) ++gStats.limited;
    }
}

/** A window that starts at time 0 holds its limit; the C runtime reset it on every call. */
void windowOp(Server &server) {
    haus_driver_spec_t s{};
    put(s.driver_id, "window");
    s.spec_version = 1U;
    s.required_net_caps = HAUS_NET_CAP_HTTP;
    s.max_calls_per_min = 2U;
    s.cmd_count = 1U;
    s.cmds[0].cmd_id = HAUS_DRV_CMD_ON;
    put(s.cmds[0].method, "POST");
    put(s.cmds[0].path, "/on");
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    policy.allow_loopback = true;
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, server.port());
    for (const bool ref : {false, true}) {
        haus_driver_quota_t q{};
        unsigned admitted = 0U;
        for (int i = 0; i < 3; ++i) {
            server.expect("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
            const unsigned before = server.accepted();
            if ((ref ? ref_driver_exec_cmd : haus_driver_exec_cmd)(&s, &policy, &addr, &q, 0U, HAUS_DRV_CMD_ON, 0)) ++admitted;
            if (server.accepted() != before) (void)server.take();
        }
        check(admitted == (ref ? 3U : 2U) && q.rate_limited == (ref ? 0U : 1U), "a window that starts at time 0");
    }
}

void nullOp() {
    haus_driver_spec_t s{};
    haus_mdns_service_t svc{};
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, 1);
    char out[8];
    check(!haus_driver_validate(nullptr) && !haus_driver_match_mdns(nullptr, &svc) && !haus_driver_match_mdns(&s, nullptr),
          "null spec or service");
    check(!haus_driver_poll_state(&s, nullptr, &addr, nullptr, 1U, out, sizeof out) &&
              !haus_driver_exec_cmd(&s, &policy, nullptr, nullptr, 1U, HAUS_DRV_CMD_ON, 0),
          "null policy or address");
}

} // namespace

int main() {
    nullOp();
    Server server(false);
    check(server.port() != 0U, "a loopback server");
    constexpr uint64_t seeds = 300U;
    for (uint64_t seed = 1; seed <= seeds; ++seed) {
        gSeed = seed;
        Random rng{seed * 0x9E3779B97F4A7C15ULL};
        for (int i = 0; i < 100; ++i) specOp(rng);
        for (int i = 0; i < 100; ++i) mdnsOp(rng);
        for (int i = 0; i < 6; ++i) callsOp(rng, server);
    }
    gSeed = 0;
    windowOp(server);
    std::printf("driver differential passed: %u specs (%u valid), %u services, %u polls and %u execs (%u requests); "
                "C ABI == C11 over loopback HTTP. Corrections: %u specs with paths the HTTP client refuses (%u "
                "requests the C runtime sent), %u fields without a terminator refused, %u names without one, %u "
                "matches through TXT keys by case, %u state values not cut; %u services matched, %u calls denied by "
                "the policy, %u rate limited\n",
                gStats.specs, gStats.valid, gStats.services, gStats.polls, gStats.execs, gStats.requests,
                gStats.pathChars, gStats.unsent, gStats.unterminated, gStats.unterminatedNames, gStats.byCase,
                gStats.cut, gStats.matched, gStats.denied, gStats.limited);
    return 0;
}
