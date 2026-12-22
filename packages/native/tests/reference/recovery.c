/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C11 reference kept for the differential test of the C++23 Wi-Fi recovery (Phase 78 §5.2). */
#include "haus/recovery.h"
#include <string.h>

static const uint32_t HAUS_BACKOFF_LADDER_MS[8] = {
    500U, 1000U, 2000U, 4000U, 8000U, 15000U, 30000U, 60000U,
};

static uint32_t apply_jitter(haus_wifi_recovery_t *r, uint32_t base_ms) {
    r->prng = r->prng * 1664525U + 1013904223U;
    uint32_t q = (r->prng >> 16U) & 0xffffU;
    uint32_t factor_permille = 850U + (q * 300U) / 65535U; // 85% .. 115%
    uint32_t out = (base_ms * factor_permille) / 1000U;
    if (out < 250U) out = 250U;
    if (out > 60000U) out = 60000U;
    return out;
}

static bool can_controlled_reboot(haus_wifi_recovery_t *r, uint64_t now_ms) {
    if (r->ota_in_progress) return false;
    if (now_ms < r->boot_ms || (now_ms - r->boot_ms) < r->min_uptime_before_reboot_ms) {
        return false;
    }
    uint32_t recent = 0U;
    for (size_t i = 0U; i < HAUS_REC_REBOOT_WINDOW_MAX; ++i) {
        if (r->reboot_history_ms[i] > 0ULL && (now_ms - r->reboot_history_ms[i]) <= 3600000ULL) {
            recent++;
        }
    }
    return recent < HAUS_REC_REBOOT_WINDOW_MAX;
}

void haus_wifi_rec_init(haus_wifi_recovery_t *r, uint64_t now_ms, uint32_t seed, bool provisioned) {
    if (!r) return;
    memset(r, 0, sizeof(*r));
    r->boot_ms = now_ms;
    r->prng = seed ? seed : 0x9e3779b9U;
    r->provisioned = provisioned ? 1U : 0U;
    r->wan_reachable = 1U;
    r->escalation = HAUS_ESC_L1_RETRY;
    r->current_backoff_ms = HAUS_BACKOFF_LADDER_MS[0];
    r->l2_threshold = 6U;
    r->l3_threshold = 12U;
    r->l4_threshold = 36U;
    r->min_uptime_before_reboot_ms = 300000U;
    r->state = provisioned ? HAUS_NET_DISCONNECTED : HAUS_NET_PROVISIONING_REQUIRED;
}

void haus_wifi_rec_set_ota(haus_wifi_recovery_t *r, bool ota_in_progress) {
    if (r) r->ota_in_progress = ota_in_progress ? 1U : 0U;
}

void haus_wifi_rec_set_provisioned(haus_wifi_recovery_t *r, bool provisioned) {
    if (!r) return;
    r->provisioned = provisioned ? 1U : 0U;
    if (!provisioned) r->state = HAUS_NET_PROVISIONING_REQUIRED;
    else if (r->state == HAUS_NET_PROVISIONING_REQUIRED) r->state = HAUS_NET_DISCONNECTED;
}

bool haus_wifi_rec_lan_ready(const haus_wifi_recovery_t *r) {
    if (!r) return false;
    return r->state == HAUS_NET_LAN_READY || r->state == HAUS_NET_INTERNET_UNAVAILABLE ||
           r->state == HAUS_NET_ONLINE;
}

haus_wifi_state_t haus_wifi_rec_begin_connect(haus_wifi_recovery_t *r) {
    if (!r) return HAUS_NET_DISCONNECTED;
    if (!r->provisioned) {
        r->state = HAUS_NET_PROVISIONING_REQUIRED;
        return r->state;
    }
    r->state = HAUS_NET_CONNECTING;
    return r->state;
}

haus_wifi_state_t haus_wifi_rec_on_associated(haus_wifi_recovery_t *r) {
    if (!r) return HAUS_NET_DISCONNECTED;
    r->state = HAUS_NET_ASSOCIATED;
    return r->state;
}

