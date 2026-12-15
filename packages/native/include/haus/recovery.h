/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Wi-Fi recovery state machine and post-reconnect staging queue (C ABI). */

#pragma once

#include "haus/target.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    HAUS_NET_DISCONNECTED = 0,
    HAUS_NET_CONNECTING = 1,
    HAUS_NET_ASSOCIATED = 2,
    HAUS_NET_WAITING_FOR_IP = 3,
    HAUS_NET_LAN_READY = 4,
    HAUS_NET_INTERNET_UNAVAILABLE = 5,
    HAUS_NET_ONLINE = 6,
    HAUS_NET_RECONNECT_BACKOFF = 7,
    HAUS_NET_RECOVERY = 8,
    HAUS_NET_AUTHENTICATION_REQUIRED = 9,
    HAUS_NET_PROVISIONING_REQUIRED = 10,
} haus_wifi_state_t;

typedef enum {
    HAUS_REC_REASON_UNKNOWN = 0,
    HAUS_REC_REASON_BEACON_TIMEOUT = 1,
    HAUS_REC_REASON_AP_GONE = 2,
    HAUS_REC_REASON_AUTH_FAIL = 3,
    HAUS_REC_REASON_WRONG_PASSWORD = 4,
    HAUS_REC_REASON_HANDSHAKE_TIMEOUT = 5,
    HAUS_REC_REASON_DHCP_TIMEOUT = 6,
    HAUS_REC_REASON_IP_LOST = 7,
    HAUS_REC_REASON_ROAMING = 8,
    HAUS_REC_REASON_DRIVER_STALL = 9,
    HAUS_REC_REASON_DNS_FAIL = 10,
    HAUS_REC_REASON_WAN_DOWN = 11,
} haus_rec_reason_t;

typedef enum {
    HAUS_ESC_L1_RETRY = 1,
    HAUS_ESC_L2_NETIF_DHCP_DNS_RESET = 2,
    HAUS_ESC_L3_WIFI_REINIT = 3,
    HAUS_ESC_L4_CONTROLLED_REBOOT = 4,
} haus_rec_escalation_t;

typedef enum {
    HAUS_POST_STAGE_NETIF_MDNS = 0,
    HAUS_POST_STAGE_CRITICAL_SAFETY = 1,
    HAUS_POST_STAGE_INTERACTIVE_UI = 2,
    HAUS_POST_STAGE_MATTER_HAP_MQTT = 3,
    HAUS_POST_STAGE_LAN_DEVICES = 4,
    HAUS_POST_STAGE_CLOUD_SYNC = 5,
    HAUS_POST_STAGE_TELEMETRY = 6,
} haus_post_stage_t;

#ifndef HAUS_REC_QUEUE_CAP
#if defined(CONFIG_IDF_TARGET_ESP32)
#define HAUS_REC_QUEUE_CAP 16U
#else
#define HAUS_REC_QUEUE_CAP 32U
#endif
#endif
#define HAUS_REC_REBOOT_WINDOW_MAX 2U

typedef bool (*haus_rec_action_fn_t)(void *ctx, uint32_t endpoint_id);

typedef struct {
    uint8_t in_use;
    uint8_t stage;
    uint8_t priority;
    uint8_t is_state_sync;
    uint32_t endpoint_id;
    uint32_t ttl_ms;
    uint64_t enqueued_ms;
    haus_rec_action_fn_t fn;
    void *ctx;
} haus_rec_queued_action_t;

typedef struct {
    haus_wifi_state_t state;
    haus_rec_escalation_t escalation;
    haus_rec_reason_t last_reason;
    uint32_t prng;
    uint32_t total_attempts;
    uint32_t consecutive_failures;
    uint32_t successful_reconnects;
    uint32_t current_backoff_ms;
    uint32_t l2_threshold;
    uint32_t l3_threshold;
    uint32_t l4_threshold;
    uint32_t min_uptime_before_reboot_ms;
    uint32_t reboots_triggered;
    uint32_t expired_queued_cmds;
    uint32_t escalation_counts[5]; // index 1..4
    uint64_t boot_ms;
    uint64_t last_disconnect_ms;
    uint64_t reboot_history_ms[HAUS_REC_REBOOT_WINDOW_MAX];
    uint8_t auth_failures;
    uint8_t provisioned;
    uint8_t wan_reachable;
    uint8_t ota_in_progress;
    haus_rec_queued_action_t queue[HAUS_REC_QUEUE_CAP];
} haus_wifi_recovery_t;

typedef struct {
    haus_wifi_state_t state;
    haus_rec_escalation_t escalation;
    uint32_t next_retry_delay_ms;
    bool reboot_allowed;
    bool lan_operational;
    bool cloud_operational;
    bool credentials_preserved;
} haus_wifi_rec_decision_t;

void haus_wifi_rec_init(haus_wifi_recovery_t *r, uint64_t now_ms, uint32_t seed, bool provisioned);
void haus_wifi_rec_set_ota(haus_wifi_recovery_t *r, bool ota_in_progress);
void haus_wifi_rec_set_provisioned(haus_wifi_recovery_t *r, bool provisioned);
haus_wifi_state_t haus_wifi_rec_begin_connect(haus_wifi_recovery_t *r);
haus_wifi_state_t haus_wifi_rec_on_associated(haus_wifi_recovery_t *r);
haus_wifi_state_t haus_wifi_rec_on_got_ip(haus_wifi_recovery_t *r, uint64_t now_ms,
                                          bool wan_reachable);
haus_wifi_state_t haus_wifi_rec_on_wan_probe(haus_wifi_recovery_t *r, bool wan_reachable);
haus_wifi_rec_decision_t haus_wifi_rec_on_failure(haus_wifi_recovery_t *r, haus_rec_reason_t reason,
                                                  uint64_t now_ms);
bool haus_wifi_rec_lan_ready(const haus_wifi_recovery_t *r);
bool haus_wifi_rec_enqueue_post(haus_wifi_recovery_t *r, haus_post_stage_t stage, uint8_t priority,
                                bool is_state_sync, uint32_t endpoint_id, uint64_t now_ms,
                                uint32_t ttl_ms, haus_rec_action_fn_t fn, void *ctx);
size_t haus_wifi_rec_drain_batch(haus_wifi_recovery_t *r, uint64_t now_ms, size_t max_items,
                                 size_t *out_executed, size_t *out_expired);
const char *haus_wifi_rec_state_name(haus_wifi_state_t st);

#ifdef __cplusplus
}
#endif
