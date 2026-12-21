/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Bounded device-state event ingress ring, statistics, and indexed automation trigger types.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "haus/automation.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Bounded device-state event ingress queue capacity (matches Matter queue size). */
#define HAUS_EVENT_QUEUE_CAP 16U
#define HAUS_EVENT_OVERFLOW_DEVS 8U

typedef enum {
    HAUS_STATE_EV_DEVICE = 1,
    HAUS_STATE_EV_MATTER_ON_OFF = 2,
    HAUS_STATE_EV_MATTER_ATTR = 3,
    HAUS_STATE_EV_MATTER_SUB_HEALTH = 4,
} haus_state_ev_kind_t;

typedef struct {
    uint8_t kind;
    uint8_t origin_kind;
    uint16_t property_id; /* HAUS_PROP_* for DEVICE/MATTER_ATTR, or endpoint_id for MATTER_ON_OFF */
    uint32_t device_id;   /* endpoint_id for MATTER_ATTR, 0 for MATTER_ON_OFF/SUB_HEALTH */
    uint64_t matter_node_id;
    int32_t value;
    uint64_t event_ts_ms;
} haus_state_event_t;

typedef struct {
    uint32_t enqueued;
    uint32_t processed;
    uint32_t triggers_fired;
    uint32_t actions_admitted;
    uint32_t actions_rejected;
    uint32_t skipped_unchanged;
    uint32_t rejected_stale;
    uint32_t queue_overflows;
    uint32_t overflow_reconciles;
    uint32_t recursion_deferred;
    uint32_t indexed_lookups;
    uint32_t rules_evaluated;
    uint16_t high_water;
    uint16_t depth;
} haus_event_stats_t;

typedef struct {
    uint32_t endpoint_id;
    uint16_t property_id;
    uint16_t rule_slot;
} haus_auto_trig_entry_t;

typedef struct {
    uint16_t count;
    uint16_t trig_used_snap;
    uint32_t active_rules_snap;
    haus_auto_trig_entry_t entries[HAUS_POOL_TRIGGERS];
} haus_auto_index_t;

typedef struct {
    haus_state_event_t items[HAUS_EVENT_QUEUE_CAP];
    uint16_t head;
    uint16_t count;
    uint8_t overflow_dev_count;
    bool overflow_all_devices;
    bool overflow_matter;
    uint32_t overflow_dev_ids[HAUS_EVENT_OVERFLOW_DEVS];
} haus_event_ring_t;

#ifdef __cplusplus
}
#endif
