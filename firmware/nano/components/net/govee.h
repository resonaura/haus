/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "policy.h"

/* Compact Govee LAN UDP 4001/4002/4003 controller (zero BLE, zero heap). */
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

size_t haus_govee_build_turn_json(char *out, size_t cap, bool on);
size_t haus_govee_build_brightness_json(char *out, size_t cap, uint8_t value);
size_t haus_govee_build_colorwc_json(char *out, size_t cap, uint8_t r, uint8_t g, uint8_t b,
                                     uint16_t kelvin);
bool haus_govee_parse_scan_reply(const char *json, size_t len, haus_govee_scan_dev_t *out);

bool haus_govee_lan_send(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                         const char *json, size_t len);
bool haus_govee_lan_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                              bool on);
bool haus_govee_lan_set_brightness(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                   uint8_t brightness);
bool haus_govee_lan_set_color(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                              uint8_t r, uint8_t g, uint8_t b, uint16_t kelvin);
bool haus_govee_lan_query_status(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                 uint32_t timeout_ms, haus_govee_status_t *out);
