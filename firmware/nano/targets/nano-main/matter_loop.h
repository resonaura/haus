/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Lock-safe coalescing Matter event mailbox and staggered subscription watchdog for Nano main.
 * Runs subscription recovery strictly on g_main_task (never on the 2.5 KiB sys_evt task) with
 * bounded exponential jittered infinite retry across extended outages.
 */

#pragma once

#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "haus/runtime/hub.h"

#define HAUS_MATTER_MAILBOX_CAP 12U
#define HAUS_MATTER_WATCH_MAX_NODES 8U

#if defined(HAUS_ENABLE_MATTER)

typedef struct {
    uint64_t node_id;
    uint64_t ts_ms;
    int32_t value;
    uint16_t endpoint_id;
    uint8_t kind;
    uint8_t prop_id;
} haus_matter_mbox_slot_t;

typedef struct {
    uint64_t node_id;
    haus_net_addr_t addr;
    bool pending;
} haus_matter_addr_slot_t;

typedef struct {
    uint64_t node_id;
    uint64_t next_try_ms;
    uint32_t backoff_ms;
    bool healthy;
    bool force_reset;
} haus_matter_sub_watch_t;

static portMUX_TYPE g_matter_mbox_mux = portMUX_INITIALIZER_UNLOCKED;
static haus_matter_mbox_slot_t g_matter_mbox[HAUS_MATTER_MAILBOX_CAP];
static haus_matter_addr_slot_t g_matter_addr_mbox;
static atomic_uint g_matter_ev_overflows;
static atomic_bool g_matter_resub_force;
static haus_matter_sub_watch_t g_matter_watch[HAUS_MATTER_WATCH_MAX_NODES];
static TaskHandle_t g_matter_wake_task;
static uint32_t g_matter_wake_bit;

static void haus_matter_loop_init(TaskHandle_t main_task, uint32_t event_bit) {
    g_matter_wake_task = main_task;
    g_matter_wake_bit = event_bit;
    memset(g_matter_mbox, 0, sizeof(g_matter_mbox));
    memset(&g_matter_addr_mbox, 0, sizeof(g_matter_addr_mbox));
    memset(g_matter_watch, 0, sizeof(g_matter_watch));
    atomic_store(&g_matter_ev_overflows, 0U);
    atomic_store(&g_matter_resub_force, false);
}

static void haus_matter_request_resubscribe(bool force_reset) {
    if (force_reset) atomic_store(&g_matter_resub_force, true);
    if (g_matter_wake_task) (void)xTaskNotify(g_matter_wake_task, g_matter_wake_bit, eSetBits);
}

/* Runs on CHIP stack task (holding ChipStackLock): NEVER take g_hub_lock here. */
static void haus_on_matter_event(void *hub_ctx, const haus_matter_event_t *ev) {
    (void)hub_ctx;
    if (!ev) return;
    bool stored = false;
    portENTER_CRITICAL(&g_matter_mbox_mux);
    if (ev->kind == HAUS_MATTER_EV_PEER_ADDR) {
        g_matter_addr_mbox.node_id = ev->node_id;
        g_matter_addr_mbox.addr = ev->addr;
        g_matter_addr_mbox.pending = true;
        stored = true;
    } else {
        int free_idx = -1;
        for (int i = 0; i < (int)HAUS_MATTER_MAILBOX_CAP; ++i) {
            if (g_matter_mbox[i].kind == 0U) {
                if (free_idx < 0) free_idx = i;
                continue;
            }
            if (g_matter_mbox[i].kind == ev->kind && g_matter_mbox[i].node_id == ev->node_id &&
                g_matter_mbox[i].endpoint_id == ev->endpoint_id && g_matter_mbox[i].prop_id == ev->prop_id) {
                g_matter_mbox[i].value = ev->value;
                g_matter_mbox[i].ts_ms = ev->ts_ms;
                stored = true;
                break;
            }
        }
        if (!stored && free_idx >= 0) {
            g_matter_mbox[free_idx].node_id = ev->node_id;
            g_matter_mbox[free_idx].ts_ms = ev->ts_ms;
            g_matter_mbox[free_idx].value = ev->value;
            g_matter_mbox[free_idx].endpoint_id = ev->endpoint_id;
            g_matter_mbox[free_idx].kind = ev->kind;
            g_matter_mbox[free_idx].prop_id = ev->prop_id;
            stored = true;
        }
    }
    portEXIT_CRITICAL(&g_matter_mbox_mux);
    if (!stored) (void)atomic_fetch_add(&g_matter_ev_overflows, 1U);
    if (g_matter_wake_task) (void)xTaskNotify(g_matter_wake_task, g_matter_wake_bit, eSetBits);
}

