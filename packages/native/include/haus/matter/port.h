/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Pluggable Matter controller port C ABI shared between Native Core and ESP-Matter firmware.
 * Preserves legacy single-endpoint On/Off hooks alongside extended multi-endpoint,
 * short/long discriminator, structured error, multi-cluster, and per-node subscription hooks.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/camera.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_MATTER_MAX_NODE_EPS 8U
#define HAUS_MATTER_MAX_READ_PROPS 4U

typedef enum {
    HAUS_MATTER_COMM_OK = 0,
    HAUS_MATTER_COMM_TIMEOUT = 1,
    HAUS_MATTER_COMM_DISCOVERY_NOT_FOUND = 2,
    HAUS_MATTER_COMM_PASE_FAILED = 3,
    HAUS_MATTER_COMM_ATTESTATION_FAILED = 4,
    HAUS_MATTER_COMM_CASE_FAILED = 5,
    HAUS_MATTER_COMM_CANCELLED = 6,
    HAUS_MATTER_COMM_BLE_UNSUPPORTED = 7,
    HAUS_MATTER_COMM_BUSY = 8,
    HAUS_MATTER_COMM_DESCRIPTOR_FAILED = 9,
    HAUS_MATTER_COMM_CAMERA_REFUSED = 10,
    HAUS_MATTER_COMM_INTERNAL = 11,
} haus_matter_comm_err_t;

typedef struct {
    uint16_t endpoint_id;
    uint16_t flags;
    uint32_t device_type;
    uint32_t cap_mask;
} haus_matter_ep_desc_t;

typedef struct {
    uint64_t node_id;
    uint32_t setup_pin;
    uint16_t discriminator;
    bool is_short_discriminator;
    uint32_t timeout_ms;
    haus_net_addr_t direct_addr; /* family != HAUS_ADDR_NONE -> direct IP commissioning */
} haus_matter_comm_req_t;

typedef struct {
    haus_matter_comm_err_t err;
    haus_net_addr_t peer_addr;
    bool camera_detected;
    bool truncated;
    size_t ep_count;
    haus_matter_ep_desc_t endpoints[HAUS_MATTER_MAX_NODE_EPS];
} haus_matter_comm_res_t;

typedef struct {
    uint8_t count;
    uint8_t props[HAUS_MATTER_MAX_READ_PROPS];
    int32_t vals[HAUS_MATTER_MAX_READ_PROPS];
} haus_matter_read_result_t;

typedef enum {
    HAUS_MATTER_EV_ATTR = 1,
    HAUS_MATTER_EV_SUB_HEALTH = 2,
    HAUS_MATTER_EV_PEER_ADDR = 3,
} haus_matter_ev_kind_t;

typedef struct {
    uint8_t kind;
    uint8_t prop_id;
    uint16_t endpoint_id;
    uint64_t node_id;
    int32_t value; /* attribute value for ATTR, 1/0 for SUB_HEALTH */
    haus_net_addr_t addr;
    uint64_t ts_ms;
} haus_matter_event_t;

typedef void (*haus_matter_report_fn)(void *hub_ctx, uint64_t node_id, uint16_t endpoint_id, bool on);
typedef void (*haus_matter_event_fn)(void *hub_ctx, const haus_matter_event_t *ev);

/** Pluggable real Matter controller port (wired to esp_matter@1.6.1 on firmware, or mock on host). */
typedef struct {
    void *ctx;
    bool (*is_ready)(void *ctx);
    bool (*commission_on_network)(void *ctx, uint64_t node_id, uint32_t setup_pin,
                                  uint16_t discriminator, haus_camera_evidence_t *out_evidence,
                                  haus_net_addr_t *out_peer_addr);
    bool (*write_on_off)(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool on);
    bool (*read_on_off)(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool *out_on);
    bool (*subscribe_on_off)(void *ctx, uint64_t node_id, uint16_t endpoint_id);
    void (*set_report_callback)(void *ctx, haus_matter_report_fn cb, void *hub_ctx);
    bool (*remove_node)(void *ctx, uint64_t node_id);

    /* Wave 2G.1 extended controller lifecycle hooks (NULL falls back to legacy hooks above). */
    bool (*commission_ex)(void *ctx, const haus_matter_comm_req_t *req, haus_matter_comm_res_t *res);
    bool (*cancel_commission)(void *ctx);
    bool (*write_cmd)(void *ctx, uint64_t node_id, uint16_t endpoint_id, uint16_t command_id, int32_t arg);
    bool (*read_state)(void *ctx, uint64_t node_id, uint16_t endpoint_id, uint32_t cap_mask,
                       haus_matter_read_result_t *out);
    bool (*subscribe_node)(void *ctx, uint64_t node_id, const haus_matter_ep_desc_t *eps, size_t ep_count,
                           bool force_reset);
    void (*set_event_callback)(void *ctx, haus_matter_event_fn cb, void *hub_ctx);
} haus_matter_port_t;

#ifdef __cplusplus
}
#endif
