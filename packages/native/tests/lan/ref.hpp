/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The retired C11 LAN drivers (tests/reference/net/govee.c and lan.c) and the test's shared state. */

#pragma once

#include "haus/net/lan.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>

extern "C" {
size_t ref_govee_build_turn_json(char *out, size_t cap, bool on);
size_t ref_govee_build_brightness_json(char *out, size_t cap, uint8_t value);
size_t ref_govee_build_colorwc_json(char *out, size_t cap, uint8_t r, uint8_t g, uint8_t b, uint16_t kelvin);
bool ref_govee_parse_scan_reply(const char *json, size_t len, haus_govee_scan_dev_t *out);
bool ref_govee_lan_send(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *json, size_t len);
bool ref_govee_lan_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on);
bool ref_govee_lan_set_brightness(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint8_t brightness);
bool ref_govee_lan_set_color(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint8_t r, uint8_t g,
                             uint8_t b, uint16_t kelvin);
bool ref_govee_lan_query_status(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t timeout_ms,
                                haus_govee_status_t *out);
void ref_kasa_xor_encode(const uint8_t *in, uint8_t *out, size_t len);
void ref_kasa_xor_decode(const uint8_t *in, uint8_t *out, size_t len);
bool ref_tplink_kasa_cmd(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *json_cmd,
                         uint32_t timeout_ms, char *out_json, size_t out_cap);
bool ref_sonoff_lan_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *device_id,
                           bool on, uint32_t timeout_ms);
bool ref_wiz_set_pilot(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on, uint8_t dimming,
                       uint32_t timeout_ms);
bool ref_yeelight_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                            uint32_t timeout_ms);
size_t ref_lifx_build_set_power(uint8_t out[42], uint32_t source_id, bool on, uint32_t duration_ms);
bool ref_lifx_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on);
size_t ref_broadlink_build_hello(uint8_t out[48], const uint8_t local_ip[4], uint16_t local_port);
bool ref_broadlink_send_hello(const haus_net_policy_t *policy, const haus_net_addr_t *addr);
bool ref_homewizard_read_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t timeout_ms,
                               int32_t *out_watts);
bool ref_blebox_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                          uint32_t timeout_ms);
size_t ref_echonet_build_frame(uint8_t *out, size_t cap, uint16_t tid, const uint8_t deoj[3], uint8_t esv,
                               uint8_t epc, const uint8_t *edt, uint8_t pdc);
bool ref_echonet_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const uint8_t deoj[3],
                           bool on, uint32_t timeout_ms);
size_t ref_xiaomi_build_hello(uint8_t out[32]);
bool ref_xiaomi_miot_ping(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t timeout_ms,
                          uint32_t *out_did);
}

namespace lantest {

inline uint64_t gSeed = 0;

inline void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "lan differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

struct Stats {
    unsigned frames = 0, scans = 0, scansParsed = 0, statuses = 0, statusesParsed = 0, powers = 0;
    unsigned udp = 0, tcp = 0, http = 0, sent = 0, answered = 0, denied = 0;
    // Corrections.
    unsigned statusRange = 0, powerNoNumber = 0, powerRange = 0, sonoffIds = 0, echonetNull = 0;
};

inline Stats gStats;

} // namespace lantest
