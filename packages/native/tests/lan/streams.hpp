/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The TCP and HTTP calls of the LAN driver test (Kasa, Yeelight, Sonoff, HomeWizard, BleBox), run
 * by the C ABI and by the C11 drivers against loopback servers with scripted replies. Both sides
 * send the same request, or neither connects; the exceptions are the corrections: a Sonoff id
 * that would change the JSON body is refused before connecting, and a HomeWizard reading that is
 * not a number that fits 32 bits fails.
 */

#pragma once

#include "../net/server.hpp"
#include "datagrams.hpp"

#include <algorithm>
#include <chrono>
#include <string>

namespace lantest {

using nettest::Framing;
using nettest::Server;

struct Peers {
    Server kasa{false, Framing::kKasa};
    Server line{false, Framing::kLine};
    Server http{false};
};

/**
 * Runs `call(false)` and `call(true)` against `server`, answering with `reply` when that side
 * connects (`sends[side]`); checks that a side that should not connect did not. The requests.
 */
template <class Call>
std::pair<std::string, std::string> exchange(Server &server, const bool (&sends)[2], const std::string &reply, bool (&result)[2],
                                             Call call, bool hold = false) {
    std::string request[2];
    for (int side = 0; side < 2; ++side) {
        const unsigned before = server.accepted();
        if (sends[side]) server.expect(reply, hold);
        result[side] = call(side == 1);
        if (sends[side]) request[side] = server.take();
        else check(server.accepted() == before, "a refused call opens no connection");
    }
    return {request[0], request[1]};
}

inline std::string kasaFrame(const std::string &payload, size_t announced) {
    std::string out(4, '\0');
    for (int i = 0; i < 4; ++i) out[i] = static_cast<char>(announced >> (24 - 8 * i));
    std::string body(payload.size(), '\0');
    ref_kasa_xor_encode(reinterpret_cast<const uint8_t *>(payload.data()), reinterpret_cast<uint8_t *>(body.data()),
                        payload.size());
    return out + body;
}

inline std::string kasaReply(Random &rng) {
    std::string payload = R"({"system":{"set_relay_state":{"err_code":0}}})";
    if (rng.chance(3)) payload = letters(rng, rng.below(560), "{}\":,abcdefgh0123 ");
    else if (rng.chance(4)) payload = letters(rng, 508U + rng.below(12), "{}\":,abcdefgh0123 "); // around the 516-byte frame
    if (rng.chance(10)) payload.insert(rng.below(static_cast<uint32_t>(payload.size()) + 1U), 1, '\0');
    switch (rng.below(8)) {
    case 0: return kasaFrame(payload, payload.size() + 1U + rng.below(40)); // promises more than it sends
    case 1: return kasaFrame("", 0U);
    case 2: return kasaFrame(payload, payload.size()).substr(0, rng.below(4)); // not even a length
    case 3: return kasaFrame(payload, payload.size() > 3U ? payload.size() - 3U : 0U); // more than it promised
    default: return kasaFrame(payload, payload.size());
    }
}

inline void kasaOp(Random &rng, Server &server) {
    const Target t = target(rng, server.port());
    size_t len = rng.below(200);
    switch (rng.below(10)) {
    case 0: len = 0U; break;
    case 1: len = 500U; break;
    case 2: len = 501U + rng.below(30); break;
    case 3: len = 400U + rng.below(100); break;
    default: break;
    }
    const std::string cmd = letters(rng, len, R"({}":,abcdefgh0123 )");
    const size_t cap = rng.chance(3) ? 505U + rng.below(20) : 1U + rng.below(600);
    std::string mine(cap, 'x'), ref(cap, 'x');
    const bool go = t.tcp && len >= 1U && len <= 500U;
    const bool sends[2] = {go, go};
    bool result[2] = {};
    const std::string reply = kasaReply(rng);
    // A plug keeps the connection open: a client must stop at the frame's end, not wait for EOF.
    const uint64_t announced =
        reply.size() >= 4U ? haus::lan::kasaExpected({reinterpret_cast<const uint8_t *>(reply.data()), 4U}) : 0U;
    const bool whole = announced != 0U && (announced <= reply.size() || reply.size() >= 516U);
    const bool hold = whole && rng.chance(3);
    double took[2] = {};
    const auto [a, b] = exchange(server, sends, reply, result, [&](bool side) {
        const auto start = std::chrono::steady_clock::now();
        const bool r = side ? ref_tplink_kasa_cmd(&t.policy, &t.addr, cmd.c_str(), 2000U, ref.data(), cap)
                            : haus_tplink_kasa_cmd(&t.policy, &t.addr, cmd.c_str(), 2000U, mine.data(), cap);
        took[side ? 1 : 0] = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
        return r;
    }, hold);
    if (hold && go) check(took[0] < 1.0 && took[1] < 1.0, "Kasa: a whole frame ends the read on a held connection");
    ++gStats.tcp;
    check(a == b && result[0] == result[1], "Kasa: the request and the answer");
    if (go) check(a == kasaFrame(cmd, cmd.size()), "Kasa: the request is the framed command");
    check(mine == ref, "Kasa: the decoded reply, written only on success");
}

inline void yeelightOp(Random &rng, Server &server) {
    const Target t = target(rng, server.port());
    std::string reply = "{\"id\":1,\"result\":[\"ok\"]}\r\n";
    switch (rng.below(6)) {
    case 0:
        reply = rng.pick(std::array<std::string_view, 3>{R"({"id":1,"error":{"code":-1,"message":"unsupported"}})",
                                                         R"({"id":1,"error":{"code":-1,"message":"not ok"}})",
                                                         R"({"id":1,"result":["broken"]})"});
        reply += "\r\n";
        break;
    case 4: reply = std::string(233U + rng.below(3), ' ') + reply; break; // "ok" ends at byte 254 to 256
    case 1: reply.clear(); break;
    case 2: reply = std::string(300, ' ') + reply; break;
    case 3: reply.insert(0, 1, '\0'); break;
    default: break;
    }
    const bool on = rng.chance(2);
    const bool sends[2] = {t.tcp, t.tcp};
    bool result[2] = {};
    const auto [a, b] = exchange(server, sends, reply, result, [&](bool side) {
        return side ? ref_yeelight_set_power(&t.policy, &t.addr, on, 2000U)
                    : haus_yeelight_set_power(&t.policy, &t.addr, on, 2000U);
    });
    ++gStats.tcp;
    check(a == b && result[0] == result[1], "Yeelight: the request and the answer");
}

inline std::string response(int status, const std::string &body) {
    return "HTTP/1.1 " + std::to_string(status) + " X\r\nContent-Length: " + std::to_string(body.size()) +
           "\r\nConnection: close\r\n\r\n" + body;
}

inline void sonoffOp(Random &rng, Server &server) {
    const Target t = target(rng, server.port());
    const std::string id = sonoffId(rng);
    const bool on = rng.chance(2);
    char body[160];
    const int n = std::snprintf(body, sizeof body, "{\"deviceid\":\"%s\",\"data\":{\"switch\":\"%s\"}}", id.c_str(),
                                on ? "on" : "off");
    const bool fits = n > 0 && static_cast<size_t>(n) < sizeof body;
    const bool safe = plainId(id);
    const bool sends[2] = {t.tcp && fits && safe, t.tcp && fits};
    std::string reply = response(200, R"({"seq":2,"error":0})");
    switch (rng.below(6)) {
    case 0: reply = response(500, R"({"seq":2,"error":400})"); break;
    case 1: reply = response(200, R"({"seq":2,"error":400})"); break;
    case 2: reply = response(500, R"({"seq":2,"error":0})"); break; // the body alone is not enough
    default: break;
    }
    bool result[2] = {};
    const auto [a, b] = exchange(server, sends, reply, result, [&](bool side) {
        return side ? ref_sonoff_lan_switch(&t.policy, &t.addr, id.c_str(), on, 2000U)
                    : haus_sonoff_lan_switch(&t.policy, &t.addr, id.c_str(), on, 2000U);
    });
    ++gStats.http;
    if (sends[1] && !sends[0]) {
        check(!result[0], "Sonoff: an id that would change the body is refused");
        ++gStats.sonoffIds;
        return;
    }
    check(a == b && result[0] == result[1], "Sonoff: the request and the answer");
}

inline void homewizardOp(Random &rng, Server &server) {
    const Target t = target(rng, server.port());
    const std::string body = powerBody(rng);
    const int status = rng.chance(10) ? 404 : 200;
    const bool sends[2] = {t.tcp, t.tcp};
    bool result[2] = {};
    int32_t mine = 11, ref = 13;
    const bool nullOut = rng.chance(20);
    const bool go[2] = {sends[0] && !nullOut, sends[1] && !nullOut};
    const auto [a, b] = exchange(server, go, response(status, body), result, [&](bool side) {
        return side ? ref_homewizard_read_power(&t.policy, &t.addr, 2000U, nullOut ? nullptr : &ref)
                    : haus_homewizard_read_power(&t.policy, &t.addr, 2000U, nullOut ? nullptr : &mine);
    });
    ++gStats.http;
    check(a == b, "HomeWizard: the request");
    const PowerModel m = powerModel(body);
    const bool got = go[0] && status == 200;
    check(result[1] == (got && m.refOk), "HomeWizard: the C11 reading follows the model");
    check(result[0] == (got && m.mineOk), "HomeWizard: the native reading");
    if (result[0]) check(mine == ref && mine == m.watts, "HomeWizard: the watts");
    if (result[1] && !result[0]) ++(m.number ? gStats.powerRange : gStats.powerNoNumber);
}

inline void bleboxOp(Random &rng, Server &server) {
    const Target t = target(rng, server.port());
    const bool on = rng.chance(2);
    const std::string reply = rng.chance(4) ? std::string("garbage") : response(rng.chance(4) ? 500 : 200, "{}");
    const bool sends[2] = {t.tcp, t.tcp};
    bool result[2] = {};
    const auto [a, b] = exchange(server, sends, reply, result, [&](bool side) {
        return side ? ref_blebox_set_state(&t.policy, &t.addr, on, 2000U)
                    : haus_blebox_set_state(&t.policy, &t.addr, on, 2000U);
    });
    ++gStats.http;
    check(a == b && result[0] == result[1], "BleBox: the request and the answer");
}

inline void streamOp(Random &rng, Peers &peers) {
    switch (rng.below(5)) {
    case 0: kasaOp(rng, peers.kasa); break;
    case 1: yeelightOp(rng, peers.line); break;
    case 2: sonoffOp(rng, peers.http); break;
    case 3: homewizardOp(rng, peers.http); break;
    default: bleboxOp(rng, peers.http); break;
    }
}

} // namespace lantest
