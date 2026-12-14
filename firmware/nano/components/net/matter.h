/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "policy.h"
#include "../pool.h"

// Client-only Matter Controller engine (on-network IPv6/IPv4 commissioning + CASE session +
// Interaction Model Read / Write / Invoke / Subscribe + persistent Fabric credentials).
#define HAUS_MATTER_TLV_INT8 0x00U
#define HAUS_MATTER_TLV_UINT8 0x04U
#define HAUS_MATTER_TLV_UINT16 0x05U
#define HAUS_MATTER_TLV_UINT32 0x06U
#define HAUS_MATTER_TLV_BOOL_FALSE 0x08U
#define HAUS_MATTER_TLV_BOOL_TRUE 0x09U
#define HAUS_MATTER_TLV_BYTES1 0x10U
#define HAUS_MATTER_TLV_STRUCT 0x15U
#define HAUS_MATTER_TLV_END 0x18U
#define HAUS_MATTER_TLV_TAG_CTX 0x20U

#define HAUS_MATTER_IM_READ_REQ 0x02U
#define HAUS_MATTER_IM_REPORT_DATA 0x05U
#define HAUS_MATTER_IM_SUBSCRIBE_REQ 0x03U
#define HAUS_MATTER_IM_WRITE_REQ 0x06U
#define HAUS_MATTER_IM_INVOKE_REQ 0x08U
#define HAUS_MATTER_IM_STATUS_RESP 0x01U

typedef struct {
    uint64_t fabric_id;
    uint64_t controller_node_id;
    uint8_t ipk[16];
    uint8_t fabric_secret[32];
    uint32_t fabric_epoch;
    bool initialized;
} haus_matter_fabric_t;

typedef struct {
    uint64_t peer_node_id;
    haus_net_addr_t peer_addr;
    uint16_t session_id;
    uint32_t tx_counter;
    uint32_t rx_counter;
    uint8_t session_key[32];
    bool established;
    bool subscribed;
    uint32_t subscription_id;
} haus_matter_session_t;

// Compact Matter TLV helpers.
size_t haus_matter_tlv_put_u32(uint8_t *buf, size_t cap, size_t pos, uint8_t ctx_tag, uint32_t v);
size_t haus_matter_tlv_put_bool(uint8_t *buf, size_t cap, size_t pos, uint8_t ctx_tag, bool v);
bool haus_matter_tlv_find_u32(const uint8_t *buf, size_t len, uint8_t ctx_tag, uint32_t *out);

// Fabric creation & serialization for authenticated flash `storage.h`.
bool haus_matter_fabric_create(haus_matter_fabric_t *f, uint64_t fabric_id,
                               uint64_t controller_node_id, const uint8_t seed[32]);
size_t haus_matter_fabric_serialize(const haus_matter_fabric_t *f, uint8_t *out, size_t cap);
bool haus_matter_fabric_deserialize(const uint8_t *in, size_t len, haus_matter_fabric_t *out);

// On-network commissioning (separated from BLE; borrows & immediately releases comm scratch pool)
// and CASE operational session setup over IPv6/IPv4 UDP.
bool haus_matter_commission_on_network(const haus_net_policy_t *policy,
                                       const haus_net_addr_t *addr,
                                       const haus_matter_fabric_t *fabric, uint32_t passcode,
                                       uint64_t assigned_node_id, haus_comm_pool_t *comm_pool,
                                       haus_matter_session_t *out_sess);

bool haus_matter_case_establish(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                const haus_matter_fabric_t *fabric, uint64_t peer_node_id,
                                haus_matter_session_t *out_sess);

// Interaction Model operations over an established CASE session (live UDP IPv6/IPv4).
bool haus_matter_read_attr(const haus_net_policy_t *policy, haus_matter_session_t *s,
                           uint16_t endpoint_id, uint32_t cluster_id, uint32_t attr_id,
                           uint32_t *out_value);
bool haus_matter_write_attr(const haus_net_policy_t *policy, haus_matter_session_t *s,
                            uint16_t endpoint_id, uint32_t cluster_id, uint32_t attr_id,
                            uint32_t value);
bool haus_matter_invoke_cmd(const haus_net_policy_t *policy, haus_matter_session_t *s,
                            uint16_t endpoint_id, uint32_t cluster_id, uint32_t cmd_id,
                            uint32_t arg, uint32_t *out_status);
bool haus_matter_subscribe_attr(const haus_net_policy_t *policy, haus_matter_session_t *s,
                                uint16_t endpoint_id, uint32_t cluster_id, uint32_t attr_id,
                                uint16_t min_interval_s, uint16_t max_interval_s,
                                uint32_t *out_initial_value);
bool haus_matter_recv_report(int udp_fd, haus_matter_session_t *s, uint32_t *out_attr_id,
                             uint32_t *out_value);
