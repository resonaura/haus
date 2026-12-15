/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The Tuya calls of the differential test: send and query, by the C ABI and by the C11 client,
 * against a loopback server that answers with a scripted device frame. Both sides send the same
 * request, which opens to the expected body; the exceptions are the corrections: an unknown
 * version and an id that would change the body are refused before connecting, an answer that
 * does not fit fails instead of being cut, and ciphertext past 816 bytes opens.
 */

#pragma once

#include "../net/server.hpp"
#include "frames.hpp"

#include <chrono>
#include <utility>

namespace tuyatest {

using nettest::Framing;
using nettest::Server;

struct Target {
    haus_net_policy_t policy{};
    haus_net_addr_t addr{};
    bool tcp = false; // a connection to the server would be opened
};

inline Target target(Random &rng, uint16_t port) {
    Target t;
    haus_net_policy_default(&t.policy);
    t.policy.allow_loopback = !rng.chance(14);
    if (rng.chance(14)) t.policy.allowed_caps &= ~static_cast<uint32_t>(HAUS_NET_CAP_HTTP);
    t.addr = haus_addr_ipv4(127, 0, 0, 1, rng.chance(20) ? 0U : port);
    const bool allowed = haus_net_policy_check(&t.policy, &t.addr, HAUS_NET_CAP_HTTP);
    t.tcp = allowed && t.addr.port != 0U;
    if (!allowed) ++gStats.denied;
    return t;
}

inline bool plain(const std::string &id) {
    for (const char c : id)
        if (c == '"' || c == '\\' || static_cast<unsigned char>(c) < 0x20U || c == 0x7F) return false;
    return true;
}

inline std::string controlBody(int ver, const std::string &id, const std::string &dps) {
    if (ver == 34) return R"({"protocol":5,"t":1,"data":{"dps":)" + dps + "}}";
    return R"({"devId":")" + id + R"(","uid":")" + id + R"(","t":"1","dps":)" + dps + "}";
}

inline std::string queryBody(const std::string &id) {
    return R"({"gwId":")" + id + R"(","devId":")" + id + R"(","uid":")" + id + R"(","t":"1"})";
}

/** Device ids: plain ones, ones that would change the body, and lengths around the body caps. */
inline std::string id(Random &rng) {
    std::string s = letters(rng, 4U + rng.below(20), "abcdef0123456789");
    switch (rng.below(10)) {
    case 0: s.insert(rng.below(static_cast<uint32_t>(s.size())), 1, R"("\)"[rng.below(2)]); break;
    case 1: s.insert(rng.below(static_cast<uint32_t>(s.size())), 1, rng.chance(2) ? '\x1f' : '\x7f'); break;
    case 2: s = letters(rng, 70U + rng.below(5), "abcdef0123456789"); break; // the query body's 255 bytes
    case 3: s = letters(rng, 150U + rng.below(60), "abcdef0123456789"); break;
    default: break;
    }
    return s;
}

inline std::string dps(Random &rng) {
    if (rng.chance(3)) return rng.chance(2) ? R"({"1":true})" : R"({"1":false})";
    if (rng.chance(4)) return "{" + letters(rng, 470U + rng.below(10), "\"1:truefals,") + "}"; // the 511-byte cap
    return "{" + letters(rng, rng.below(200), "\"1:truefals,") + "}";
}

/** Checks a request the native client sent: framing, check, and the body it carries. */
inline void request(const std::string &f, int ver, uint32_t cmd, const std::string &k, const std::string &body) {
    check(f.size() >= 28U && be32(f, 0U) == 0x55AAU && be32(f, 4U) == 1U && be32(f, 8U) == cmd &&
              be32(f, 12U) == f.size() - 16U && be32(f, f.size() - 4U) == 0xAA55U,
          "call: the request's framing");
    const size_t tail = ver == 34 ? 32U : 4U;
    const size_t at = f.size() - 4U - tail;
    check(f.substr(at, tail) == seal(ver, k, f.substr(0, at)), "call: the request's CRC or HMAC");
    const bool clearHead = ver == 33 && cmd == 0x07U;
    if (clearHead) check(f.substr(16U, 15U) == header('3'), "call: the clear 3.3 header");
    const size_t from = clearHead ? 31U : 16U;
    std::string text = aes(false, k, f.substr(from, at - from));
    const size_t pad = text.empty() ? 0U : static_cast<uint8_t>(text.back());
    check(pad >= 1U && pad <= 16U && pad <= text.size(), "call: the request's padding");
    text.resize(text.size() - pad);
    if (ver == 34) {
        check(text.compare(0, 15, header('4')) == 0, "call: the 3.4 header");
        text.erase(0, 15U);
    }
    check(text == body, "call: the request's body");
}

/** One call against a scripted device, by both sides. */
inline void callOp(Random &rng, Server &server) {
    const Target t = target(rng, server.port());
    const int ver = rng.chance(8) ? unknown(rng) : (rng.chance(2) ? 33 : 34);
    const bool query = rng.chance(2);
    const std::string dev = id(rng);
    std::string points = dps(rng);
    if (!query && rng.chance(5)) { // a control body around its 511-byte cap
        const size_t fixed = ver == 34 ? 36U : 36U + 2U * dev.size();
        const size_t want = 509U + rng.below(5);
        if (want > fixed + 2U) points = "{" + letters(rng, want - fixed - 2U, "\"1:truefals,") + "}";
    }
    const std::string k = key(rng);
    const bool noKey = rng.chance(30);
    const int as = ver == 34 ? 34 : 33; // how the C11 client frames any other version
    const std::string body = query ? queryBody(dev) : controlBody(as, dev, points);
    const bool fits = body.size() < (query ? 256U : 512U);
    const bool known = ver == 33 || ver == 34;
    const bool idChanges = !plain(dev) && (query || ver != 34);
    const uint32_t rc = rng.chance(6) ? 1U + rng.below(5) : 0U;
    Made m = device(rng, as, k, text(rng), rc, rng.chance(4), true);
    std::string reply = m.frame;
    if (rng.chance(12)) {
        reply.clear();
        m.opens = false;
    } else if (rng.chance(12)) {
        reply.resize(rng.below(static_cast<uint32_t>(reply.size())));
        m.opens = false;
    } else if (rng.chance(10)) {
        reply += letters(rng, 1U + rng.below(40)); // read past, never opened
    }
    // A device keeps the connection open: a client must stop at the frame's end, not wait for EOF.
    const bool whole = reply.size() >= 16U && (be32(reply, 12U) + 16ULL <= reply.size() || reply.size() >= 1024U);
    size_t cap = m.payload.size() + 1U;
    switch (rng.below(6)) {
    case 0: cap = 1U + rng.below(4); break;
    case 1: cap = 2048U; break;
    case 2: cap = cap - 1U + rng.below(3); break;
    default: break;
    }
    const bool go = t.tcp && !noKey && fits && (!query || cap > 0U); // a query needs room for at least the NUL
    const bool sends[2] = {go && known && !idChanges, go};
    const bool answers = m.opens && m.rc == 0U && m.frame.size() <= 1024U;
    const bool hold = whole && rng.chance(3);
    // An answer in pieces: the header arrives over several reads.
    constexpr std::array<size_t, 4> chunks{5U, 15U, 16U, 64U};
    const size_t chunk = rng.chance(6) ? chunks[rng.below(4)] : 1500U;
    std::string mine(cap, 'x'), ref(cap, 'x');
    bool result[2] = {};
    std::string sent[2];
    double took[2] = {};
    for (int side = 0; side < 2; ++side) {
        const unsigned before = server.accepted();
        if (sends[side]) server.expect(reply, hold, chunk);
        const auto start = std::chrono::steady_clock::now();
        const uint8_t *kk = noKey ? nullptr : u8(k);
        if (query) {
            result[side] = side == 0 ? haus_tuya_lan_query_dps(&t.policy, &t.addr, dev.c_str(), kk, version(ver), 2000U, mine.data(), cap)
                                     : ref_tuya_lan_query_dps(&t.policy, &t.addr, dev.c_str(), kk, version(ver), 2000U, ref.data(), cap);
        } else {
            result[side] = side == 0 ? haus_tuya_lan_send_dps(&t.policy, &t.addr, dev.c_str(), kk, version(ver), points.c_str(), 2000U)
                                     : ref_tuya_lan_send_dps(&t.policy, &t.addr, dev.c_str(), kk, version(ver), points.c_str(), 2000U);
        }
        took[side] = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
        if (sends[side]) sent[side] = server.take();
        else check(server.accepted() == before, "call: a refused call opens no connection");
    }
    ++(query ? gStats.queries : gStats.sends);
    if (sends[0] || sends[1]) ++gStats.tcp;
    const double budget = 0.8 + 0.004 * static_cast<double>(reply.size() / chunk + 1U); // the server's pauses
    if (hold) check((!sends[0] || took[0] < budget) && (!sends[1] || took[1] < budget), "call: a whole frame ends the read");
    if (!sends[0]) {
        check(!result[0] && mine == std::string(cap, 'x'), "call: refused before connecting, nothing written");
        if (sends[1]) ++(known ? gStats.ids : gStats.versions);
        return;
    }
    check(sent[0] == sent[1], "call: both sides send the same request");
    const uint32_t cmd = query ? (ver == 34 ? 0x10U : 0x0aU) : (ver == 34 ? 0x0dU : 0x07U);
    request(sent[0], ver, cmd, k, body);
    const bool room = !query || m.payload.size() < cap;
    check(result[0] == (answers && room), "call: the native result follows the device's frame");
    if (query && result[0]) check(mine.compare(0, m.payload.size() + 1U, m.payload + '\0') == 0, "call: the answer");
    if (query && !result[0]) check(mine == std::string(cap, 'x'), "call: a failed query writes nothing");
    if (result[0] == result[1]) {
        if (query) check(mine == ref, "call: both sides write the same answer");
        return;
    }
    if (result[0]) {
        check(m.cipher > 816U, "call: the sides differ only on ciphertext past 816 bytes");
        ++gStats.longFrames;
    } else {
        check(query && answers && !room && ref.compare(0, cap - 1U, m.payload, 0, cap - 1U) == 0 && ref[cap - 1U] == '\0',
              "call: the C11 client cut an answer that did not fit");
        ++gStats.cutAnswers;
    }
}

} // namespace tuyatest
