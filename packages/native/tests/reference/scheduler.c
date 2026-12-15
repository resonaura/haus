/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C11 reference kept for the differential test of the C++23 scheduler (Phase 78 §5.2). */
#include "haus/scheduler.h"
#include <string.h>

void haus_net_scheduler_init(haus_net_scheduler_t *s) {
    if (!s) return;
    memset(s, 0, sizeof(*s));
    s->wan_online = 1U;
    s->degrade_level = HAUS_DEGRADE_NORMAL;
    s->lane_concurrency_cap[HAUS_LANE_LAN] = 4U;
    s->lane_concurrency_cap[HAUS_LANE_CLOUD] = 2U;
    s->lane_concurrency_cap[HAUS_LANE_MATTER] = 2U;
    s->lane_concurrency_cap[HAUS_LANE_HAP] = 2U;
    s->lane_concurrency_cap[HAUS_LANE_MQTT] = 2U;
    s->lane_concurrency_cap[HAUS_LANE_DISCOVERY] = 1U;
}

void haus_net_scheduler_set_wan(haus_net_scheduler_t *s, bool wan_online) {
    if (s) s->wan_online = wan_online ? 1U : 0U;
}

void haus_net_scheduler_set_degrade(haus_net_scheduler_t *s, haus_degrade_level_t level) {
    if (s) s->degrade_level = level;
}

bool haus_net_scheduler_enqueue(haus_net_scheduler_t *s, haus_sched_lane_t lane, uint8_t priority,
                                uint8_t flags, uint32_t endpoint_id, uint32_t arg,
                                uint64_t coalesce_key, uint64_t now_ms, uint32_t ttl_ms,
                                uint32_t deadline_ms, haus_sched_fn_t fn, void *ctx) {
    if (!s || !fn || lane >= HAUS_LANE_COUNT) return false;
    if (priority < 1U) priority = 1U;
    if (priority > 8U) priority = 8U;

    // Shed cold discovery/diagnostics during resource degradation; protect LAN safety commands.
    if (s->degrade_level >= HAUS_DEGRADE_SHED_DISCOVERY && priority >= 7U &&
        !(flags & HAUS_FLAG_CRITICAL_SAFETY)) {
        s->shed_backpressure++;
        return false;
    }
    if (s->degrade_level >= HAUS_DEGRADE_AUTO_ONLY &&
        !(flags & (HAUS_FLAG_CRITICAL_SAFETY | HAUS_FLAG_STATE_SYNC)) && priority > 2U) {
        s->shed_backpressure++;
        return false;
    }

    if (lane == HAUS_LANE_CLOUD && !s->wan_online && priority >= 6U) {
        s->suppressed_wan_polls++;
        return false;
    }

    // Coalesce idempotent in-queue work unless guarded by a semantic barrier.
    if (coalesce_key != 0ULL && !(flags & HAUS_FLAG_BARRIER)) {
        for (size_t i = HAUS_SCHED_TASK_CAP; i > 0U; --i) {
            haus_sched_task_t *t = &s->tasks[i - 1U];
            if (!t->in_use) continue;
            if (t->endpoint_id == endpoint_id && (t->flags & HAUS_FLAG_BARRIER)) break;
            if (t->coalesce_key == coalesce_key && t->lane == (uint8_t)lane) {
                t->arg = arg;
                t->created_ms = now_ms;
                t->ttl_ms = ttl_ms;
                t->deadline_ms = deadline_ms ? (now_ms + deadline_ms) : 0ULL;
                if (priority < t->priority) t->priority = priority;
                s->coalesced++;
                return true;
            }
        }
    }

    size_t free_idx = HAUS_SCHED_TASK_CAP;
    size_t victim_idx = HAUS_SCHED_TASK_CAP;
    uint8_t worst_prio = priority;
    for (size_t i = 0U; i < HAUS_SCHED_TASK_CAP; ++i) {
        if (!s->tasks[i].in_use) {
            if (free_idx == HAUS_SCHED_TASK_CAP) free_idx = i;
        } else if (!(s->tasks[i].flags & HAUS_FLAG_CRITICAL_SAFETY) &&
                   s->tasks[i].priority > worst_prio) {
            worst_prio = s->tasks[i].priority;
            victim_idx = i;
        }
    }

    size_t dst = free_idx;
    if (dst == HAUS_SCHED_TASK_CAP) {
        if (victim_idx == HAUS_SCHED_TASK_CAP) {
            s->shed_backpressure++;
            return false;
        }
        dst = victim_idx;
        s->shed_backpressure++;
    }

    haus_sched_task_t *slot = &s->tasks[dst];
    slot->in_use = 1U;
    slot->lane = (uint8_t)lane;
    slot->priority = priority;
    slot->flags = flags;
    slot->endpoint_id = endpoint_id;
    slot->arg = arg;
    slot->coalesce_key = coalesce_key;
    slot->created_ms = now_ms;
    slot->ttl_ms = ttl_ms;
    slot->deadline_ms = deadline_ms ? (now_ms + deadline_ms) : 0ULL;
    slot->fn = fn;
    slot->ctx = ctx;
    s->enqueued++;
    return true;
}

