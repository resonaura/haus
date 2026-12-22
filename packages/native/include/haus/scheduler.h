/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/target.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "haus/degrade.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    HAUS_LANE_LAN = 0,
    HAUS_LANE_CLOUD = 1,
    HAUS_LANE_MATTER = 2,
    HAUS_LANE_HAP = 3,
    HAUS_LANE_MQTT = 4,
    HAUS_LANE_DISCOVERY = 5,
    HAUS_LANE_COUNT = 6,
} haus_sched_lane_t;

typedef enum {
    HAUS_POLL_POST_CMD = 0,
    HAUS_POLL_ACTIVE_UI = 1,
    HAUS_POLL_ACTIVE_DEV = 2,
    HAUS_POLL_IDLE_STABLE = 3,
    HAUS_POLL_UNAVAILABLE = 4,
    HAUS_POLL_PUSH_RECONCILE = 5,
    HAUS_POLL_CRITICAL_SAFETY = 6,
} haus_poll_tier_t;

#ifndef HAUS_SCHED_TASK_CAP
#if defined(CONFIG_IDF_TARGET_ESP32)
#define HAUS_SCHED_TASK_CAP 16U
#else
#define HAUS_SCHED_TASK_CAP 32U
#endif
#endif
#ifndef HAUS_POLL_TARGET_CAP
#if defined(CONFIG_IDF_TARGET_ESP32)
#define HAUS_POLL_TARGET_CAP 24U
#else
#define HAUS_POLL_TARGET_CAP 64U
#endif
#endif

#define HAUS_FLAG_CRITICAL_SAFETY 0x01U
#define HAUS_FLAG_BARRIER 0x02U
#define HAUS_FLAG_STATE_SYNC 0x04U

typedef bool (*haus_sched_fn_t)(void *ctx, uint32_t endpoint_id, uint32_t arg);

typedef struct {
    uint8_t in_use;
    uint8_t lane;
    uint8_t priority; // 1=critical_safety .. 8=background_telemetry
    uint8_t flags;    // bit0=critical_safety, bit1=barrier, bit2=state_sync
    uint32_t endpoint_id;
    uint32_t arg;
    uint64_t coalesce_key;
    uint64_t created_ms;
    uint64_t deadline_ms;
    uint32_t ttl_ms;
    haus_sched_fn_t fn;
    void *ctx;
} haus_sched_task_t;

typedef struct {
    uint8_t in_use;
    uint8_t lane;
    uint8_t push_healthy;
    uint8_t safety_critical;
    uint8_t available;
    uint8_t tier;
    uint16_t consecutive_errors;
    uint32_t endpoint_id;
    uint64_t last_command_ms;
    uint64_t last_ui_ms;
    uint64_t last_change_ms;
    uint64_t next_due_ms;
} haus_poll_target_t;

typedef struct {
    haus_sched_task_t tasks[HAUS_SCHED_TASK_CAP];
    haus_poll_target_t polls[HAUS_POLL_TARGET_CAP];
    uint8_t lane_concurrency_cap[HAUS_LANE_COUNT];
    uint8_t lane_active[HAUS_LANE_COUNT];
    uint8_t wan_online;
    haus_degrade_level_t degrade_level;
    uint32_t enqueued;
    uint32_t executed;
    uint32_t coalesced;
    uint32_t shed_backpressure;
    uint32_t expired_ttl;
    uint32_t suppressed_wan_polls;
} haus_net_scheduler_t;

void haus_net_scheduler_init(haus_net_scheduler_t *s);
void haus_net_scheduler_set_wan(haus_net_scheduler_t *s, bool wan_online);
void haus_net_scheduler_set_degrade(haus_net_scheduler_t *s, haus_degrade_level_t level);

bool haus_net_scheduler_enqueue(haus_net_scheduler_t *s, haus_sched_lane_t lane, uint8_t priority,
                                uint8_t flags, uint32_t endpoint_id, uint32_t arg,
                                uint64_t coalesce_key, uint64_t now_ms, uint32_t ttl_ms,
                                uint32_t deadline_ms, haus_sched_fn_t fn, void *ctx);

size_t haus_net_scheduler_pump(haus_net_scheduler_t *s, uint64_t now_ms, size_t max_steps);

bool haus_poll_register(haus_net_scheduler_t *s, uint32_t endpoint_id, haus_sched_lane_t lane,
                        bool safety_critical, bool push_healthy, uint64_t now_ms);
void haus_poll_notify_command(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms);
void haus_poll_notify_ui(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms);
void haus_poll_set_push_health(haus_net_scheduler_t *s, uint32_t endpoint_id, bool push_healthy);
uint32_t haus_poll_record_result(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms,
                                 bool ok, bool state_changed);
size_t haus_poll_collect_due(haus_net_scheduler_t *s, uint64_t now_ms, uint32_t *out_endpoints,
                             size_t max_out);

#ifdef __cplusplus
}
#endif
