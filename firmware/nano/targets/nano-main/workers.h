/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Bounded FreeRTOS async execution lanes for Haus Nano/Mini firmware (Wave 2D §7/§8).
 * Strictly bounded worker count (2 on ESP32-WROOM, 4 on ESP32-S3/P4), zero per-device or
 * per-command tasks, zero busy-waiting, and zero hub-lock holds across slow network I/O.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "haus/runtime/hub.h"

#if CONFIG_IDF_TARGET_ESP32
#define HAUS_NANO_WORKERS 2U
#else
#define HAUS_NANO_WORKERS 4U
#endif
#define HAUS_NANO_WORKER_STACK 4096U
#define HAUS_NANO_MAX_WAITERS 4U

typedef struct {
    bool in_use;
    uint64_t action_id;
    SemaphoreHandle_t done_sem;
} haus_nano_waiter_t;

typedef struct {
    haus_hub_t *hub;
    SemaphoreHandle_t hub_lock;
    SemaphoreHandle_t wake_sem;
    TaskHandle_t tasks[HAUS_NANO_WORKERS];
    haus_nano_waiter_t waiters[HAUS_NANO_MAX_WAITERS];
    uint32_t worker_hwm_min_bytes;
} haus_nano_workers_t;

static void haus_nano_workers_wake(haus_nano_workers_t *w) {
    if (w && w->wake_sem) (void)xSemaphoreGive(w->wake_sem);
}

static void haus_nano_workers_wake_cb(void *ctx) {
    haus_nano_workers_wake((haus_nano_workers_t *)ctx);
}

static void haus_nano_workers_unlock_cb(void *ctx) {
    haus_nano_workers_t *w = (haus_nano_workers_t *)ctx;
    if (w && w->hub_lock) xSemaphoreGive(w->hub_lock);
}

static void haus_nano_workers_lock_cb(void *ctx) {
    haus_nano_workers_t *w = (haus_nano_workers_t *)ctx;
    if (w && w->hub_lock) xSemaphoreTake(w->hub_lock, portMAX_DELAY);
}

static void haus_nano_workers_notify_waiters_locked(haus_nano_workers_t *w, uint64_t action_id) {
    for (size_t i = 0U; i < HAUS_NANO_MAX_WAITERS; ++i) {
        if (w->waiters[i].in_use && w->waiters[i].action_id == action_id && w->waiters[i].done_sem) {
            (void)xSemaphoreGive(w->waiters[i].done_sem);
        }
    }
}

/* Called with hub_lock HELD; releases hub_lock while waiting for worker completion, then re-acquires. */
static bool haus_nano_workers_wait_cb(void *ctx, uint64_t action_id, uint32_t timeout_ms) {
    haus_nano_workers_t *w = (haus_nano_workers_t *)ctx;
    if (!w || !w->hub || !w->hub->exec || !w->hub_lock) return false;
    haus_nano_waiter_t *slot = NULL;
    for (size_t i = 0U; i < HAUS_NANO_MAX_WAITERS; ++i) {
        if (!w->waiters[i].in_use && w->waiters[i].done_sem) {
            slot = &w->waiters[i];
            slot->in_use = true;
            slot->action_id = action_id;
            (void)xSemaphoreTake(slot->done_sem, 0);
            break;
        }
    }
    if (!slot) return false;

    const uint64_t end_ms =
        (uint64_t)(esp_timer_get_time() / 1000LL) + (timeout_ms != 0U ? timeout_ms : 10000U);
    bool settled = false;
    for (;;) {
        haus_action_t snap;
        if (haus_exec_find(w->hub->exec, action_id, &snap)) {
            if (snap.state != HAUS_ACT_QUEUED && snap.state != HAUS_ACT_ACCEPTED &&
                snap.state != HAUS_ACT_EXECUTING) {
                settled = true;
                break;
            }
        } else {
            break;
        }
        uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
        if (now_ms >= end_ms) {
            (void)haus_exec_expire_sweep(w->hub->exec, now_ms);
            break;
        }
        uint32_t rem = (uint32_t)(end_ms - now_ms);
        if (rem > 250U) rem = 250U;
        xSemaphoreGive(w->hub_lock);
        (void)xSemaphoreTake(slot->done_sem, pdMS_TO_TICKS(rem));
        xSemaphoreTake(w->hub_lock, portMAX_DELAY);
    }
    slot->in_use = false;
    slot->action_id = 0U;
    return settled;
}

