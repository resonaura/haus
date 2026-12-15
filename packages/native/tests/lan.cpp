/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the regional LAN drivers: the C ABI over haus/net/lan.hpp against the
 * retired C11 drivers (tests/reference/net/govee.c and lan.c, linked against the C11 HTTP and policy
 * oracles).
 *   frames    - the Govee, LIFX, Broadlink, ECHONET and miIO builders, the Kasa XOR stream and
 *               the Govee scan parser on generated inputs. They agree, but for an ECHONET frame
 *               asked to carry property data from a null pointer.
 *   parsers   - the native status and power parsers against models of the C11 reading.
 *   datagrams - Govee, WiZ, LIFX, Broadlink, ECHONET and miIO calls against a loopback UDP peer
 *               with scripted replies; the same datagram goes out from both sides, or none.
 *   streams   - Kasa and Yeelight over TCP, Sonoff, HomeWizard and BleBox over HTTP.
 * Corrections: Govee status values that do not fit their field (C wrapped them into the byte),
 * HomeWizard readings that are not a number or do not fit 32 bits (C reported 0 or wrapped), and
 * Sonoff ids that would change the JSON body (C sent them).
 */

#include "lan/frames.hpp"
#include "lan/streams.hpp"

#include <cstdio>

namespace {

using namespace lantest;

/** Null arguments are refused; the C11 drivers are called only where they check them too. */
void nullOp() {
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    policy.allow_loopback = true;
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, 9U);
    char text[8] = {};
    uint8_t frame[64] = {};
    const uint8_t deoj[3] = {1U, 0x30U, 1U};
    haus_govee_scan_dev_t scan;
    haus_govee_status_t status;
    check(haus_govee_build_turn_json(nullptr, 8U, true) == 0U && ref_govee_build_turn_json(nullptr, 8U, true) == 0U,
          "null: govee builder");
    check(!haus_govee_parse_scan_reply(nullptr, 4U, &scan) && !haus_govee_parse_scan_reply("{}", 2U, nullptr),
          "null: govee scan");
    check(!haus_govee_lan_send(&policy, &addr, nullptr, 4U) && !haus_govee_lan_send(nullptr, &addr, "{}", 2U) &&
              !haus_govee_lan_send(&policy, nullptr, "{}", 2U),
          "null: govee send");
    check(!haus_govee_lan_query_status(&policy, &addr, 10U, nullptr) &&
              !haus_govee_lan_query_status(nullptr, &addr, 10U, &status),
          "null: govee query");
    haus_kasa_xor_encode(nullptr, frame, 4U);
    haus_kasa_xor_decode(frame, nullptr, 4U);
    check(!haus_tplink_kasa_cmd(&policy, &addr, nullptr, 10U, text, sizeof text) &&
              !haus_tplink_kasa_cmd(&policy, &addr, "{}", 10U, nullptr, 8U) &&
              !haus_tplink_kasa_cmd(&policy, &addr, "{}", 10U, text, 0U),
          "null: kasa");
    check(!haus_sonoff_lan_switch(&policy, &addr, nullptr, true, 10U), "null: sonoff");
    check(haus_lifx_build_set_power(nullptr, 1U, true, 1U) == 0U && haus_broadlink_build_hello(nullptr, deoj, 1U) == 0U &&
              haus_broadlink_build_hello(frame, nullptr, 1U) == 0U && haus_xiaomi_build_hello(nullptr) == 0U,
          "null: binary builders");
    check(!haus_homewizard_read_power(&policy, &addr, 10U, nullptr), "null: homewizard");
    check(haus_echonet_build_frame(nullptr, 64U, 1U, deoj, 0x61U, 0x80U, frame, 1U) == 0U &&
              haus_echonet_build_frame(frame, 64U, 1U, nullptr, 0x61U, 0x80U, frame, 1U) == 0U &&
              !haus_echonet_set_power(&policy, &addr, nullptr, true, 10U),
          "null: echonet");
    check(!haus_wiz_set_pilot(nullptr, &addr, true, 50U, 10U) && !haus_lifx_set_power(&policy, nullptr, true) &&
              !haus_broadlink_send_hello(nullptr, &addr) && !haus_xiaomi_miot_ping(&policy, nullptr, 10U, nullptr) &&
              !haus_yeelight_set_power(nullptr, &addr, true, 10U) && !haus_blebox_set_state(&policy, nullptr, true, 10U),
          "null: calls");
}

} // namespace

int main() {
    nullOp();
    Udp peer;
    Peers peers;
    for (uint64_t seed = 1; seed <= 300U; ++seed) {
        gSeed = seed;
        Random rng{seed * 0x9E3779B97F4A7C15ULL};
        for (int i = 0; i < 40; ++i) {
            goveeBuildOp(rng);
            binaryBuildOp(rng);
            echonetBuildOp(rng);
            kasaXorOp(rng);
            gStats.frames += 4U;
        }
        for (int i = 0; i < 60; ++i) scanOp(rng);
        for (int i = 0; i < 100; ++i) parseOp(rng);
        for (int i = 0; i < 8; ++i) datagramOp(rng, peer);
        for (int i = 0; i < 4; ++i) streamOp(rng, peers);
    }
    const Stats &s = gStats;
    std::printf("lan differential passed: %u frames, %u scan replies (%u parsed), %u status and %u power replies "
                "against the models (%u statuses taken); %u UDP calls (%u sent, %u answered), %u TCP and %u HTTP "
                "calls, %u targets the policy denied; C ABI == C11 over loopback. Corrections: %u statuses with a "
                "value that does not fit, %u readings that are not a number, %u that do not fit 32 bits, %u Sonoff "
                "ids that would change the body, %u ECHONET frames with a null EDT\n",
                s.frames, s.scans, s.scansParsed, s.statuses, s.powers, s.statusesParsed, s.udp, s.sent, s.answered,
                s.tcp, s.http, s.denied, s.statusRange, s.powerNoNumber, s.powerRange, s.sonoffIds, s.echonetNull);
    return 0;
}
