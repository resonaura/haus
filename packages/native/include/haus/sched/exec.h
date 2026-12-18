/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Resource-aware asynchronous execution scheduler & action-tracking contract (Wave 2D).
 * Extends haus_net_scheduler_t without duplicating adaptive polling or degradation state.
 * Zero exceptions, zero RTTI, bounded memory, profile-scaled capacities.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/protocols.h"
#include "haus/scheduler.h"
#include "haus/storage/domain.h"

#ifdef __cplusplus
extern "C" {
#endif

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
#define HAUS_EXEC_QUEUE_CAP 32U
#define HAUS_EXEC_MAX_ACTORS 12U
#define HAUS_EXEC_MAX_DURABLE 8U
#define HAUS_EXEC_DEFAULT_WORKERS 2U
#else
#define HAUS_EXEC_QUEUE_CAP 64U
#define HAUS_EXEC_MAX_ACTORS 24U
#define HAUS_EXEC_MAX_DURABLE 16U
#define HAUS_EXEC_DEFAULT_WORKERS 4U
#endif

#define HAUS_EXEC_FLAG_DURABLE 0x01U
#define HAUS_EXEC_FLAG_BARRIER 0x02U
#define HAUS_EXEC_FLAG_ALLOW_SUPERSEDE 0x04U
#define HAUS_EXEC_FLAG_CANCEL_REQ 0x08U
#define HAUS_EXEC_FLAG_PERSISTED 0x10U
#define HAUS_EXEC_FLAG_CRITICAL 0x20U
#define HAUS_EXEC_FLAG_SLOW_SLOT 0x40U

/* Well-known system actor IDs (authenticated users use FNV-1a hash with high bit cleared). */
#define HAUS_ACTOR_SYSTEM_AUTO 0x80000001U
#define HAUS_ACTOR_SYSTEM_SCENE 0x80000002U
#define HAUS_ACTOR_SYSTEM_POLL 0x80000003U
#define HAUS_ACTOR_SYSTEM_RECOVERY 0x80000004U
#define HAUS_ACTOR_SYSTEM_MAINT 0x80000005U

typedef enum {
    HAUS_PRIO_PROTECTIVE = 1,  /* Essential protective / time-sensitive automation actions */
    HAUS_PRIO_INTERACTIVE = 2, /* Interactive user commands */
    HAUS_PRIO_EVENT = 3,       /* Device events & state confirmation */
    HAUS_PRIO_SCENE = 4,       /* Scene member commands */
    HAUS_PRIO_AUTOMATION = 5,  /* Ordinary automation commands */
    HAUS_PRIO_RECOVERY = 6,    /* Recovery & reconnection probes */
    HAUS_PRIO_POLL = 7,        /* Background polling */
    HAUS_PRIO_MAINTENANCE = 8, /* History sync & maintenance */
} haus_sched_priority_t;

typedef enum {
    HAUS_EXEC_OP_COMMAND = 1,
    HAUS_EXEC_OP_POLL = 2,
    HAUS_EXEC_OP_RECONCILE = 3,
    HAUS_EXEC_OP_EVENT = 4,
    HAUS_EXEC_OP_MAINTENANCE = 5,
} haus_exec_op_kind_t;

typedef enum {
    HAUS_ACT_NONE = 0,
    HAUS_ACT_RECEIVED = 1,
    HAUS_ACT_REJECTED = 2,
    HAUS_ACT_ACCEPTED = 3,
    HAUS_ACT_QUEUED = 4,
    HAUS_ACT_EXECUTING = 5,
    HAUS_ACT_ACKNOWLEDGED = 6,
    HAUS_ACT_CONFIRMED = 7,
    HAUS_ACT_FAILED = 8,
    HAUS_ACT_EXPIRED = 9,
    HAUS_ACT_CANCELLED = 10,
    HAUS_ACT_SUPERSEDED = 11,
    HAUS_ACT_UNKNOWN = 12,
} haus_action_state_t;

typedef enum {
    HAUS_ACT_REASON_NONE = 0,
    HAUS_ACT_REASON_UNAUTHORIZED = 1,
    HAUS_ACT_REASON_QUEUE_FULL = 2,
    HAUS_ACT_REASON_BACKPRESSURE = 3,
    HAUS_ACT_REASON_STORAGE_FULL = 4,
    HAUS_ACT_REASON_DEVICE_NOT_FOUND = 5,
    HAUS_ACT_REASON_DEVICE_REMOVED = 6,
    HAUS_ACT_REASON_DEVICE_OFFLINE = 7,
    HAUS_ACT_REASON_ALLOC_FAILED = 8,
    HAUS_ACT_REASON_DEADLINE_EXPIRED = 9,
    HAUS_ACT_REASON_TIMEOUT_AMBIGUOUS = 10,
    HAUS_ACT_REASON_TRANSPORT_ERROR = 11,
    HAUS_ACT_REASON_CANCELLED_QUEUED = 12,
    HAUS_ACT_REASON_CANCELLED_IN_FLIGHT = 13,
    HAUS_ACT_REASON_SUPERSEDED_BY_NEWER = 14,
    HAUS_ACT_REASON_REBOOT_INTERRUPTED = 15,
    HAUS_ACT_REASON_MATTER_UNAVAILABLE = 16,
    HAUS_ACT_REASON_MAX_RETRIES = 17,
    HAUS_ACT_REASON_INVALID = 18,
} haus_action_reason_t;

typedef enum {
    HAUS_IDEMP_SAFE_REPEAT = 0,    /* Absolute state set / poll: safe to retry & supersede */
    HAUS_IDEMP_NON_IDEMPOTENT = 1, /* Toggle / relative step: NEVER blind-retry after ambiguous I/O */
    HAUS_IDEMP_IRREVERSIBLE = 2,   /* Sensitive physical actions: never auto-retry or supersede */
} haus_idempotency_t;

typedef enum {
    HAUS_IO_ACK = 0,               /* Protocol acknowledged receipt; awaiting physical confirmation */
    HAUS_IO_CONFIRMED = 1,         /* Device reported confirmed resulting state */
    HAUS_IO_FAIL_BEFORE_SEND = 2,  /* Failed cleanly before transmitting side effect (e.g., connect refused) */
    HAUS_IO_FAIL_PERMANENT = 3,    /* Protocol rejected permanently (4xx / invalid arg / unsupported) */
    HAUS_IO_TIMEOUT_AMBIGUOUS = 4, /* Timed out or link dropped after send; side effect uncertain */
    HAUS_IO_ALLOC_FAILED = 5,      /* Transient allocation failure during execution */
} haus_io_outcome_t;

typedef struct {
    uint32_t free_internal_bytes;
    uint32_t largest_free_block_bytes;
    uint16_t active_tls_handshakes;
    uint16_t active_connections;
    uint16_t max_sockets;
    uint16_t active_matter_ops;
    uint16_t max_matter_ops;
    uint32_t recent_alloc_failures;
    uint32_t recent_avg_rtt_ms;
    bool network_healthy;
} haus_sched_resources_t;

typedef struct {
    haus_exec_op_kind_t op_kind;
    haus_sched_lane_t lane;
    uint8_t priority; /* haus_sched_priority_t (1..8) */
    haus_idempotency_t idempotency;
    uint8_t flags; /* HAUS_EXEC_FLAG_* */
    uint32_t device_id;
    uint16_t command_id;
    int32_t arg_i32;
    uint32_t actor_id;
    uint32_t scene_id;
    uint32_t deadline_ms; /* relative to now_ms; 0 = default (10000 ms) */
    uint8_t max_retries;  /* capped by idempotency policy */
} haus_action_submit_t;

typedef struct {
    uint64_t action_id;
    uint64_t superseded_by;
    uint64_t created_ms;
    uint32_t deadline_rel_ms;
    uint32_t not_before_rel_ms;
    uint32_t started_rel_ms;
    uint32_t finished_rel_ms;
    uint32_t device_id;
    uint32_t actor_id;
    uint32_t device_gen;
    uint32_t attempt_token;
    uint32_t scene_id;
    int32_t arg_i32;
    uint16_t command_id;
    uint8_t op_kind;
    uint8_t lane;
    uint8_t priority;
    uint8_t state;
    uint8_t reason;
    uint8_t idempotency;
    uint8_t flags;
    uint8_t attempts;
    uint8_t max_retries;
    uint8_t in_use;
} haus_action_t;

typedef struct {
    uint64_t action_id;
    uint64_t created_ms;
    uint64_t deadline_ms;
    uint32_t device_id;
    uint32_t actor_id;
    uint32_t device_gen;
    uint32_t attempt_token;
    uint32_t scene_id;
    int32_t arg_i32;
    uint16_t command_id;
    uint8_t op_kind;
    uint8_t lane;
    uint8_t priority;
    uint8_t idempotency;
    uint8_t attempts;
    uint8_t flags;
} haus_exec_dispatch_t;

typedef struct {
    uint64_t active_action_id;
    uint64_t backoff_until_ms;
    uint32_t device_id;
    uint32_t generation;
    uint32_t active_token;
    uint32_t ewma_rtt_ms;
    uint16_t consecutive_failures;
    uint8_t slow;
    uint8_t in_use;
} haus_exec_device_t;

typedef struct {
    uint32_t actor_id;
    uint32_t vtime;
    uint16_t queued_count;
    uint16_t active_count;
    uint8_t in_use;
} haus_exec_actor_t;

typedef struct {
    uint64_t received;
    uint64_t accepted;
    uint64_t rejected;
    uint64_t succeeded;
    uint64_t confirmed;
    uint64_t failed;
    uint64_t expired;
    uint64_t cancelled;
    uint64_t superseded;
    uint64_t unknown;
    uint64_t retries;
    uint64_t late_callbacks_ignored;
    uint32_t outstanding;
    uint32_t queued;
    uint32_t executing;
    uint32_t durable_active;
    uint32_t peak_queue_depth;
    uint32_t peak_executing;
    uint32_t current_concurrency_cap;
    uint32_t slow_in_flight;
} haus_exec_stats_t;

typedef struct {
    haus_net_scheduler_t *net;
    haus_domain_store_t *store;
    uint64_t next_action_id;
    uint64_t last_scale_up_ms;
    uint64_t last_pressure_ms;
    uint32_t boot_count;
    uint32_t next_token;
    uint32_t prng_state;
    uint32_t global_vtime;
    uint8_t max_concurrency;
    uint8_t current_concurrency;
    uint8_t reserved_interactive;
    uint8_t bg_active;
    uint8_t lane_active[HAUS_LANE_COUNT];
    uint32_t last_alloc_failures;
    haus_sched_resources_t resources;
    haus_exec_stats_t stats;
    haus_action_t actions[HAUS_EXEC_QUEUE_CAP];
    haus_exec_device_t devices[HAUS_LOCAL_MAX_DEVICES];
    haus_exec_actor_t actors[HAUS_EXEC_MAX_ACTORS];
    void *observer_ctx;
    void (*on_settle)(void *ctx, const haus_action_t *action);
    bool (*session_ready)(void *ctx, const haus_action_t *action);
} haus_exec_t;

/** Classifies a standard command ID's retry and supersession safety. */
haus_idempotency_t haus_exec_classify_command(uint16_t command_id);

/** Computes a deterministic non-zero actor ID from a session or client string. */
uint32_t haus_exec_actor_hash(const char *session_id);

/** Initializes bounded execution scheduler bound to `net` and optional `store`. */
void haus_exec_init(haus_exec_t *ex, haus_net_scheduler_t *net, haus_domain_store_t *store,
                    uint32_t boot_count, uint8_t max_concurrency, uint32_t prng_seed);

/** Recovers durable actions from `store` on boot without replaying ambiguous non-idempotent ops. */
size_t haus_exec_recover(haus_exec_t *ex, uint64_t now_ms,
                         bool (*device_exists)(void *ctx, uint32_t device_id), void *ctx);

/** Updates runtime resource telemetry and adapts concurrency with hysteresis. */
void haus_exec_update_resources(haus_exec_t *ex, const haus_sched_resources_t *res,
                                uint64_t now_ms);

/** Admits an action (or rejects with explicit backpressure/storage reason). */
haus_action_state_t haus_exec_submit(haus_exec_t *ex, const haus_action_submit_t *req,
                                     uint64_t now_ms, uint64_t *out_action_id,
                                     haus_action_reason_t *out_reason);

/** Selects and claims the next eligible job for unlocked worker execution. */
bool haus_exec_dispatch_next(haus_exec_t *ex, uint64_t now_ms, haus_exec_dispatch_t *out_job);

/** Records worker completion, applies idempotency-safe retries, and frees slots immediately. */
bool haus_exec_complete(haus_exec_t *ex, uint64_t action_id, uint32_t attempt_token,
                        haus_io_outcome_t outcome, uint32_t rtt_ms, uint64_t now_ms);

/** Upgrades an acknowledged action on `device_id` to CONFIRMED upon reported-state confirmation. */
size_t haus_exec_confirm_device(haus_exec_t *ex, uint32_t device_id, uint64_t now_ms);

/** Cancels a queued action immediately or marks an in-flight action as cancelling. */
bool haus_exec_cancel(haus_exec_t *ex, uint64_t action_id, uint64_t now_ms,
                      haus_action_reason_t *out_reason);

/** Invalidates device generation and cancels queued/in-flight actions on device removal. */
size_t haus_exec_on_device_removed(haus_exec_t *ex, uint32_t device_id, uint64_t now_ms);

/** Expires overdue queued actions and returns count expired. */
size_t haus_exec_expire_sweep(haus_exec_t *ex, uint64_t now_ms);

/** Copies action snapshot by ID; returns false if unknown or evicted. */
bool haus_exec_find(const haus_exec_t *ex, uint64_t action_id, haus_action_t *out);

/** Verifies command accounting invariant: received == accepted + rejected and accepted == terminal + outstanding. */
bool haus_exec_verify_accounting(const haus_exec_t *ex);

/** Human-readable lowercase JSON strings for API responses. */
const char *haus_exec_state_name(haus_action_state_t state);
const char *haus_exec_reason_name(haus_action_reason_t reason);

#ifdef __cplusplus
}
#endif