static haus_matter_sub_watch_t *haus_matter_watch_find_or_add(uint64_t node_id) {
    haus_matter_sub_watch_t *free_slot = NULL;
    for (size_t i = 0U; i < HAUS_MATTER_WATCH_MAX_NODES; ++i) {
        if (g_matter_watch[i].node_id == node_id) return &g_matter_watch[i];
        if (g_matter_watch[i].node_id == 0U && !free_slot) free_slot = &g_matter_watch[i];
    }
    if (free_slot) {
        memset(free_slot, 0, sizeof(*free_slot));
        free_slot->node_id = node_id;
        free_slot->backoff_ms = 2000U;
    }
    return free_slot;
}

static void haus_matter_drain_events_locked(haus_hub_t *hub, uint64_t now_ms) {
    if (!hub) return;
    haus_matter_mbox_slot_t batch[HAUS_MATTER_MAILBOX_CAP];
    haus_matter_addr_slot_t addr_ev;
    size_t count = 0U;
    portENTER_CRITICAL(&g_matter_mbox_mux);
    for (size_t i = 0U; i < HAUS_MATTER_MAILBOX_CAP; ++i) {
        if (g_matter_mbox[i].kind != 0U) {
            batch[count++] = g_matter_mbox[i];
            g_matter_mbox[i].kind = 0U;
        }
    }
    addr_ev = g_matter_addr_mbox;
    g_matter_addr_mbox.pending = false;
    portEXIT_CRITICAL(&g_matter_mbox_mux);
    if (addr_ev.pending) (void)haus_hub_update_matter_peer_addr(hub, addr_ev.node_id, &addr_ev.addr);
    for (size_t i = 0U; i < count; ++i) {
        const haus_matter_mbox_slot_t *ev = &batch[i];
        if (ev->kind == HAUS_MATTER_EV_ATTR) {
            (void)haus_hub_report_matter_attr(hub, ev->node_id, ev->endpoint_id, ev->prop_id, ev->value,
                                              ev->ts_ms ? ev->ts_ms : now_ms, now_ms);
        } else if (ev->kind == HAUS_MATTER_EV_SUB_HEALTH) {
            const bool healthy = ev->value != 0;
            haus_hub_set_matter_sub_health(hub, ev->node_id, healthy, now_ms);
            haus_matter_sub_watch_t *w = haus_matter_watch_find_or_add(ev->node_id);
            if (w) {
                w->healthy = healthy;
                if (healthy) {
                    w->backoff_ms = 2000U;
                    w->next_try_ms = 0U;
                } else {
                    w->next_try_ms = now_ms + w->backoff_ms + (esp_random() % 1000U);
                    w->backoff_ms = w->backoff_ms < 30000U ? w->backoff_ms * 2U : 60000U;
                }
            }
        }
    }
    unsigned dropped = atomic_exchange(&g_matter_ev_overflows, 0U);
    if (dropped > 0U) haus_hub_note_event_overflow(hub, (uint32_t)dropped, 0U, true, now_ms);
}

