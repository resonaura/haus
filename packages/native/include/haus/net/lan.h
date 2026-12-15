/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Regional LAN drivers: Govee (UDP), TP-Link Kasa (TCP 9999), Sonoff LAN (HTTP), WiZ (UDP),
 * Yeelight (TCP), LIFX (UDP), Broadlink (UDP), HomeWizard (HTTP), BleBox (HTTP), ECHONET Lite
 * (UDP) and Xiaomi miIO (UDP). Every call checks the network policy for HAUS_NET_CAP_HTTP before
 * it opens anything; the UDP calls take IPv4 addresses with a port. A timeout of 0 waits without
 * a limit. Frames and parsers are in haus/net/lan.hpp. An image carries only the drivers its
 * region calls: the linker drops the others.
 */

#ifndef HAUS_NET_LAN_H
#define HAUS_NET_LAN_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    char ip[40];
    char device[24];
    char sku[16];
} haus_govee_scan_dev_t;

typedef struct {
    bool on;
    uint8_t brightness;
    uint8_t r;
    uint8_t g;
    uint8_t b;
    uint16_t kelvin;
} haus_govee_status_t;

/* Govee. The builders return the length written with a terminator, or 0 when it does not fit. */
size_t haus_govee_build_turn_json(char *out, size_t cap, bool on);
/** Brightness 1..100 (clamped). */
size_t haus_govee_build_brightness_json(char *out, size_t cap, uint8_t value);
size_t haus_govee_build_colorwc_json(char *out, size_t cap, uint8_t r, uint8_t g, uint8_t b,
                                     uint16_t kelvin);
/** A scan reply of fewer than 1024 bytes whose strings fit `out`; false leaves `out` zeroed. */
bool haus_govee_parse_scan_reply(const char *json, size_t len, haus_govee_scan_dev_t *out);
/** Sends one JSON command of 1..1024 bytes. */
bool haus_govee_lan_send(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                         const char *json, size_t len);
bool haus_govee_lan_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                              bool on);
bool haus_govee_lan_set_brightness(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                   uint8_t brightness);
bool haus_govee_lan_set_color(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                              uint8_t r, uint8_t g, uint8_t b, uint16_t kelvin);
/**
 * Asks for devStatus and reads the first datagram back. False when none came, or when it has no
 * onOff of 0 or 1 or a value that does not fit its field; `out` is then zeroed.
 */
bool haus_govee_lan_query_status(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                 uint32_t timeout_ms, haus_govee_status_t *out);

/* TP-Link Kasa. */
void haus_kasa_xor_encode(const uint8_t *in, uint8_t *out, size_t len);
void haus_kasa_xor_decode(const uint8_t *in, uint8_t *out, size_t len);
/** Sends a command of 1..500 bytes; the reply's JSON must fit `out_cap` with a terminator. */
bool haus_tplink_kasa_cmd(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const char *json_cmd, uint32_t timeout_ms, char *out_json,
                          size_t out_cap);

/** Sonoff. The device id goes into the body as it is: one with a quote, a backslash or a control
 * character is refused before anything is sent. */
bool haus_sonoff_lan_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const char *device_id, bool on, uint32_t timeout_ms);

/** WiZ. Dimming 10..100 (clamped). */
bool haus_wiz_set_pilot(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                        uint8_t dimming, uint32_t timeout_ms);

/* Yeelight. */
bool haus_yeelight_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                             uint32_t timeout_ms);

/* LIFX: fire and forget. The builder returns 42, or 0 for a null buffer. */
size_t haus_lifx_build_set_power(uint8_t out[42], uint32_t source_id, bool on, uint32_t duration_ms);
bool haus_lifx_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on);

/* Broadlink: fire and forget. The builder returns 48, or 0 for a null buffer or address. */
size_t haus_broadlink_build_hello(uint8_t out[48], const uint8_t local_ip[4], uint16_t local_port);
bool haus_broadlink_send_hello(const haus_net_policy_t *policy, const haus_net_addr_t *addr);

/** HomeWizard: active_power_w, which must be a number that fits 32 bits. */
bool haus_homewizard_read_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                uint32_t timeout_ms, int32_t *out_watts);

/* BleBox. */
bool haus_blebox_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                           uint32_t timeout_ms);

/**
 * ECHONET Lite. The builder returns the frame length, or 0 when it does not fit, or when `edt`
 * is null and `pdc` is not 0.
 */
size_t haus_echonet_build_frame(uint8_t *out, size_t cap, uint16_t tid, const uint8_t deoj[3],
                                uint8_t esv, uint8_t epc, const uint8_t *edt, uint8_t pdc);
bool haus_echonet_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const uint8_t deoj[3], bool on, uint32_t timeout_ms);

/* Xiaomi miIO. The builder returns 32, or 0 for a null buffer. */
size_t haus_xiaomi_build_hello(uint8_t out[32]);
bool haus_xiaomi_miot_ping(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                           uint32_t timeout_ms, uint32_t *out_did);

#ifdef __cplusplus
}
#endif

#endif