static void haus_nano_workers_update_resources_locked(haus_nano_workers_t *w, uint64_t now_ms) {
    if (!w || !w->hub || !w->hub->exec) return;
    haus_sched_resources_t res;
    memset(&res, 0, sizeof(res));
    res.free_internal_bytes =
        (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    res.largest_free_block_bytes =
        (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    res.max_sockets = 12U;
    // ESP-IDF httpd reserves max_open_sockets (4) + listen (1) + 2 internal UDP control sockets = 7.
    uint16_t conns = (uint16_t)(w->hub->exec->stats.executing + 7U);
    if (w->hub->mqtt && w->hub->mqtt->connected) ++conns;
    if (w->hub->hap_peers) {
        for (size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i)
            if (w->hub->hap_peers[i].in_use && w->hub->hap_peers[i].session &&
                haus_hap_session_alive(w->hub->hap_peers[i].session)) ++conns;
    }
    if (w->hub->esphome_peers) {
        for (size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
            if (w->hub->esphome_peers[i].in_use && w->hub->esphome_peers[i].session &&
                w->hub->esphome_peers[i].session->connected) ++conns;
    }
    res.active_connections = conns;
    res.active_matter_ops = w->hub->exec->lane_active[HAUS_LANE_MATTER];
    res.max_matter_ops = 1U;
    res.network_healthy = haus_wifi_rec_lan_ready(&w->hub->wifi_rec);
    haus_exec_update_resources(w->hub->exec, &res, now_ms);
}

typedef struct {
    haus_exec_dispatch_t job;
    haus_hub_io_target_t target;
    haus_hub_io_result_t res;
} haus_nano_worker_scratch_t;

static void haus_nano_worker_task(void *arg) {
    haus_nano_workers_t *w = (haus_nano_workers_t *)arg;
    haus_nano_worker_scratch_t *sc =
        (haus_nano_worker_scratch_t *)calloc(1U, sizeof(haus_nano_worker_scratch_t));
    if (!sc) {
        vTaskDelete(NULL);
        return;
    }
    for (;;) {
        bool claimed = false;
        uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);

        xSemaphoreTake(w->hub_lock, portMAX_DELAY);
        haus_nano_workers_update_resources_locked(w, now_ms);
        claimed = haus_hub_exec_claim(w->hub, now_ms, &sc->job, &sc->target);
        xSemaphoreGive(w->hub_lock);

        if (!claimed) {
            (void)xSemaphoreTake(w->wake_sem, pdMS_TO_TICKS(250));
            continue;
        }

        /* Phase 2: 100% UNLOCKED protocol network I/O. */
        uint64_t t0 = (uint64_t)(esp_timer_get_time() / 1000LL);
        memset(&sc->res, 0, sizeof(sc->res));
        sc->res.started_ms = t0;
        haus_hub_exec_run_unlocked(&sc->job, &sc->target, &sc->res);
        haus_hub_exec_zeroize_target(&sc->target);
        uint64_t t1 = (uint64_t)(esp_timer_get_time() / 1000LL);
        sc->res.rtt_ms = t1 >= t0 ? (uint32_t)(t1 - t0) : 0U;

        /* Phase 3: brief lock to commit completion, wake waiter, and replenish slot immediately. */
        bool more = false;
        xSemaphoreTake(w->hub_lock, portMAX_DELAY);
        (void)haus_hub_exec_commit(w->hub, &sc->job, &sc->res, t1);
        haus_nano_workers_notify_waiters_locked(w, sc->job.action_id);
        uint32_t hwm = (uint32_t)uxTaskGetStackHighWaterMark(NULL) * sizeof(StackType_t);
        if (w->worker_hwm_min_bytes == 0U || hwm < w->worker_hwm_min_bytes) {
            w->worker_hwm_min_bytes = hwm;
        }
        more = w->hub->exec && w->hub->exec->stats.queued > 0U;
        xSemaphoreGive(w->hub_lock);
        if (more) haus_nano_workers_wake(w);
    }
}

static __attribute__((noinline)) bool haus_nano_workers_start(haus_nano_workers_t *w, haus_hub_t *hub,
                                                              SemaphoreHandle_t hub_lock) {
    memset(w, 0, sizeof(*w));
    w->hub = hub;
    w->hub_lock = hub_lock;
    w->wake_sem = xSemaphoreCreateCounting(HAUS_EXEC_QUEUE_CAP, 0U);
    if (!w->wake_sem) return false;
    for (size_t i = 0U; i < HAUS_NANO_MAX_WAITERS; ++i) {
        w->waiters[i].done_sem = xSemaphoreCreateBinary();
    }
    hub->on_exec_wake = haus_nano_workers_wake_cb;
    hub->exec_wake_ctx = w;
    hub->exec_wait_fn = haus_nano_workers_wait_cb;
    hub->exec_wait_ctx = w;
    hub->io_unlock_fn = haus_nano_workers_unlock_cb;
    hub->io_lock_fn = haus_nano_workers_lock_cb;
    hub->io_lock_ctx = w;

    for (size_t i = 0U; i < HAUS_NANO_WORKERS; ++i) {
        char name[12];
        snprintf(name, sizeof(name), "hwrk%u", (unsigned)i);
        BaseType_t ok =
            xTaskCreate(haus_nano_worker_task, name, HAUS_NANO_WORKER_STACK, w, 4, &w->tasks[i]);
        if (ok != pdPASS) {
            xSemaphoreTake(hub_lock, portMAX_DELAY);
            hub->exec->max_concurrency = (uint8_t)i;
            hub->exec->current_concurrency = (uint8_t)i;
            xSemaphoreGive(hub_lock);
            return false;
        }
    }
    return true;
}
