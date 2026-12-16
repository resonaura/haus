/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Shared Native Cluster engine (C ABI): authenticated peer membership, capability-aware
 * heterogeneous workload placement (Nano/Mini/Air/Pro/Max/DIY), exclusive leases with
 * persistent monotonic ownership epochs & fencing tokens, split-brain-safe failover, and
 * hysteresis-protected distributed history storage provider selection (§15–§16).
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/caps.h"
#include "haus/storage/domain.h"

#ifdef __cplusplus
extern "C" {
#endif

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
#define HAUS_CLUSTER_MAX_PEERS 8U
#define HAUS_CLUSTER_MAX_LEASES 16U
#else
#define HAUS_CLUSTER_MAX_PEERS 32U
#define HAUS_CLUSTER_MAX_LEASES 64U
#endif

#define HAUS_CLUSTER_ID_MAX 48U
#define HAUS_CLUSTER_WORKLOAD_MAX 48U
#define HAUS_CLUSTER_LEASE_GRACE_MS 10000ULL
#define HAUS_CLUSTER_PEER_STALE_MS 30000ULL
#define HAUS_CLUSTER_STORAGE_COOLDOWN_MS (300ULL * 1000ULL)

typedef enum {
    HAUS_LEASE_DENIED_QUORUM = 0,
    HAUS_LEASE_GRANTED = 1,
    HAUS_LEASE_RENEWED = 2,
    HAUS_LEASE_DENIED_HELD = 3,
    HAUS_LEASE_DENIED_CAPABILITY = 4,
    HAUS_LEASE_DENIED_FULL = 5,
} haus_lease_status_t;

typedef struct {
    bool in_use;
    bool healthy;
    char node_id[HAUS_CLUSTER_ID_MAX];
    char product[16]; /* "nano" | "mini" | "air" | "pro" | "max" | "diy" */
    uint8_t cap_mask[HAUS_CAP_MASK_BYTES];
    uint32_t storage_free_mib;
    uint32_t ram_free_kib;
    uint8_t reliability_pct; /* 0..100 */
    uint8_t active_workloads;
    uint64_t last_seen_ms;
} haus_cluster_peer_t;

typedef struct {
    bool in_use;
    bool released;
    char workload_id[HAUS_CLUSTER_WORKLOAD_MAX];
    char owner_id[HAUS_CLUSTER_ID_MAX];
    uint16_t required_cap;
    uint64_t epoch;
    uint64_t fence_token;
    uint64_t expires_ms;
} haus_cluster_lease_t;

typedef struct {
    haus_domain_store_t *store;
    char self_id[HAUS_CLUSTER_ID_MAX];
    char self_product[16];
    uint8_t self_cap_mask[HAUS_CAP_MASK_BYTES];
    uint32_t self_storage_free_mib;
    uint32_t self_ram_free_kib;
    uint64_t epoch;
    uint64_t next_fence;
    haus_cluster_peer_t peers[HAUS_CLUSTER_MAX_PEERS];
    haus_cluster_lease_t leases[HAUS_CLUSTER_MAX_LEASES];
    char storage_provider_id[HAUS_CLUSTER_ID_MAX];
    uint32_t storage_generation;
    uint64_t storage_selected_ms;
} haus_cluster_t;

/** Initializes cluster state and loads persisted monotonic epoch/generation from `store`. */
bool haus_cluster_init(haus_cluster_t *c, haus_domain_store_t *store, const char *self_id,
                       const char *self_product, const uint8_t self_cap_mask[HAUS_CAP_MASK_BYTES],
                       uint32_t self_storage_free_mib, uint32_t self_ram_free_kib);

/** Upserts an authenticated peer heartbeat with its advertised capability mask and resources. */
bool haus_cluster_peer_upsert(haus_cluster_t *c, const char *node_id, const char *product,
                              const uint8_t cap_mask[HAUS_CAP_MASK_BYTES], uint32_t storage_free_mib,
                              uint32_t ram_free_kib, uint8_t reliability_pct, uint8_t active_workloads,
                              uint64_t now_ms);

/** Marks stale peers unhealthy based on `now_ms` without deleting known cluster membership. */
uint32_t haus_cluster_tick(haus_cluster_t *c, uint64_t now_ms);

/** True when strict majority of known cluster nodes (self + peers) are currently reachable. */
bool haus_cluster_has_quorum(const haus_cluster_t *c);

/** Selects the best healthy node (self or peer) capable of serving `required_cap` (false if none). */
bool haus_cluster_select_placement(const haus_cluster_t *c, uint16_t required_cap,
                                   char out_node_id[HAUS_CLUSTER_ID_MAX]);

/**
 * Acquires or renews an exclusive workload lease. Refuses split-brain takeover during a
 * minority/2-node partition unless the previous owner explicitly released the lease or strict
 * quorum holds after lease expiry + grace period.
 */
haus_lease_status_t haus_cluster_acquire_lease(haus_cluster_t *c, const char *workload_id,
                                               const char *requester_id, uint16_t required_cap,
                                               uint64_t ttl_ms, uint64_t now_ms,
                                               uint64_t *out_epoch, uint64_t *out_fence);

/** Explicit cooperative handoff release by the current owner (fences prior owner immediately). */
bool haus_cluster_release_lease(haus_cluster_t *c, const char *workload_id, const char *owner_id,
                                uint64_t fence_token);

/** Verifies whether `(owner_id, fence_token)` is the current unexpired fenced owner. */
bool haus_cluster_fencing_valid(const haus_cluster_t *c, const char *workload_id,
                                const char *owner_id, uint64_t fence_token, uint64_t now_ms);

/**
 * Selects the optimal history storage provider based on capacity, reliability, workload and
 * capabilities (never product name alone), applying cooldown + margin hysteresis to prevent
 * ping-pong migrations during transient blips.
 */
bool haus_cluster_select_storage_provider(haus_cluster_t *c, uint64_t now_ms,
                                          char out_provider_id[HAUS_CLUSTER_ID_MAX],
                                          uint32_t *out_generation);

#ifdef __cplusplus
}
#endif