haus_wifi_state_t haus_wifi_rec_on_got_ip(haus_wifi_recovery_t *r, uint64_t now_ms,
                                          bool wan_reachable) {
    (void)now_ms;
    if (!r) return HAUS_NET_DISCONNECTED;
    if (r->last_disconnect_ms > 0ULL) r->successful_reconnects++;
    r->consecutive_failures = 0U;
    r->auth_failures = 0U;
    r->escalation = HAUS_ESC_L1_RETRY;
    r->current_backoff_ms = HAUS_BACKOFF_LADDER_MS[0];
    r->wan_reachable = wan_reachable ? 1U : 0U;
    r->state = wan_reachable ? HAUS_NET_ONLINE : HAUS_NET_INTERNET_UNAVAILABLE;
    return r->state;
}

haus_wifi_state_t haus_wifi_rec_on_wan_probe(haus_wifi_recovery_t *r, bool wan_reachable) {
    if (!r) return HAUS_NET_DISCONNECTED;
    r->wan_reachable = wan_reachable ? 1U : 0U;
    if (haus_wifi_rec_lan_ready(r)) {
        r->state = wan_reachable ? HAUS_NET_ONLINE : HAUS_NET_INTERNET_UNAVAILABLE;
    }
    return r->state;
}

haus_wifi_rec_decision_t haus_wifi_rec_on_failure(haus_wifi_recovery_t *r, haus_rec_reason_t reason,
                                                  uint64_t now_ms) {
    haus_wifi_rec_decision_t d;
    memset(&d, 0, sizeof(d));
    d.credentials_preserved = true;
    if (!r) return d;

    if (haus_wifi_rec_lan_ready(r)) r->last_disconnect_ms = now_ms;
    r->last_reason = reason;

    if (!r->provisioned) {
        r->state = HAUS_NET_PROVISIONING_REQUIRED;
        d.state = r->state;
        d.escalation = HAUS_ESC_L1_RETRY;
        d.next_retry_delay_ms = 300000U;
        return d;
    }

    if (reason == HAUS_REC_REASON_WRONG_PASSWORD || reason == HAUS_REC_REASON_AUTH_FAIL) {
        if (r->auth_failures < 250U) r->auth_failures++;
        if (r->auth_failures >= 5U) {
            r->state = HAUS_NET_AUTHENTICATION_REQUIRED;
            d.state = r->state;
            d.escalation = HAUS_ESC_L1_RETRY;
            d.next_retry_delay_ms = apply_jitter(r, 60000U);
            return d;
        }
    } else {
        r->auth_failures = 0U;
    }

    r->total_attempts++;
    r->consecutive_failures++;

    size_t idx = (r->consecutive_failures - 1U);
    if (idx >= 8U) idx = 7U;
    uint32_t delay = apply_jitter(r, HAUS_BACKOFF_LADDER_MS[idx]);
    r->current_backoff_ms = delay;

    if (r->consecutive_failures >= r->l4_threshold) {
        if (can_controlled_reboot(r, now_ms)) {
            r->escalation = HAUS_ESC_L4_CONTROLLED_REBOOT;
            r->reboots_triggered++;
            r->reboot_history_ms[r->reboots_triggered % HAUS_REC_REBOOT_WINDOW_MAX] = now_ms;
            r->escalation_counts[4]++;
            d.reboot_allowed = true;
        } else {
            r->escalation = HAUS_ESC_L3_WIFI_REINIT;
            r->escalation_counts[3]++;
        }
        r->state = HAUS_NET_RECOVERY;
    } else if (r->consecutive_failures >= r->l3_threshold) {
        r->escalation = HAUS_ESC_L3_WIFI_REINIT;
        r->escalation_counts[3]++;
        r->state = HAUS_NET_RECOVERY;
    } else if (r->consecutive_failures >= r->l2_threshold) {
        r->escalation = HAUS_ESC_L2_NETIF_DHCP_DNS_RESET;
        r->escalation_counts[2]++;
        r->state = HAUS_NET_RECOVERY;
    } else {
        r->escalation = HAUS_ESC_L1_RETRY;
        r->escalation_counts[1]++;
        r->state = HAUS_NET_RECONNECT_BACKOFF;
    }

    d.state = r->state;
    d.escalation = r->escalation;
    d.next_retry_delay_ms = delay;
    d.lan_operational = haus_wifi_rec_lan_ready(r);
    d.cloud_operational = (r->state == HAUS_NET_ONLINE);
    return d;
}

