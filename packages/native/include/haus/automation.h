/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Rule engine (C ABI): state, numeric, event and time triggers; state and time conditions;
 * device commands, scenes, delays, conditions and bounded repeats; single, restart, queued and
 * parallel modes; command de-duplication; cascades bounded by depth; run history. Rules live
 * compacted in arena pools, so capacity follows rule complexity.
 */

#pragma once

#include "haus/target.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/clock.h"
#include "haus/diag.h"

#ifdef __cplusplus
extern "C" {
#endif

// Variable-complexity arena pools: rule capacity scales naturally with rule complexity instead of
// wasting worst-case fixed arrays per rule (up to 96 simple rules on WROOM-32, 192 on S3/P4).
#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
#define HAUS_MAX_RULES 96U
#define HAUS_POOL_TRIGGERS 128U
#define HAUS_POOL_CONDS 64U
#define HAUS_POOL_STEPS 160U
#define HAUS_GLOBAL_QUEUE_CAP 32U
#define HAUS_MAX_SCENES 16U
#define HAUS_MAX_SCENE_ACTIONS 6U
#define HAUS_MAX_TRIGGERS_PER_RULE 4U
#define HAUS_MAX_CONDS_PER_RULE 4U
#define HAUS_MAX_STEPS_PER_RULE 12U
#define HAUS_MAX_ACTIVE_RUNS 8U
#define HAUS_MAX_QUEUE_PER_RULE 4U
#define HAUS_MAX_HISTORY 32U
#define HAUS_MAX_DEDUP_ENTRIES 32U
#else
#define HAUS_MAX_RULES 192U
#define HAUS_POOL_TRIGGERS 256U
#define HAUS_POOL_CONDS 128U
#define HAUS_POOL_STEPS 384U
#define HAUS_GLOBAL_QUEUE_CAP 64U
#define HAUS_MAX_SCENES 32U
#define HAUS_MAX_SCENE_ACTIONS 8U
#define HAUS_MAX_TRIGGERS_PER_RULE 4U
#define HAUS_MAX_CONDS_PER_RULE 4U
#define HAUS_MAX_STEPS_PER_RULE 16U
#define HAUS_MAX_ACTIVE_RUNS 16U
#define HAUS_MAX_QUEUE_PER_RULE 4U
#define HAUS_MAX_HISTORY 64U
#define HAUS_MAX_DEDUP_ENTRIES 64U
#endif

#define HAUS_MAX_LOOP_ITERATIONS 32U
#define HAUS_MAX_CASCADE_DEPTH 8U
#define HAUS_DEFAULT_DEDUP_WINDOW_MS 30000ULL
#define HAUS_TIME_CATCHUP_MAX_MIN 5U

#define HAUS_TRIG_FLAG_MATCH_FROM 0x01U
#define HAUS_TRIG_FLAG_MATCH_TO 0x02U
#define HAUS_TRIG_FLAG_HAS_ABOVE 0x04U
#define HAUS_TRIG_FLAG_HAS_BELOW 0x08U

typedef enum {
    HAUS_MODE_SINGLE = 0,
    HAUS_MODE_RESTART = 1,
    HAUS_MODE_QUEUED = 2,
    HAUS_MODE_PARALLEL = 3,
} haus_exec_mode_t;

typedef enum {
    HAUS_TRIG_STATE = 1,
    HAUS_TRIG_NUMERIC = 2,
    HAUS_TRIG_EVENT = 3,
    HAUS_TRIG_TIME = 4,
} haus_trigger_kind_t;

typedef enum {
    HAUS_COND_STATE = 1,
    HAUS_COND_TIME = 2,
} haus_cond_kind_t;

typedef enum {
    HAUS_COND_COMBINE_AND = 0,
    HAUS_COND_COMBINE_OR = 1,
} haus_cond_combine_t;

typedef enum {
    HAUS_OP_EQ = 0,
    HAUS_OP_NEQ = 1,
    HAUS_OP_GT = 2,
    HAUS_OP_GTE = 3,
    HAUS_OP_LT = 4,
    HAUS_OP_LTE = 5,
} haus_cmp_op_t;

typedef enum {
    HAUS_STEP_DEVICE_CMD = 1,
    HAUS_STEP_SCENE = 2,
    HAUS_STEP_DELAY = 3,
    HAUS_STEP_CONDITION = 4,
    HAUS_STEP_REPEAT_BEGIN = 5,
    HAUS_STEP_REPEAT_END = 6,
} haus_step_kind_t;

typedef enum {
    HAUS_CMD_OK = 0,
    HAUS_CMD_FAILED = 1,
    HAUS_CMD_FAILED_PRE_TX = 2,
    HAUS_CMD_UNCERTAIN_ACK = 3,
} haus_cmd_result_t;

typedef enum {
    HAUS_RUN_COMPLETED = 0,
    HAUS_RUN_CANCELLED = 1,
    HAUS_RUN_SKIPPED_CONDITION = 2,
    HAUS_RUN_LOOP_LIMIT = 3,
    HAUS_RUN_FAILED = 4,
    HAUS_RUN_UNCERTAIN_ACK = 5,
    HAUS_RUN_DEDUPED = 6,
} haus_run_status_t;

typedef struct {
    uint8_t kind;
    union {
        struct {
            uint32_t endpoint_id;
            uint16_t property_id;
            uint8_t flags;
            int32_t from_value;
            int32_t to_value;
        } state;
        struct {
            uint32_t endpoint_id;
            uint16_t property_id;
            uint8_t flags;
            int32_t above;
            int32_t below;
        } numeric;
        struct {
            uint32_t event_type_id;
            uint32_t endpoint_id;
        } event;
        struct {
            uint8_t hour;
            uint8_t minute;
            uint8_t weekdays_mask;
            uint8_t dst_gap_policy;
        } time;
    } u;
} haus_trigger_t;

typedef struct {
    uint8_t kind;
    uint8_t negate;
    union {
        struct {
            uint16_t property_id;
            uint8_t op;
            uint32_t endpoint_id;
            int32_t value;
        } state;
        struct {
            uint16_t after_min;
            uint16_t before_min;
            uint8_t weekdays_mask;
        } time;
    } u;
} haus_condition_t;

typedef struct {
    uint32_t endpoint_id;
    uint16_t command_id;
    uint8_t idempotent;
    int32_t arg_i32;
} haus_device_cmd_t;

typedef struct {
    uint32_t scene_id;
    uint8_t action_count;
    haus_device_cmd_t actions[HAUS_MAX_SCENE_ACTIONS];
} haus_scene_t;

typedef struct {
    uint8_t kind;
    union {
        haus_device_cmd_t cmd;
        uint32_t scene_id;
        uint32_t delay_ms;
        haus_condition_t condition;
        uint16_t repeat_count;
    } u;
} haus_step_t;

// External rule descriptor passed by callers on upsert; stored compacted inside engine arenas.
typedef struct {
    uint32_t rule_id;
    uint8_t enabled;
    uint8_t mode;
    uint8_t max_parallel;
    uint8_t cond_combine;
    uint8_t trigger_count;
    uint8_t cond_count;
    uint8_t step_count;
    haus_trigger_t triggers[HAUS_MAX_TRIGGERS_PER_RULE];
    haus_condition_t conditions[HAUS_MAX_CONDS_PER_RULE];
    haus_step_t steps[HAUS_MAX_STEPS_PER_RULE];
} haus_rule_t;

// Compact rule header stored in RAM (20 bytes/rule); slices point into flat arena pools.
typedef struct {
    uint32_t rule_id;
    uint16_t trig_off;
    uint16_t cond_off;
    uint16_t step_off;
    uint8_t in_use;
    uint8_t enabled;
    uint8_t mode;
    uint8_t max_parallel;
    uint8_t cond_combine;
    uint8_t trigger_count;
    uint8_t cond_count;
    uint8_t step_count;
} haus_rule_slot_t;

typedef struct {
    uint32_t run_id;
    uint32_t rule_id;
    uint8_t trigger_kind;
    uint8_t status;
    uint16_t steps_executed;
    uint16_t commands_sent;
    uint16_t commands_deduped;
    uint64_t trigger_seq;
    uint64_t started_mono_ms;
    uint64_t finished_mono_ms;
} haus_history_record_t;

typedef struct {
    void *ctx;
    bool (*read_state)(void *ctx, uint32_t endpoint_id, uint16_t property_id, int32_t *out_value);
    haus_cmd_result_t (*dispatch_cmd)(void *ctx, uint64_t dedup_key, const haus_device_cmd_t *cmd);
} haus_auto_ports_t;

typedef struct {
    uint8_t active;
    uint8_t trigger_kind;
    uint8_t cascade_depth;
    uint8_t step_index;
    uint8_t waiting_delay;
    uint8_t repeat_body_start;
    uint8_t in_repeat;
    uint16_t rule_slot;
    uint16_t steps_executed;
    uint16_t commands_sent;
    uint16_t commands_deduped;
    uint16_t repeat_remaining;
    uint32_t run_id;
    uint32_t rule_id;
    uint64_t trigger_seq;
    uint64_t wake_mono_ms;
    uint64_t started_mono_ms;
} haus_active_run_t;

typedef struct {
    uint8_t in_use;
    uint8_t trigger_kind;
    uint8_t cascade_depth;
    uint16_t rule_slot;
    uint32_t rule_id;
    uint64_t trigger_seq;
} haus_queued_trigger_t;

typedef struct {
    uint8_t in_use;
    uint64_t key;
    uint64_t mono_ms;
} haus_dedup_entry_t;

typedef struct {
    uint16_t rules_used;
    uint16_t triggers_used;
    uint16_t conds_used;
    uint16_t steps_used;
} haus_arena_usage_t;

typedef struct {
    haus_clock_t *clock;
    haus_diag_ring_t *diag;
    haus_auto_ports_t ports;
    uint64_t dedup_window_ms;
    uint32_t next_run_id;
    uint8_t current_cascade_depth;
    uint8_t has_last_tick_time;
    uint16_t last_tick_min;
    uint32_t last_tick_date;
    haus_rule_slot_t rules[HAUS_MAX_RULES];
    haus_trigger_t trig_pool[HAUS_POOL_TRIGGERS];
    uint32_t trig_fire_date[HAUS_POOL_TRIGGERS];
    haus_condition_t cond_pool[HAUS_POOL_CONDS];
    haus_step_t step_pool[HAUS_POOL_STEPS];
    uint16_t trig_used;
    uint16_t cond_used;
    uint16_t step_used;
    haus_queued_trigger_t queue[HAUS_GLOBAL_QUEUE_CAP];
    haus_scene_t scenes[HAUS_MAX_SCENES];
    uint8_t scene_used[HAUS_MAX_SCENES];
    haus_active_run_t runs[HAUS_MAX_ACTIVE_RUNS];
    haus_history_record_t history[HAUS_MAX_HISTORY];
    uint32_t history_head;
    uint32_t history_count;
    haus_dedup_entry_t dedup[HAUS_MAX_DEDUP_ENTRIES];
    uint32_t dedup_head;
    uint64_t queue_drops;
    /* Optional bounded asynchronous admission port. Null preserves the standalone engine. */
    bool (*admit_step)(void *ctx, haus_active_run_t *run, const haus_step_t *step);
} haus_auto_engine_t;

bool haus_auto_init(haus_auto_engine_t *eng, haus_clock_t *clock, haus_diag_ring_t *diag,
                    haus_auto_ports_t ports);
bool haus_auto_register_scene(haus_auto_engine_t *eng, const haus_scene_t *scene);
bool haus_auto_register_rule(haus_auto_engine_t *eng, const haus_rule_t *rule);
bool haus_auto_unregister_rule(haus_auto_engine_t *eng, uint32_t rule_id);
uint32_t haus_auto_cancel_rule(haus_auto_engine_t *eng, uint32_t rule_id);
uint32_t haus_auto_dispatch_state(haus_auto_engine_t *eng, uint32_t endpoint_id,
                                  uint16_t property_id, int32_t prev_value, int32_t next_value,
                                  uint64_t trigger_seq);
uint32_t haus_auto_dispatch_event(haus_auto_engine_t *eng, uint32_t event_type_id,
                                  uint32_t endpoint_id, uint64_t trigger_seq);
uint32_t haus_auto_tick(haus_auto_engine_t *eng);
uint32_t haus_auto_active_rule_count(const haus_auto_engine_t *eng);
haus_arena_usage_t haus_auto_arena_usage(const haus_auto_engine_t *eng);
bool haus_auto_history_latest(const haus_auto_engine_t *eng, uint32_t offset_from_newest,
                              haus_history_record_t *out);

// Diagnostics the engine records under HAUS_DIAG_SUBSYS_AUTO; the entry detail is noted.
#define HAUS_DIAG_SUBSYS_AUTO 2U
#define HAUS_DIAG_DEVICE_CLEANUP_FAILED 8U // device id after durable removal
#define HAUS_DIAG_QUEUE_OVERFLOW 1U // rule id: queued trigger dropped
#define HAUS_DIAG_LOOP_LIMIT 2U     // rule id: step budget, repeat count or cascade depth hit
#define HAUS_DIAG_UNCERTAIN_ACK 3U  // endpoint id: command outcome unknown, run stopped
#define HAUS_DIAG_DEDUP_DROP 4U     // rule id: command already sent within the dedup window
#define HAUS_DIAG_UNTRUSTED_WALL 5U // 0: time condition evaluated without trusted wall time
#define HAUS_DIAG_ACTION_REJECTED 7U // scheduler rejection reason
#define HAUS_DIAG_EVENT_OVERFLOW 6U // dropped count: bounded state-event ingress queue overflowed

#ifdef __cplusplus
}
#endif