/* Staggered subscription recovery on g_main_task: at most 1 node per tick, unlocked across CHIP. */
static void haus_matter_watchdog_tick(haus_hub_t *hub, SemaphoreHandle_t hub_lock, uint64_t now_ms) {
    if (!hub) return;
    if (atomic_exchange(&g_matter_resub_force, false)) {
        for (size_t i = 0U; i < HAUS_MATTER_WATCH_MAX_NODES; ++i) {
            if (g_matter_watch[i].node_id == 0U) continue;
            g_matter_watch[i].healthy = false;
            g_matter_watch[i].force_reset = true;
            g_matter_watch[i].backoff_ms = 2000U;
            g_matter_watch[i].next_try_ms = now_ms + (uint64_t)i * 500U;
        }
    }
    uint64_t target_node = 0U;
    bool target_force = false;
    haus_matter_ep_desc_t eps[HAUS_MATTER_MAX_NODE_EPS];
    size_t ep_count = 0U;
    haus_matter_port_t mport;
    memset(&mport, 0, sizeof(mport));
    if (hub_lock) xSemaphoreTake(hub_lock, portMAX_DELAY);
    /* Purge watch entries for deleted Matter nodes so slots never exhaust across add/remove churn. */
    for (size_t wi = 0U; wi < HAUS_MATTER_WATCH_MAX_NODES; ++wi) {
        if (g_matter_watch[wi].node_id == 0U) continue;
        bool present = false;
        for (size_t i = 0U; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
            if (!hub->devices.slots[i].in_use) continue;
            uint8_t pr = hub->devices.slots[i].proto;
            if (pr != HAUS_PROTO_MATTER_WIFI && pr != HAUS_PROTO_MATTER_EXT_THREAD) continue;
            const haus_hub_device_meta_t *m = haus_hub_device_meta(hub, hub->devices.slots[i].device_id);
            if (m && m->matter_node_id == g_matter_watch[wi].node_id) { present = true; break; }
        }
        if (!present) memset(&g_matter_watch[wi], 0, sizeof(g_matter_watch[wi]));
    }
    if (haus_wifi_rec_lan_ready(&hub->wifi_rec) && !hub->commissioning_busy &&
        hub->matter.subscribe_node && hub->matter.is_ready && hub->matter.is_ready(hub->matter.ctx)) {
        mport = hub->matter;
        for (size_t i = 0U; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
            if (!hub->devices.slots[i].in_use) continue;
            uint8_t pr = hub->devices.slots[i].proto;
            if (pr != HAUS_PROTO_MATTER_WIFI && pr != HAUS_PROTO_MATTER_EXT_THREAD) continue;
            const haus_hub_device_meta_t *m = haus_hub_device_meta(hub, hub->devices.slots[i].device_id);
            if (!m || m->matter_node_id == 0U) continue;
            haus_matter_sub_watch_t *w = haus_matter_watch_find_or_add(m->matter_node_id);
            if (!w || w->healthy || w->next_try_ms > now_ms) continue;
            target_node = m->matter_node_id;
            target_force = w->force_reset;
            w->force_reset = false;
            w->next_try_ms = now_ms + w->backoff_ms + (esp_random() % 1000U);
            w->backoff_ms = w->backoff_ms < 30000U ? w->backoff_ms * 2U : 60000U;
            break;
        }
        if (target_node != 0U) {
            for (size_t i = 0U; i < HAUS_LOCAL_MAX_DEVICES && ep_count < HAUS_MATTER_MAX_NODE_EPS; ++i) {
                if (!hub->devices.slots[i].in_use) continue;
                uint8_t pr = hub->devices.slots[i].proto;
                if (pr != HAUS_PROTO_MATTER_WIFI && pr != HAUS_PROTO_MATTER_EXT_THREAD) continue;
                const haus_hub_device_meta_t *m = haus_hub_device_meta(hub, hub->devices.slots[i].device_id);
                if (!m || m->matter_node_id != target_node) continue;
                eps[ep_count].endpoint_id =
                    m->matter_endpoint_id != 0U ? m->matter_endpoint_id : (m->channel != 0U ? m->channel : 1U);
                eps[ep_count].flags = 0U;
                eps[ep_count].device_type = m->matter_device_type;
                eps[ep_count].cap_mask = m->matter_cap_mask;
                ++ep_count;
            }
        }
    }
    if (hub_lock) xSemaphoreGive(hub_lock);
    if (target_node != 0U && ep_count > 0U && mport.subscribe_node) {
        (void)mport.subscribe_node(mport.ctx, target_node, eps, ep_count, target_force);
    }
}

#endif