bool haus_wifi_rec_enqueue_post(haus_wifi_recovery_t *r, haus_post_stage_t stage, uint8_t priority,
                                bool is_state_sync, uint32_t endpoint_id, uint64_t now_ms,
                                uint32_t ttl_ms, haus_rec_action_fn_t fn, void *ctx) {
    if (!r || !fn) return false;
    for (size_t i = 0U; i < HAUS_REC_QUEUE_CAP; ++i) {
        if (!r->queue[i].in_use) {
            haus_rec_queued_action_t *q = &r->queue[i];
            memset(q, 0, sizeof(*q));
            q->in_use = 1U;
            q->stage = (uint8_t)stage;
            q->priority = priority ? priority : 1U;
            q->is_state_sync = is_state_sync ? 1U : 0U;
            q->endpoint_id = endpoint_id;
            q->ttl_ms = ttl_ms;
            q->enqueued_ms = now_ms;
            q->fn = fn;
            q->ctx = ctx;
            return true;
        }
    }
    return false;
}

size_t haus_wifi_rec_drain_batch(haus_wifi_recovery_t *r, uint64_t now_ms, size_t max_items,
                                 size_t *out_executed, size_t *out_expired) {
    if (out_executed) *out_executed = 0U;
    if (out_expired) *out_expired = 0U;
    if (!r || !haus_wifi_rec_lan_ready(r) || max_items == 0U) return 0U;

    size_t exec_cnt = 0U;
    size_t exp_cnt = 0U;
    while (exec_cnt < max_items) {
        size_t best_idx = HAUS_REC_QUEUE_CAP;
        uint16_t best_rank = UINT16_MAX;

        for (size_t i = 0U; i < HAUS_REC_QUEUE_CAP; ++i) {
            haus_rec_queued_action_t *q = &r->queue[i];
            if (!q->in_use) continue;
            if (!q->is_state_sync && q->ttl_ms > 0U && now_ms >= q->enqueued_ms &&
                (now_ms - q->enqueued_ms) > q->ttl_ms) {
                q->in_use = 0U;
                r->expired_queued_cmds++;
                exp_cnt++;
                continue;
            }
            if (q->stage == (uint8_t)HAUS_POST_STAGE_CLOUD_SYNC && !r->wan_reachable) continue;
            uint16_t rank = (uint16_t)q->stage * 16U + q->priority;
            if (rank < best_rank) {
                best_rank = rank;
                best_idx = i;
            }
        }
        if (best_idx == HAUS_REC_QUEUE_CAP) break;
        haus_rec_queued_action_t item = r->queue[best_idx];
        r->queue[best_idx].in_use = 0U;
        if (item.fn) (void)item.fn(item.ctx, item.endpoint_id);
        exec_cnt++;
    }

    if (out_executed) *out_executed = exec_cnt;
    if (out_expired) *out_expired = exp_cnt;
    return exec_cnt;
}

const char *haus_wifi_rec_state_name(haus_wifi_state_t st) {
    static const char *const names[11] = {
        "DISCONNECTED",     "CONNECTING",      "ASSOCIATED",           "WAITING_FOR_IP",
        "LAN_READY",        "INTERNET_DOWN",   "ONLINE",               "RECONNECT_BACKOFF",
        "NETWORK_RECOVERY", "AUTH_REQUIRED",   "PROVISIONING_REQUIRED",
    };
    return ((size_t)st < 11U) ? names[(size_t)st] : "UNKNOWN";
}
