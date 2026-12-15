/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the runtime metrics and memory degradation policy (haus/runtime/metrics.hpp): heap
 * thresholds per board class, the degradation tier they select, what each tier admits, and a
 * per-stage memory profile that checks temporary memory was returned. AUTO_ONLY never sheds the
 * transport that critical local automations and OTA recovery need.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/degrade.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    bool allow_discovery;
    bool allow_commissioning;
    bool allow_background_polling;
    bool allow_verbose_telemetry;
    bool allow_critical_transport;
    bool allow_local_automation;
    bool allow_ota_recovery;
} haus_degrade_policy_t;

typedef enum {
    HAUS_MEM_STAGE_BOOT = 0,
    HAUS_MEM_STAGE_WIFI_UP = 1,
    HAUS_MEM_STAGE_BLE_UP = 2,
    HAUS_MEM_STAGE_DISCOVERY = 3,
    HAUS_MEM_STAGE_COMMISSIONING = 4,
    HAUS_MEM_STAGE_PEAK_LOAD = 5,
    HAUS_MEM_STAGE_POST_RELEASE = 6,
    HAUS_MEM_STAGE_COUNT = 7,
} haus_mem_stage_t;

typedef struct {
    uint32_t free_internal_bytes;
    uint32_t min_free_internal_bytes;
    uint32_t largest_free_block_bytes;
    uint8_t fragmentation_pct; /* 0..100 */
    uint32_t free_psram_bytes;
    uint32_t main_stack_hwm_bytes;
    uint32_t boot_time_ms;
    uint32_t active_rules;
    uint32_t active_devices;
    uint32_t active_subscriptions;
    uint64_t queue_drops;
    haus_degrade_level_t degrade_level;
} haus_runtime_metrics_t;

typedef struct {
    uint8_t recorded;
    uint8_t fragmentation_pct;
    uint32_t free_internal_bytes;
    uint32_t min_free_internal_bytes;
    uint32_t largest_free_block_bytes;
    uint32_t free_psram_bytes;
    uint32_t stack_hwm_bytes;
    uint64_t mono_ms;
} haus_mem_checkpoint_t;

typedef struct {
    haus_mem_checkpoint_t stages[HAUS_MEM_STAGE_COUNT];
} haus_mem_profile_t;

typedef struct {
    uint32_t warn_free_internal_bytes;
    uint32_t critical_free_internal_bytes;
    uint32_t min_largest_block_bytes;
    uint8_t max_fragmentation_pct;
} haus_heap_thresholds_t;

/** What a tier admits. Out-of-range levels admit what AUTO_ONLY admits. */
haus_degrade_policy_t haus_degrade_policy(haus_degrade_level_t level);
/** Stage name for logs; "unknown" outside the enum. */
const char *haus_mem_stage_name(haus_mem_stage_t stage);
void haus_mem_profile_init(haus_mem_profile_t *prof);
void haus_mem_profile_record(haus_mem_profile_t *prof, haus_mem_stage_t stage, const haus_runtime_metrics_t *m,
                             uint64_t mono_ms);
/** True when free internal memory after release is within max_drift_bytes of the baseline stage. */
bool haus_mem_profile_verify_release(const haus_mem_profile_t *prof, haus_mem_stage_t baseline_stage,
                                     uint32_t max_drift_bytes);
/** Share of free memory outside the largest block, 0..100; 100 when nothing is free. */
uint8_t haus_calc_fragmentation_pct(uint32_t free_bytes, uint32_t largest_block);
haus_heap_thresholds_t haus_default_heap_thresholds(bool has_psram);
/** The tier the metrics call for; AUTO_ONLY without metrics or thresholds. */
haus_degrade_level_t haus_eval_degradation(const haus_runtime_metrics_t *m, const haus_heap_thresholds_t *t);
/** Whether a subsystem may start: critical automation and OTA always, the rest only when NORMAL. */
bool haus_admit_subsystem(haus_degrade_level_t level, bool is_critical_auto_or_ota);

#ifdef __cplusplus
}
#endif
