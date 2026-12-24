/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The UDP calls of the LAN driver test (Govee, WiZ, LIFX, Broadlink, ECHONET Lite, miIO), run by
 * the C ABI and by the C11 drivers against a loopback peer with scripted replies. A call either
 * sends the same datagram from both sides or, when the policy, the address or an argument refuses
 * it, sends nothing from either.
 */

#pragma once

#include "../net/udp.hpp"
#include "ref.hpp"
#include "replies.hpp"

#include <array>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

namespace lantest {

using nettest::Udp;

struct Target {
    haus_net_policy_t policy{};
    haus_net_addr_t addr{};
    bool udp = false; // the UDP drivers would send to it
    bool tcp = false; // a TCP connection to the peer would be opened
};

inline Target target(Random &rng, uint16_t port) {
    Target t;
    haus_net_policy_default(&t.policy);
    t.policy.allow_loopback = !rng.chance(14);
    if (rng.chance(14)) t.policy.allowed_caps &= ~static_cast<uint32_t>(HAUS_NET_CAP_HTTP);
    t.addr = haus_addr_ipv4(127, 0, 0, 1, rng.chance(20) ? 0U : port);
    const bool v6 = rng.chance(20);
    if (v6) {
        uint8_t loopback[16] = {};
        loopback[15] = 1U;
        t.addr = haus_addr_ipv6(loopback, 0U, port);
    }
    const bool allowed = haus_net_policy_check(&t.policy, &t.addr, HAUS_NET_CAP_HTTP);
    t.udp = allowed && !v6 && t.addr.port != 0U;
    t.tcp = t.udp;
    if (!allowed) ++gStats.denied;
    return t;
}

/**
 * Runs `call(false)` (the C ABI) and `call(true)` (C11), each against the peer answering with
 * `replies` when `sends`; checks both sent the same datagram, or nothing. The two results.
 */
template <class Call>
std::pair<bool, bool> both(Udp &peer, bool sends, const std::vector<std::string> &replies, Call call) {
    std::optional<std::string> sent[2];
    bool result[2] = {};
    for (int side = 0; side < 2; ++side) {
        if (sends) peer.serve(replies);
        result[side] = call(side == 1);
        if (sends) sent[side] = peer.take();
        else check(!peer.stray(), "a refused call sends nothing");
    }
    ++gStats.udp;
    if (sends) {
        check(sent[0].has_value() && sent[1].has_value() && *sent[0] == *sent[1], "the datagram");
        ++gStats.sent;
        if (!replies.empty()) ++gStats.answered;
    }
    return {result[0], result[1]};
}

/** A reply script: no reply (a short timeout), an empty datagram, one or two datagrams. */
inline std::vector<std::string> script(Random &rng, uint32_t &timeout, const std::string &one, const std::string &two) {
    timeout = 2000U;
    switch (rng.below(10)) {
    case 0: timeout = 5U; return {};
    case 1: return {""};
    case 2: return {one, two};
    default: return {one};
    }
}

inline const std::string &first(const std::vector<std::string> &replies) {
    static const std::string none;
    return replies.empty() ? none : replies.front();
}

inline std::string cut(const std::string &s, size_t cap) { return s.substr(0, std::min(s.size(), cap)); }

inline void goveeOp(Random &rng, Udp &peer) {
    const Target t = target(rng, peer.port());
    const auto *p = &t.policy;
    const auto *a = &t.addr;
    const bool on = rng.chance(2);
    const auto v = static_cast<uint8_t>(rng.next()), r = static_cast<uint8_t>(rng.next()),
               b = static_cast<uint8_t>(rng.next());
    const auto k = static_cast<uint16_t>(rng.next());
    switch (rng.below(5)) {
    case 0: {
        const auto [m, c] = both(peer, t.udp, {}, [&](bool ref) {
            return ref ? ref_govee_lan_set_power(p, a, on) : haus_govee_lan_set_power(p, a, on);
        });
        check(m == c && m == t.udp, "govee: power");
        return;
    }
    case 1: {
        const auto [m, c] = both(peer, t.udp, {}, [&](bool ref) {
            return ref ? ref_govee_lan_set_brightness(p, a, v) : haus_govee_lan_set_brightness(p, a, v);
        });
        check(m == c && m == t.udp, "govee: brightness");
        return;
    }
    case 2: {
        const auto [m, c] = both(peer, t.udp, {}, [&](bool ref) {
            return ref ? ref_govee_lan_set_color(p, a, r, v, b, k) : haus_govee_lan_set_color(p, a, r, v, b, k);
        });
        check(m == c && m == t.udp, "govee: color");
        return;
    }
    case 3: {
        const size_t len = rng.chance(8) ? 1020U + rng.below(10) : rng.below(300);
        const std::string json = letters(rng, len);
        const bool sends = t.udp && len > 0U && len <= 1024U;
        const auto [m, c] = both(peer, sends, {}, [&](bool ref) {
            return ref ? ref_govee_lan_send(p, a, json.data(), len) : haus_govee_lan_send(p, a, json.data(), len);
        });
        check(m == c && m == sends, "govee: a command of its own");
        return;
    }
    default: break;
    }
    uint32_t timeout = 0;
    const auto replies = script(rng, timeout, rng.chance(4) ? edgeStatus(rng) : statusReply(rng), statusReply(rng));
    const bool nullOut = rng.chance(20);
    haus_govee_status_t mine, ref;
    std::memset(&mine, 0x5A, sizeof mine);
    std::memset(&ref, 0x5A, sizeof ref);
    const auto [m, c] = both(peer, t.udp && !nullOut, replies, [&](bool side) {
        return side ? ref_govee_lan_query_status(p, a, timeout, nullOut ? nullptr : &ref)
                    : haus_govee_lan_query_status(p, a, timeout, nullOut ? nullptr : &mine);
    });
    const bool replied = t.udp && !nullOut && !first(replies).empty();
    const StatusModel model = statusModel(cut(first(replies), 511U));
    check(c == (replied && model.refOk), "govee status: the C11 answer follows the model");
    check(m == (replied && model.mineOk), "govee status: the native answer");
    if (m)
        check(mine.on == ref.on && mine.brightness == ref.brightness && mine.r == ref.r && mine.g == ref.g &&
                  mine.b == ref.b && mine.kelvin == ref.kelvin,
              "govee status: the fields");
    if (c && !m) ++gStats.statusRange;
    if (!m && !nullOut) {
        const haus_govee_status_t zero{};
        check(std::memcmp(&mine, &zero, sizeof mine) == 0, "govee status: a failed query leaves the record empty");
    }
}

inline std::string wizReply(Random &rng) {
    const std::string ok = R"({"method":"setPilot","env":"pro","result":{"success":true}})";
    switch (rng.below(6)) {
    case 0: return R"({"method":"setPilot","result":{"success":false}})";
    case 1: return std::string(300, ' ') + ok; // past the 255 bytes read
    case 2: return std::string(1, '\0') + ok;
    case 3: return R"({"error":{"code":-32600}})";
    case 4: // the answer ends at byte 254 to 256: the 255 bytes read keep it or cut it off
        return std::string(254U - (ok.find("true") + 3U) + rng.below(3), ' ') + ok;
    default: return ok;
    }
}

inline void wizOp(Random &rng, Udp &peer) {
    const Target t = target(rng, peer.port());
    uint32_t timeout = 0;
    const auto replies = script(rng, timeout, wizReply(rng), wizReply(rng));
    const bool on = rng.chance(2);
    const auto dimming = static_cast<uint8_t>(rng.next());
    const auto [m, c] = both(peer, t.udp, replies, [&](bool ref) {
        return ref ? ref_wiz_set_pilot(&t.policy, &t.addr, on, dimming, timeout)
                   : haus_wiz_set_pilot(&t.policy, &t.addr, on, dimming, timeout);
    });
    const std::string got = cut(first(replies), 255U);
    check(m == c && m == (t.udp && std::strstr(got.c_str(), R"("success":true)") != nullptr), "WiZ: the answer");
}

inline void fireOp(Random &rng, Udp &peer) {
    const Target t = target(rng, peer.port());
    const bool lifx = rng.chance(2), on = rng.chance(2);
    const auto [m, c] = both(peer, t.udp, {}, [&](bool ref) {
        if (lifx) return ref ? ref_lifx_set_power(&t.policy, &t.addr, on) : haus_lifx_set_power(&t.policy, &t.addr, on);
        return ref ? ref_broadlink_send_hello(&t.policy, &t.addr) : haus_broadlink_send_hello(&t.policy, &t.addr);
    });
    check(m == c && m == t.udp, "LIFX and Broadlink: sent or refused");
}

inline std::string bytes(std::initializer_list<int> list, size_t size) {
    std::string s;
    for (const int b : list) s.push_back(static_cast<char>(b));
    s.resize(size, '\0'); // shorter than the list for an answer that ends early
    return s;
}

inline std::string echonetReply(Random &rng) {
    switch (rng.below(7)) {
    case 0: return bytes({0x10, 0x81, 0, 1, 1, 0x30, 1, 5, 0xFF, 1, 0x51, 1, 0x80, 0}, 14); // SetC_SNA
    case 6: { // another service: Get_SNA, SetI_SNA, INF_SNA, Get_Res
        std::string s = bytes({0x10, 0x81, 0, 1, 1, 0x30, 1, 5, 0xFF, 1, 0x71, 1, 0x80, 0}, 14);
        constexpr std::array<uint8_t, 5> other{0x52U, 0x50U, 0x53U, 0x72U, 0x7AU};
        s[10] = static_cast<char>(other[rng.below(5)]);
        return s;
    }
    case 1: return bytes({0x10, 0x81, 0, 1, 1, 0x30, 1, 5, 0xFF, 1, 0x71}, 11);             // short
    case 2: return bytes({0x10, 0x82, 0, 1, 1, 0x30, 1, 5, 0xFF, 1, 0x71, 1}, 12);          // EHD2
    case 3: return bytes({0x10, 0x81, 0, 1, 1, 0x30, 1, 5, 0xFF, 1, 0x71, 1}, 80);          // cut to 64
    default: return bytes({0x10, 0x81, 0, 1, 1, 0x30, 1, 5, 0xFF, 1, 0x71, 1, 0x80, 0}, 12U + rng.below(3));
    }
}

inline void echonetOp(Random &rng, Udp &peer) {
    const Target t = target(rng, peer.port());
    uint32_t timeout = 0;
    const auto replies = script(rng, timeout, echonetReply(rng), echonetReply(rng));
    const std::array<uint8_t, 3> deoj{0x01U, 0x30U, static_cast<uint8_t>(rng.next())};
    const bool nullDeoj = rng.chance(20), on = rng.chance(2);
    const uint8_t *d = nullDeoj ? nullptr : deoj.data();
    const auto [m, c] = both(peer, t.udp && !nullDeoj, replies, [&](bool ref) {
        return ref ? ref_echonet_set_power(&t.policy, &t.addr, d, on, timeout)
                   : haus_echonet_set_power(&t.policy, &t.addr, d, on, timeout);
    });
    const std::string got = cut(first(replies), 64U);
    const bool done = got.size() >= 12U && static_cast<uint8_t>(got[0]) == 0x10U && static_cast<uint8_t>(got[1]) == 0x81U &&
                      static_cast<uint8_t>(got[10]) == 0x71U;
    check(m == c && m == (t.udp && !nullDeoj && done), "ECHONET: the answer");
}

inline std::string miioReply(Random &rng, uint32_t &did) {
    did = static_cast<uint32_t>(rng.next());
    std::string s = bytes({0x21, 0x31, 0, 0x20, 0, 0, 0, 0, static_cast<int>(did >> 24U), static_cast<int>((did >> 16U) & 0xFFU),
                           static_cast<int>((did >> 8U) & 0xFFU), static_cast<int>(did & 0xFFU)},
                          32);
    switch (rng.below(6)) {
    case 0: s.resize(31); break;
    case 1: s[1] = 0x32; break;
    case 2: s.resize(70, 'x'); break;
    default: break;
    }
    return s;
}

inline void miioOp(Random &rng, Udp &peer) {
    const Target t = target(rng, peer.port());
    uint32_t did = 0, other = 0, timeout = 0;
    const auto replies = script(rng, timeout, miioReply(rng, did), miioReply(rng, other));
    const bool nullOut = rng.chance(10);
    uint32_t mine = 7U, ref = 9U;
    const auto [m, c] = both(peer, t.udp, replies, [&](bool side) {
        return side ? ref_xiaomi_miot_ping(&t.policy, &t.addr, timeout, nullOut ? nullptr : &ref)
                    : haus_xiaomi_miot_ping(&t.policy, &t.addr, timeout, nullOut ? nullptr : &mine);
    });
    const std::string got = cut(first(replies), 64U);
    const bool hello = got.size() >= 32U && got[0] == 0x21 && got[1] == 0x31;
    check(m == c && m == (t.udp && hello), "miIO: the answer");
    if (m && !nullOut) check(mine == ref && mine == did, "miIO: the device id");
}

inline void datagramOp(Random &rng, Udp &peer) {
    switch (rng.below(5)) {
    case 0: goveeOp(rng, peer); break;
    case 1: wizOp(rng, peer); break;
    case 2: fireOp(rng, peer); break;
    case 3: echonetOp(rng, peer); break;
    default: miioOp(rng, peer); break;
    }
}

} // namespace lantest