size_t haus_net_scheduler_pump(haus_net_scheduler_t *s, uint64_t now_ms, size_t max_steps) {
    if (!s || max_steps == 0U) return 0U;
    size_t done = 0U;

    while (done < max_steps) {
        size_t best_idx = HAUS_SCHED_TASK_CAP;
        uint32_t best_score = UINT32_MAX;

        for (size_t i = 0U; i < HAUS_SCHED_TASK_CAP; ++i) {
            haus_sched_task_t *t = &s->tasks[i];
            if (!t->in_use) continue;

            if (t->ttl_ms > 0U && !(t->flags & HAUS_FLAG_STATE_SYNC) &&
                now_ms >= t->created_ms && (now_ms - t->created_ms) > t->ttl_ms) {
                t->in_use = 0U;
                s->expired_ttl++;
                continue;
            }

            if (t->lane == HAUS_LANE_CLOUD && !s->wan_online && t->priority >= 6U) continue;
            if (s->lane_active[t->lane] >= s->lane_concurrency_cap[t->lane]) continue;

            uint64_t wait_ms = (now_ms > t->created_ms) ? (now_ms - t->created_ms) : 0ULL;
            uint8_t age_boost = (uint8_t)((wait_ms / 2000ULL) > 3ULL ? 3ULL : (wait_ms / 2000ULL));
            uint8_t eff_prio = (t->priority > age_boost) ? (uint8_t)(t->priority - age_boost) : 1U;
            uint32_t ddl_term = 50U;
            if (t->deadline_ms > 0ULL) {
                uint64_t rem = (t->deadline_ms > now_ms) ? (t->deadline_ms - now_ms) : 0ULL;
                ddl_term = (uint32_t)(rem > 50000ULL ? 50U : rem / 1000ULL);
            }
            uint32_t score = (uint32_t)eff_prio * 100U + ddl_term;
            if (score < best_score) {
                best_score = score;
                best_idx = i;
            }
        }

        if (best_idx == HAUS_SCHED_TASK_CAP) break;

        haus_sched_task_t copy = s->tasks[best_idx];
        s->tasks[best_idx].in_use = 0U;
        s->lane_active[copy.lane]++;
        if (copy.fn) (void)copy.fn(copy.ctx, copy.endpoint_id, copy.arg);
        if (s->lane_active[copy.lane] > 0U) s->lane_active[copy.lane]--;
        s->executed++;
        done++;
    }
    return done;
}

static uint32_t compute_interval_ms(const haus_poll_target_t *p, uint64_t now_ms,
                                    uint8_t *out_tier) {
    if (!p->available && p->consecutive_errors > 0U) {
        *out_tier = (uint8_t)HAUS_POLL_UNAVAILABLE;
        uint8_t shift = (p->consecutive_errors > 6U) ? 6U : (uint8_t)(p->consecutive_errors - 1U);
        uint32_t val = 5000U << shift;
        return val > 300000U ? 300000U : val;
    }
    if (p->push_healthy) {
        *out_tier = (uint8_t)HAUS_POLL_PUSH_RECONCILE;
        return (p->lane == HAUS_LANE_CLOUD) ? 180000U : 90000U;
    }
    if (p->last_command_ms > 0ULL && now_ms >= p->last_command_ms &&
        (now_ms - p->last_command_ms) <= 5000ULL) {
        *out_tier = (uint8_t)HAUS_POLL_POST_CMD;
        return 350U;
    }
    if (p->safety_critical) {
        *out_tier = (uint8_t)HAUS_POLL_CRITICAL_SAFETY;
        return 2000U;
    }
    if (p->last_ui_ms > 0ULL && now_ms >= p->last_ui_ms && (now_ms - p->last_ui_ms) <= 30000ULL) {
        *out_tier = (uint8_t)HAUS_POLL_ACTIVE_UI;
        return 1500U;
    }
    if (p->last_change_ms > 0ULL && now_ms >= p->last_change_ms &&
        (now_ms - p->last_change_ms) <= 180000ULL) {
        *out_tier = (uint8_t)HAUS_POLL_ACTIVE_DEV;
        return (p->lane == HAUS_LANE_CLOUD) ? 15000U : 8000U;
    }
    *out_tier = (uint8_t)HAUS_POLL_IDLE_STABLE;
    return (p->lane == HAUS_LANE_CLOUD) ? 60000U : 45000U;
}

