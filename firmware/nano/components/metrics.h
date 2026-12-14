/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

typedef enum {
    HAUS_DEGRADE_NORMAL = 0,         // All features admitted
    HAUS_DEGRADE_SHED_DISCOVERY = 1, // Pause passive discovery, commissioning & verbose telemetry
    HAUS_DEGRADE_AUTO_ONLY = 2,      // Preserve local automations, critical transport & OTA recovery
} haus_degrade_level_t;

// Explicit subsystem policy per degradation tier.
// AUTO_ONLY NEVER shuts down active network transport needed to execute critical automation rules.
typedef struct {
    bool allow_discovery;
    bool allow_commissioning;
    bool allow_background_polling;
    bool allow_verbose_telemetry;
    bool allow_critical_transport;
    bool allow_local_automation;
    bool allow_ota_recovery;
} haus_degrade_policy_t;

static inline haus_degrade_policy_t haus_degrade_policy(haus_degrade_level_t level) {
    haus_degrade_policy_t p;
    p.allow_discovery = (level == HAUS_DEGRADE_NORMAL);
    p.allow_commissioning = (level == HAUS_DEGRADE_NORMAL);
    p.allow_background_polling = (level == HAUS_DEGRADE_NORMAL);
    p.allow_verbose_telemetry = (level == HAUS_DEGRADE_NORMAL);
    p.allow_critical_transport = true;
    p.allow_local_automation = true;
    p.allow_ota_recovery = true;
    return p;
}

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
    uint8_t fragmentation_pct; // 0..100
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

static inline const char *haus_mem_stage_name(haus_mem_stage_t stage) {
    static const char *const names[HAUS_MEM_STAGE_COUNT] = {
        "boot", "wifi_up", "ble_up", "discovery", "commissioning", "peak_load", "post_release",
    };
    return (stage < HAUS_MEM_STAGE_COUNT) ? names[stage] : "unknown";
}

static inline void haus_mem_profile_init(haus_mem_profile_t *prof) {
    if (prof) memset(prof, 0, sizeof(*prof));
}

static inline void haus_mem_profile_record(haus_mem_profile_t *prof, haus_mem_stage_t stage,
                                           const haus_runtime_metrics_t *m, uint64_t mono_ms) {
    if (!prof || !m || stage >= HAUS_MEM_STAGE_COUNT) return;
    haus_mem_checkpoint_t *c = &prof->stages[stage];
    c->recorded = 1U;
    c->fragmentation_pct = m->fragmentation_pct;
    c->free_internal_bytes = m->free_internal_bytes;
    c->min_free_internal_bytes = m->min_free_internal_bytes;
    c->largest_free_block_bytes = m->largest_free_block_bytes;
    c->free_psram_bytes = m->free_psram_bytes;
    c->stack_hwm_bytes = m->main_stack_hwm_bytes;
    c->mono_ms = mono_ms;
}

// Verify temporary commissioning/BLE memory returned within max_drift_bytes of baseline stage.
static inline bool haus_mem_profile_verify_release(const haus_mem_profile_t *prof,
                                                   haus_mem_stage_t baseline_stage,
                                                   uint32_t max_drift_bytes) {
    if (!prof || baseline_stage >= HAUS_MEM_STAGE_POST_RELEASE) return false;
    const haus_mem_checkpoint_t *base = &prof->stages[baseline_stage];
    const haus_mem_checkpoint_t *post = &prof->stages[HAUS_MEM_STAGE_POST_RELEASE];
    if (!base->recorded || !post->recorded) return false;
    if (post->free_internal_bytes >= base->free_internal_bytes) return true;
    return (base->free_internal_bytes - post->free_internal_bytes) <= max_drift_bytes;
}

typedef struct {
    uint32_t warn_free_internal_bytes;
    uint32_t critical_free_internal_bytes;
    uint32_t min_largest_block_bytes;
    uint8_t max_fragmentation_pct;
} haus_heap_thresholds_t;

static inline uint8_t haus_calc_fragmentation_pct(uint32_t free_bytes, uint32_t largest_block) {
    if (free_bytes == 0U) return 100U;
    if (largest_block >= free_bytes) return 0U;
    uint64_t frag = ((uint64_t)(free_bytes - largest_block) * 100ULL) / (uint64_t)free_bytes;
    return frag > 100ULL ? 100U : (uint8_t)frag;
}

static inline haus_heap_thresholds_t haus_default_heap_thresholds(bool has_psram) {
    haus_heap_thresholds_t t;
    if (has_psram) {
        t.warn_free_internal_bytes = 65536U;
        t.critical_free_internal_bytes = 36864U;
        t.min_largest_block_bytes = 24576U;
        t.max_fragmentation_pct = 55U;
    } else {
        t.warn_free_internal_bytes = 49152U;
        t.critical_free_internal_bytes = 28672U;
        t.min_largest_block_bytes = 16384U;
        t.max_fragmentation_pct = 55U;
    }
    return t;
}

static inline haus_degrade_level_t haus_eval_degradation(const haus_runtime_metrics_t *m,
                                                         const haus_heap_thresholds_t *t) {
    if (!m || !t) return HAUS_DEGRADE_AUTO_ONLY;
    if (m->free_internal_bytes < t->critical_free_internal_bytes ||
        m->largest_free_block_bytes < t->min_largest_block_bytes) {
        return HAUS_DEGRADE_AUTO_ONLY;
    }
    if (m->free_internal_bytes < t->warn_free_internal_bytes ||
        m->fragmentation_pct > t->max_fragmentation_pct) {
        return HAUS_DEGRADE_SHED_DISCOVERY;
    }
    return HAUS_DEGRADE_NORMAL;
}

static inline bool haus_admit_subsystem(haus_degrade_level_t level, bool is_critical_auto_or_ota) {
    haus_degrade_policy_t p = haus_degrade_policy(level);
    return is_critical_auto_or_ota ? (p.allow_local_automation && p.allow_critical_transport)
                                   : p.allow_discovery;
}
