/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The frame builders and parsers of the LAN driver test, which need no peer: the C ABI against
 * the C11 drivers on generated inputs, and the native parsers against the models of replies.hpp.
 */

#pragma once

#include "haus/net/lan.hpp"
#include "ref.hpp"
#include "replies.hpp"

#include <array>
#include <cstring>
#include <vector>

namespace lantest {

inline void goveeBuildOp(Random &rng) {
    const size_t cap = rng.below(200);
    std::vector<char> mine(cap + 1U, 'q'), ref(cap + 1U, 'q');
    const bool on = rng.chance(2);
    const auto v = static_cast<uint8_t>(rng.next()), r = static_cast<uint8_t>(rng.next()),
               g = static_cast<uint8_t>(rng.next()), b = static_cast<uint8_t>(rng.next());
    const auto k = static_cast<uint16_t>(rng.next());
    size_t a = 0, c = 0;
    switch (rng.below(3)) {
    case 0:
        a = haus_govee_build_turn_json(mine.data(), cap, on);
        c = ref_govee_build_turn_json(ref.data(), cap, on);
        break;
    case 1:
        a = haus_govee_build_brightness_json(mine.data(), cap, v);
        c = ref_govee_build_brightness_json(ref.data(), cap, v);
        break;
    default:
        a = haus_govee_build_colorwc_json(mine.data(), cap, r, g, b, k);
        c = ref_govee_build_colorwc_json(ref.data(), cap, r, g, b, k);
        break;
    }
    check(a == c && mine == ref, "govee: the command and what is left in the buffer");
}

inline void binaryBuildOp(Random &rng) {
    std::array<uint8_t, 64> mine{}, ref{};
    mine.fill(0x5AU);
    ref.fill(0xA5U);
    const auto u32 = static_cast<uint32_t>(rng.next());
    const auto u16 = static_cast<uint16_t>(rng.next());
    const std::array<uint8_t, 4> ip{static_cast<uint8_t>(rng.next()), static_cast<uint8_t>(rng.next()),
                                    static_cast<uint8_t>(rng.next()), static_cast<uint8_t>(rng.next())};
    size_t a = 0, c = 0, size = 0;
    switch (rng.below(3)) {
    case 0: {
        const bool on = rng.chance(2);
        const auto duration = static_cast<uint32_t>(rng.next());
        size = 42U;
        a = haus_lifx_build_set_power(mine.data(), u32, on, duration);
        c = ref_lifx_build_set_power(ref.data(), u32, on, duration);
        break;
    }
    case 1:
        size = 48U;
        a = haus_broadlink_build_hello(mine.data(), ip.data(), u16);
        c = ref_broadlink_build_hello(ref.data(), ip.data(), u16);
        break;
    default:
        size = 32U;
        a = haus_xiaomi_build_hello(mine.data());
        c = ref_xiaomi_build_hello(ref.data());
        break;
    }
    check(a == size && c == size && std::memcmp(mine.data(), ref.data(), size) == 0, "LIFX, Broadlink, miIO frames");
    check(mine[size] == 0x5AU, "a frame stays in its size");
}

inline void echonetBuildOp(Random &rng) {
    const size_t cap = rng.below(48);
    std::vector<uint8_t> mine(cap + 1U, 0xA5U), ref(cap + 1U, 0xA5U);
    const auto pdc = static_cast<uint8_t>(rng.chance(6) ? rng.below(256) : rng.below(30));
    std::vector<uint8_t> edt(pdc + 1U);
    for (auto &e : edt) e = static_cast<uint8_t>(rng.next());
    const std::array<uint8_t, 3> deoj{static_cast<uint8_t>(rng.next()), 0x30U, 0x01U};
    const bool nullEdt = pdc > 0U && rng.chance(6);
    const bool nullDeoj = rng.chance(20);
    const auto tid = static_cast<uint16_t>(rng.next());
    const auto esv = static_cast<uint8_t>(rng.next()), epc = static_cast<uint8_t>(rng.next());
    const size_t a = haus_echonet_build_frame(mine.data(), cap, tid, nullDeoj ? nullptr : deoj.data(), esv, epc,
                                              nullEdt ? nullptr : edt.data(), pdc);
    const size_t c = ref_echonet_build_frame(ref.data(), cap, tid, nullDeoj ? nullptr : deoj.data(), esv, epc,
                                             nullEdt ? nullptr : edt.data(), pdc);
    if (nullEdt && !nullDeoj && 14U + pdc <= cap) {
        // The C11 builder framed whatever the buffer held as the property's data.
        check(a == 0U && c == 14U + pdc && mine == std::vector<uint8_t>(cap + 1U, 0xA5U),
              "ECHONET: a null EDT with a length is refused");
        ++gStats.echonetNull;
        return;
    }
    check(a == c && mine == ref, "ECHONET: the frame");
}

inline void kasaXorOp(Random &rng) {
    const size_t n = rng.below(600);
    std::vector<uint8_t> in(n + 1U), mine(n + 1U, 0x11U), ref(n + 1U, 0x11U);
    for (auto &b : in) b = static_cast<uint8_t>(rng.next());
    const bool decode = rng.chance(2);
    if (rng.chance(4)) { // in place
        mine = in;
        ref = in;
        (decode ? haus_kasa_xor_decode : haus_kasa_xor_encode)(mine.data(), mine.data(), n);
        (decode ? ref_kasa_xor_decode : ref_kasa_xor_encode)(ref.data(), ref.data(), n);
    } else {
        (decode ? haus_kasa_xor_decode : haus_kasa_xor_encode)(in.data(), mine.data(), n);
        (decode ? ref_kasa_xor_decode : ref_kasa_xor_encode)(in.data(), ref.data(), n);
    }
    check(mine == ref, "Kasa: the XOR stream");
}

inline void scanOp(Random &rng) {
    std::string reply = scanReply(rng);
    if (rng.chance(10)) reply.resize(1022U + rng.below(4), ' '); // around the 1024-byte limit
    haus_govee_scan_dev_t mine, ref;
    std::memset(&mine, 0x5A, sizeof mine);
    std::memset(&ref, 0x5A, sizeof ref);
    const bool a = haus_govee_parse_scan_reply(reply.data(), reply.size(), &mine);
    const bool c = ref_govee_parse_scan_reply(reply.data(), reply.size(), &ref);
    ++gStats.scans;
    check(a == c, "govee scan: the answer");
    if (a) {
        ++gStats.scansParsed;
        check(std::memcmp(&mine, &ref, sizeof mine) == 0, "govee scan: the device");
    } else if (!reply.empty() && reply.size() < 1024U) {
        const haus_govee_scan_dev_t zero{};
        check(std::memcmp(&mine, &zero, sizeof mine) == 0, "govee scan: a refused reply leaves the record empty");
    }
}

/** The native parsers against the models, on many more replies than the peers can carry. */
inline void parseOp(Random &rng) {
    const std::string reply = statusReply(rng);
    const StatusModel m = statusModel(reply);
    const auto s = haus::lan::goveeStatus(reply);
    ++gStats.statuses;
    check(s.has_value() == m.mineOk, "govee status: the native answer");
    if (s) {
        ++gStats.statusesParsed;
        check(s->on == m.status.on && s->brightness == m.status.brightness && s->r == m.status.r &&
                  s->g == m.status.g && s->b == m.status.b && s->kelvin == m.status.kelvin,
              "govee status: the fields");
    }
    const std::string body = powerBody(rng);
    const PowerModel p = powerModel(body);
    const auto w = haus::lan::homewizardPower(body);
    ++gStats.powers;
    check(w.has_value() == p.mineOk && (!w || *w == p.watts), "HomeWizard: the native reading");
}

} // namespace lantest