bool haus_poll_register(haus_net_scheduler_t *s, uint32_t endpoint_id, haus_sched_lane_t lane,
                        bool safety_critical, bool push_healthy, uint64_t now_ms) {
    if (!s || endpoint_id == 0U || lane >= HAUS_LANE_COUNT) return false;
    for (size_t i = 0U; i < HAUS_POLL_TARGET_CAP; ++i) {
        if (s->polls[i].in_use && s->polls[i].endpoint_id == endpoint_id) {
            s->polls[i].safety_critical = safety_critical ? 1U : 0U;
            s->polls[i].push_healthy = push_healthy ? 1U : 0U;
            return true;
        }
    }
    for (size_t i = 0U; i < HAUS_POLL_TARGET_CAP; ++i) {
        if (!s->polls[i].in_use) {
            haus_poll_target_t *p = &s->polls[i];
            memset(p, 0, sizeof(*p));
            p->in_use = 1U;
            p->endpoint_id = endpoint_id;
            p->lane = (uint8_t)lane;
            p->safety_critical = safety_critical ? 1U : 0U;
            p->push_healthy = push_healthy ? 1U : 0U;
            p->available = 1U;
            p->last_change_ms = now_ms;
            p->next_due_ms = now_ms;
            return true;
        }
    }
    return false;
}

void haus_poll_notify_command(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms) {
    if (!s) return;
    for (size_t i = 0U; i < HAUS_POLL_TARGET_CAP; ++i) {
        if (s->polls[i].in_use && s->polls[i].endpoint_id == endpoint_id) {
            s->polls[i].last_command_ms = now_ms;
            if (s->polls[i].next_due_ms > now_ms + 350ULL) s->polls[i].next_due_ms = now_ms + 350ULL;
        }
    }
}

void haus_poll_notify_ui(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms) {
    if (!s) return;
    for (size_t i = 0U; i < HAUS_POLL_TARGET_CAP; ++i) {
        if (s->polls[i].in_use && s->polls[i].endpoint_id == endpoint_id) {
            s->polls[i].last_ui_ms = now_ms;
        }
    }
}

void haus_poll_set_push_health(haus_net_scheduler_t *s, uint32_t endpoint_id, bool push_healthy) {
    if (!s) return;
    for (size_t i = 0U; i < HAUS_POLL_TARGET_CAP; ++i) {
        if (s->polls[i].in_use && s->polls[i].endpoint_id == endpoint_id) {
            s->polls[i].push_healthy = push_healthy ? 1U : 0U;
        }
    }
}

uint32_t haus_poll_record_result(haus_net_scheduler_t *s, uint32_t endpoint_id, uint64_t now_ms,
                                 bool ok, bool state_changed) {
    if (!s) return 30000U;
    for (size_t i = 0U; i < HAUS_POLL_TARGET_CAP; ++i) {
        haus_poll_target_t *p = &s->polls[i];
        if (!p->in_use || p->endpoint_id != endpoint_id) continue;
        if (ok) {
            p->available = 1U;
            p->consecutive_errors = 0U;
            if (state_changed) p->last_change_ms = now_ms;
        } else {
            p->available = 0U;
            if (p->consecutive_errors < 100U) p->consecutive_errors++;
        }
        uint8_t tier = 0U;
        uint32_t interval_ms = compute_interval_ms(p, now_ms, &tier);
        p->tier = tier;
        p->next_due_ms = now_ms + interval_ms;
        return interval_ms;
    }
    return 30000U;
}

size_t haus_poll_collect_due(haus_net_scheduler_t *s, uint64_t now_ms, uint32_t *out_endpoints,
                             size_t max_out) {
    if (!s || !out_endpoints || max_out == 0U) return 0U;
    size_t n = 0U;
    for (size_t i = 0U; i < HAUS_POLL_TARGET_CAP && n < max_out; ++i) {
        haus_poll_target_t *p = &s->polls[i];
        if (!p->in_use) continue;
        if (p->lane == HAUS_LANE_CLOUD && !s->wan_online) continue;
        if (now_ms >= p->next_due_ms) {
            out_endpoints[n++] = p->endpoint_id;
        }
    }
    return n;
}
