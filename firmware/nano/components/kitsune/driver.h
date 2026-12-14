/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "../net/http.h"
#include "../net/mdns.h"
#include "../net/policy.h"

// Declarative haus.driver.v1 runtime for Kitsune Lite on Nano (WROOM/S3) and Mini (P4).
// Executes bounded declarative HTTP/MQTT integrations with zero VM overhead, strict network
// capability enforcement, rate limits, and zero arbitrary code execution.
#define HAUS_DRIVER_MAX_CMDS 4U
#define HAUS_DRIVER_MAX_PATH 64U
#define HAUS_DRIVER_MAX_TMPL 96U

typedef enum {
    HAUS_DRV_CMD_ON = 1,
    HAUS_DRV_CMD_OFF = 2,
    HAUS_DRV_CMD_SET_LEVEL = 3,
    HAUS_DRV_CMD_TOGGLE = 4,
} haus_drv_cmd_id_t;

typedef struct {
    uint8_t cmd_id; // haus_drv_cmd_id_t
    char method[8]; // "GET" or "POST"
    char path[HAUS_DRIVER_MAX_PATH];
    char body_tmpl[HAUS_DRIVER_MAX_TMPL]; // Optional "%d" placeholder for integer arg
} haus_driver_cmd_spec_t;

typedef struct {
    char driver_id[32];
    uint16_t spec_version; // Must be 1
    uint32_t required_net_caps;
    char mdns_service[48];
    char mdns_txt_key[24];
    char mdns_txt_val[32];
    char probe_path[HAUS_DRIVER_MAX_PATH];
    char state_json_key[24];
    uint16_t max_calls_per_min;
    uint8_t cmd_count;
    haus_driver_cmd_spec_t cmds[HAUS_DRIVER_MAX_CMDS];
} haus_driver_spec_t;

typedef struct {
    uint64_t window_start_mono_ms;
    uint16_t calls_in_window;
    uint32_t total_calls;
    uint32_t rate_limited;
    uint32_t policy_denied;
} haus_driver_quota_t;

bool haus_driver_validate(const haus_driver_spec_t *spec);
bool haus_driver_match_mdns(const haus_driver_spec_t *spec, const haus_mdns_service_t *svc);
bool haus_driver_poll_state(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                            const haus_net_addr_t *addr, haus_driver_quota_t *quota,
                            uint64_t now_mono_ms, char *out_val, size_t val_cap);
bool haus_driver_exec_cmd(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                          const haus_net_addr_t *addr, haus_driver_quota_t *quota,
                          uint64_t now_mono_ms, haus_drv_cmd_id_t cmd_id, int32_t arg_value);
