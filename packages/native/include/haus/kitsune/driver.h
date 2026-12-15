/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Declarative haus.driver.v1 runtime for Kitsune Lite (C ABI): a driver is data (an mDNS match,
 * a state probe and up to four HTTP commands), checked before use, run under the network policy
 * and a per-minute call quota, never code. The rules live in haus/kitsune/driver.hpp.
 */

#ifndef HAUS_KITSUNE_DRIVER_H
#define HAUS_KITSUNE_DRIVER_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/net/http.h"
#include "haus/net/mdns.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_DRIVER_MAX_CMDS 4U
#define HAUS_DRIVER_MAX_PATH 64U
#define HAUS_DRIVER_MAX_TMPL 96U

typedef enum {
    HAUS_DRV_CMD_ON = 1,
    HAUS_DRV_CMD_OFF = 2,
    HAUS_DRV_CMD_SET_LEVEL = 3,
    HAUS_DRV_CMD_TOGGLE = 4,
} haus_drv_cmd_id_t;

/* Every text field holds a NUL-terminated string; a field without a terminator is invalid. */
typedef struct {
    uint8_t cmd_id; /* haus_drv_cmd_id_t */
    char method[8]; /* GET, POST or PUT */
    char path[HAUS_DRIVER_MAX_PATH];
    char body_tmpl[HAUS_DRIVER_MAX_TMPL]; /* optional; at most one "%d" for the argument */
} haus_driver_cmd_spec_t;

typedef struct {
    char driver_id[32];
    uint16_t spec_version; /* 1 */
    uint32_t required_net_caps;
    char mdns_service[48];
    char mdns_txt_key[24];
    char mdns_txt_val[32];
    char probe_path[HAUS_DRIVER_MAX_PATH];
    char state_json_key[24];
    uint16_t max_calls_per_min; /* 0: no limit */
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

/** Whether the spec is complete and safe to run (paths, methods, body templates, terminators). */
bool haus_driver_validate(const haus_driver_spec_t *spec);
/** Whether an mDNS service names the driver's service and carries its TXT key and value. */
bool haus_driver_match_mdns(const haus_driver_spec_t *spec, const haus_mdns_service_t *svc);
/**
 * GETs the probe path and copies the value of the state key into `out_val`; false when the
 * policy or the quota refuses, the reply is not 200, the key is missing, or the value does not
 * fit `val_cap` (with its terminator).
 */
bool haus_driver_poll_state(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                            const haus_net_addr_t *addr, haus_driver_quota_t *quota, uint64_t now_mono_ms,
                            char *out_val, size_t val_cap);
/** Sends command `cmd_id` with `arg_value` in its body; true on a 2xx reply. */
bool haus_driver_exec_cmd(const haus_driver_spec_t *spec, const haus_net_policy_t *policy,
                          const haus_net_addr_t *addr, haus_driver_quota_t *quota, uint64_t now_mono_ms,
                          haus_drv_cmd_id_t cmd_id, int32_t arg_value);

#ifdef __cplusplus
}
#endif

#endif
