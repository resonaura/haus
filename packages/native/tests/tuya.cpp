/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the Tuya LAN client: the C ABI over haus/net/tuya.hpp and the platform's
 * AES against the retired C11 client (tests/reference/net/tuya.c, linked against the C11 HTTP,
 * policy and SHA-256 oracles). Frames are built and checked with OpenSSL directly.
 *   crc     - the CRC-32 on generated data.
 *   encode  - client frames for 3.3 and 3.4: both sides write the same bytes, which open to the
 *             payload with the test's own AES, CRC and HMAC.
 *   decode  - device frames with damaged padding, framing, checks and keys: both sides agree with
 *             each other and with the frame's model.
 *   calls   - send and query against a loopback device with scripted answers.
 * Corrections: an unknown version is refused (C framed it as 3.3 without its header), ciphertext
 * past 816 bytes opens (C's buffer refused it), an answer that does not fit fails (C cut it), and
 * an id that would change the 3.3 body is refused (C sent it).
 */

#include "tuya/calls.hpp"

#include <cstdio>

namespace {

using namespace tuyatest;

/** Null arguments are refused, without a connection. */
void nullOp(Server &server) {
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    policy.allow_loopback = true;
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, server.port());
    const uint8_t k[16] = {};
    uint8_t frame[64] = {}, spare[64] = {};
    char out[8] = {};
    size_t len = 0U;
    const unsigned before = server.accepted();
    check(haus_tuya_crc32(nullptr, 0U) == 0U && haus_tuya_crc32(nullptr, 4U) == 0U, "null: the CRC-32");
    check(haus_tuya_lan_encode_frame(HAUS_TUYA_V33, 1U, 7U, nullptr, 0U, k, frame, sizeof frame) == 0U &&
              haus_tuya_lan_encode_frame(HAUS_TUYA_V33, 1U, 7U, frame, 1U, nullptr, spare, sizeof spare) == 0U,
          "null: encode");
    check(!haus_tuya_lan_decode_frame(HAUS_TUYA_V34, frame, 0U, k, nullptr, frame, sizeof frame, &len),
          "null: an empty frame");
    check(!haus_tuya_lan_send_dps(&policy, &addr, nullptr, k, HAUS_TUYA_V33, "{}", 10U) &&
              !haus_tuya_lan_send_dps(&policy, &addr, "a", k, HAUS_TUYA_V33, nullptr, 10U) &&
              !haus_tuya_lan_send_dps(nullptr, &addr, "a", k, HAUS_TUYA_V34, "{}", 10U) &&
              !haus_tuya_lan_send_dps(&policy, nullptr, "a", k, HAUS_TUYA_V34, "{}", 10U),
          "null: send");
    check(!haus_tuya_lan_query_dps(&policy, &addr, nullptr, k, HAUS_TUYA_V33, 10U, out, sizeof out) &&
              !haus_tuya_lan_query_dps(&policy, &addr, "a", k, HAUS_TUYA_V33, 10U, nullptr, 8U) &&
              !haus_tuya_lan_query_dps(&policy, &addr, "a", k, HAUS_TUYA_V33, 10U, out, 0U) &&
              !haus_tuya_lan_query_dps(&policy, &addr, "a", nullptr, HAUS_TUYA_V33, 10U, out, sizeof out),
          "null: query");
    check(server.accepted() == before, "null: no connection");
    const char digits[] = "123456789";
    check(haus_tuya_crc32(reinterpret_cast<const uint8_t *>(digits), 9U) == 0xCBF43926U, "the CRC-32 check value");
}

} // namespace

int main() {
    Server server{false, Framing::kTuya};
    nullOp(server);
    for (uint64_t seed = 1; seed <= 200U; ++seed) {
        gSeed = seed;
        Random rng{seed * 0x9E3779B97F4A7C15ULL};
        for (int i = 0; i < 20; ++i) crcOp(rng);
        for (int i = 0; i < 40; ++i) encodeOp(rng);
        for (int i = 0; i < 60; ++i) decodeOp(rng);
        for (int i = 0; i < 3; ++i) callOp(rng, server);
    }
    const Stats &s = gStats;
    std::printf("tuya differential passed: %u CRCs, %u encodes (%u framed and opened by the test), %u device frames "
                "against their model (%u opened), %u sends and %u queries (%u over TCP, %u targets the policy "
                "denied); C ABI == C11 over loopback. Corrections: %u calls or frames with an unknown version, %u "
                "with ciphertext past 816 bytes, %u answers that did not fit, %u ids that would change the body\n",
                s.crcs, s.encodes, s.framed, s.decodes, s.opened, s.sends, s.queries, s.tcp, s.denied, s.versions,
                s.longFrames, s.cutAnswers, s.ids);
    return 0;
}
