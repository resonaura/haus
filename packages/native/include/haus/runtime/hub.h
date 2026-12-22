/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Unites the Native Core subsystems—domain storage, history journal, local auth/provisioning,
 * device admission & registry, state cache, adaptive network scheduler, automation engine,
 * Wi-Fi recovery FSM (CSPRNG-seeded), MQTT client, persisted HomeKit pairings, pluggable
 * Matter controller port, and live event dispatch—into a single operational Hub lifecycle.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/auth/auth.h"
#include "haus/automation.h"
#include "haus/camera.h"
#include "haus/clock.h"
#include "haus/cluster/cluster.h"
#include "haus/diag.h"
#include "haus/matter/port.h"
#include "haus/net/hap.h"
#include "haus/net/mqtt.h"
#include "haus/policy.h"
#include "haus/protocols.h"
#include "haus/recovery.h"
#include "haus/runtime/admission.h"
#include "haus/runtime/capabilities.h"
#include "haus/runtime/events.h"
#include "haus/runtime/hap_types.h"
#include "haus/runtime/proto/esphome_types.h"
#include "haus/runtime/proto/mqtt_types.h"
#include "haus/sched/exec.h"
#include "haus/scheduler.h"
#include "haus/state.h"
#include "haus/storage/domain.h"
#include "haus/storage/journal.h"

#ifdef __cplusplus
extern "C" {
#endif

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
#define HAUS_HUB_MAX_HAP_PEERS 4U
#define HAUS_HUB_MAX_ROOMS 16U
#define HAUS_HUB_MAX_GROUPS 8U
#define HAUS_HUB_MAX_SCHEDULES 8U
#else
#define HAUS_HUB_MAX_HAP_PEERS 16U
#define HAUS_HUB_MAX_ROOMS 32U
#define HAUS_HUB_MAX_GROUPS 16U
#define HAUS_HUB_MAX_SCHEDULES 16U
#endif
#define HAUS_HUB_GROUP_MAX_MEMBERS 8U

#define HAUS_HUB_NAME_MAX 32U
#define HAUS_HUB_ROOM_ID_MAX 24U
#define HAUS_HUB_TOPIC_MAX 48U
#define HAUS_HUB_CRED_MAX 32U

/* Standard endpoint property IDs in state cache and history journal. */
#define HAUS_PROP_ON_OFF 0U
#define HAUS_PROP_LEVEL 1U
#define HAUS_PROP_POWER_W 2U
#define HAUS_PROP_COLOR_K 3U

/* Standard command IDs for haus_hub_device_command and automation steps. */
#define HAUS_CMD_SET_ON_OFF 1U
#define HAUS_CMD_SET_LEVEL 2U
#define HAUS_CMD_TOGGLE 3U
#define HAUS_CMD_SET_COLOR_TEMP 4U
#define HAUS_CMD_SET_COLOR_HSV 5U
#define HAUS_CMD_SET_COVER_POS 6U
#define HAUS_CMD_SET_THERMOSTAT_TEMP 7U
#define HAUS_CMD_SET_THERMOSTAT_MODE 8U
#define HAUS_CMD_SET_FAN_SPEED 9U
#define HAUS_CMD_SET_LOCK 10U
#define HAUS_CMD_BUTTON_PRESS 11U
#define HAUS_CMD_IR_TRANSMIT 12U

typedef enum {
    HAUS_LIVE_STATE_DELTA = 1,
    HAUS_LIVE_DEVICE_CHANGE = 2,
    HAUS_LIVE_CAPS_CHANGE = 3,
    HAUS_LIVE_PAIRING_REQ = 4,
    HAUS_LIVE_AUTOMATION_RUN = 5,
    HAUS_LIVE_ACTION_UPDATE = 6,
} haus_live_event_kind_t;

typedef void (*haus_hub_live_fn)(void *ctx, haus_live_event_kind_t kind, uint32_t entity_id,
                                 const char *detail);

typedef struct {
    char name[HAUS_HUB_NAME_MAX];
    uint64_t seq;
} haus_hub_scene_meta_t;

typedef struct {
    uint64_t config_seq;
    union {
        uint64_t hap_aid;
        uint64_t matter_node_id;
    };
    uint64_t hap_iid;
    uint32_t device_id;
    uint32_t matter_device_type;
    uint32_t matter_cap_mask;
    uint16_t matter_endpoint_id;
    haus_hub_mqtt_topics_t *mqtt_topics; /* allocated only for MQTT devices */
    haus_hap_dev_bindings_t *hap_bindings; /* allocated only for HAP devices */
    haus_esphome_dev_binding_t *esphome_binding; /* allocated only for ESPHome devices */
    char name[HAUS_HUB_NAME_MAX];
    char room_id[HAUS_HUB_ROOM_ID_MAX];
    uint8_t channel;         /* relay/switch index or Tuya DP / Matter endpoint */
    uint8_t proto_ver;       /* e.g., 33 or 34 for Tuya */
    uint8_t desired_mask;    /* bitmask of properties with a desired value in state.slots */
    uint8_t optimistic_mask; /* bitmask of properties awaiting reported confirmation */
    bool has_credential;
    bool in_use;
} haus_hub_device_meta_t;

typedef struct {
    bool in_use;
    char group_id[HAUS_HUB_ROOM_ID_MAX];
    char name[HAUS_HUB_NAME_MAX];
    uint8_t member_count;
    uint32_t member_ids[HAUS_HUB_GROUP_MAX_MEMBERS];
    uint64_t config_seq;
} haus_hub_group_t;

typedef struct {
    bool in_use;
    uint32_t schedule_id;
    char name[HAUS_HUB_NAME_MAX];
    uint8_t hour;
    uint8_t minute;
    uint8_t weekdays_mask;
    uint8_t enabled;
    uint32_t endpoint_id;
    uint16_t command_id;
    int32_t arg_i32;
    uint64_t config_seq;
} haus_hub_schedule_t;

typedef struct {
    bool in_use;
    char room_id[HAUS_HUB_ROOM_ID_MAX];
    char name[HAUS_HUB_NAME_MAX];
    uint64_t config_seq;
} haus_hub_room_t;

typedef struct {
    haus_block_flash_ops_t domain_flash;
    haus_block_flash_ops_t journal_flash;
    haus_trust_domain_t trust_domain;
    uint8_t storage_key[HAUS_TRUST_KEY_BYTES];
    bool nvs_encrypted;
    bool allow_loopback; /* false in production; true only in isolated host loopback tests */
    haus_matter_port_t matter;
    haus_hub_live_fn on_live;
    void *live_ctx;
    void (*on_exec_wake)(void *ctx);
    void *exec_wake_ctx;
    uint8_t exec_max_workers; /* 0 = profile default (HAUS_EXEC_DEFAULT_WORKERS) */
    haus_tls_ops_t *(*tls_client_create)(void *ctx, const haus_tls_client_cfg_t *cfg);
    void (*tls_client_destroy)(void *ctx, haus_tls_ops_t *ops);
    bool (*tls_client_pending)(void *tls_ctx);
    void *tls_client_ctx;
} haus_hub_config_t;

/** Immutable value snapshot of one device for unlocked worker I/O (zeroize after use). */
typedef struct {
    bool valid;
    uint32_t device_id;
    uint8_t proto;
    uint8_t channel;
    uint8_t proto_ver;
    uint8_t last_on_off;
    haus_net_policy_t policy;
    haus_net_addr_t addr;
    char stable_id[HAUS_STABLE_ID_BYTES];
    uint64_t hap_aid;
    uint64_t hap_iid;
    uint64_t matter_node_id;
    uint32_t matter_device_type;
    uint32_t matter_cap_mask;
    uint16_t matter_endpoint_id;
    bool has_credential;
    uint8_t credential[32];
    size_t credential_len;
    bool has_hap;
    uint8_t hap_peer_idx;
    bool hap_needs_db_refresh;
    bool hap_subscribed;
    haus_hap_identity_t hap_id;
    haus_hap_peer_t hap_peer;
    haus_hap_session_t *hap_session; /* borrowed from shared peer slot while io_busy == true */
    haus_hap_dev_bindings_t hap_bindings;
    bool has_hap_bindings;
    haus_matter_port_t matter;
    haus_mqtt_client_t *mqtt_session;
    bool has_mqtt_topic;
    char mqtt_cmd_topic[HAUS_HUB_MQTT_TOPIC_MAX];
    char mqtt_level_cmd_topic[HAUS_HUB_MQTT_TOPIC_MAX];
    uint32_t mqtt_cap_mask;
    bool has_esphome, esphome_has_psk;
    uint8_t esphome_peer_idx, esphome_kind;
    uint32_t esphome_key, esphome_cap_mask;
    char esphome_password[32];
    haus_esphome_client_t *esphome_session;
    char ir_code[HAUS_ESPHOME_IR_CODE_MAX];
} haus_hub_io_target_t;

typedef struct {
    haus_io_outcome_t outcome;
    uint32_t rtt_ms;
    uint64_t started_ms;
    bool on;
    bool has_level;
    int32_t level;
    bool has_power;
    int32_t power;
    uint8_t extra_count;
    uint8_t extra_props[4];
    int32_t extra_vals[4];
    bool hap_session_opened;
    bool hap_session_dropped;
    bool hap_db_refreshed;
    bool has_hap_peer_idx;
    uint8_t hap_peer_idx;
    uint8_t hap_ev_count;
    haus_hap_staged_ev_t hap_evs[HAUS_HAP_STAGED_EV_MAX];
    bool esphome_session_opened, esphome_session_dropped, has_esphome_peer_idx;
    uint8_t esphome_peer_idx;
} haus_hub_io_result_t;

typedef struct {
    uint32_t device_id;
    uint16_t command_id;
    int32_t arg_i32;
    uint32_t actor_id;
    uint32_t scene_id;
    uint8_t priority; /* 0 = HAUS_PRIO_INTERACTIVE */
    uint8_t flags;    /* HAUS_EXEC_FLAG_* */
    uint32_t deadline_ms;
    uint8_t max_retries;
    bool override_idempotency;
    haus_idempotency_t idempotency;
} haus_hub_cmd_req_t;

typedef struct {
    uint32_t device_id; /* 0 = auto-assign */
    haus_local_proto_t proto;
    haus_net_addr_t addr;
    const char *name;
    const char *stable_id;
    const char *room_id;
    uint8_t channel;
    uint8_t proto_ver;
    uint64_t hap_aid;
    uint64_t hap_iid;
    uint64_t matter_node_id;
    uint32_t matter_device_type;
    uint32_t matter_cap_mask;
    uint16_t matter_endpoint_id;
    const char *mqtt_cmd_topic;
    const char *mqtt_state_topic;
    const char *mqtt_avail_topic;
    const char *mqtt_level_cmd_topic;
    const char *mqtt_level_state_topic;
    uint32_t mqtt_cap_mask;
    const uint8_t *credential; /* e.g., real 16-byte Tuya local key; stored encrypted */
    size_t credential_len;
    const haus_camera_evidence_t *camera_evidence;
} haus_hub_device_spec_t;

typedef struct {
    bool booted;
    bool nvs_encrypted;
    haus_trust_domain_t trust_domain;
    uint64_t boot_mono_ms;
    uint64_t next_trigger_seq;
    uint32_t next_device_id;
    uint32_t boot_count;
    uint32_t state_delete_revision;
    bool commissioning_busy;
    haus_commission_prompt_t pairing;
    uint32_t caps_rev;
    uint32_t poll_ok_count;
    uint32_t poll_err_count;
    uint32_t cmd_ok_count;
    uint32_t cmd_err_count;
    uint32_t history_ack_gen;
    char history_ack_provider[28];

    haus_capabilities_t caps;
    haus_domain_store_t store;
    haus_journal_t journal;
    haus_hub_auth_t auth;
    haus_clock_t clock;
    haus_diag_ring_t diag;
    haus_net_policy_t policy;
    haus_local_registry_t devices;
    haus_hub_device_meta_t *device_meta[HAUS_LOCAL_MAX_DEVICES];
    haus_hub_room_t *rooms;
    haus_hub_group_t *groups;
    haus_hub_schedule_t *schedules;
    haus_hub_scene_meta_t *scene_meta;
    haus_state_cache_t state;
    haus_net_scheduler_t sched;
    haus_exec_t *exec;
    haus_auto_engine_t automations;
    haus_auto_index_t *auto_index;
    haus_event_ring_t *event_ring;
    haus_event_stats_t event_stats;
    struct haus_scene_runtime *scene_runtime;
    bool mqtt_busy, mqtt_reset, auto_index_dirty, draining_events;
    uint8_t poll_cursor;
    haus_wifi_recovery_t wifi_rec;
    haus_mqtt_client_t *mqtt;
    haus_tls_ops_t *mqtt_tls;
    haus_hub_mqtt_cfg_t mqtt_cfg;
    haus_tls_ops_t *(*tls_client_create)(void *ctx, const haus_tls_client_cfg_t *cfg);
    void (*tls_client_destroy)(void *ctx, haus_tls_ops_t *ops);
    bool (*tls_client_pending)(void *tls_ctx);
    void *tls_client_ctx;
    haus_hap_identity_t hap_id;
    bool hap_id_ready;
    haus_hub_hap_slot_t *hap_peers;
    haus_hap_disc_cache_t *hap_disc;
    haus_hub_esphome_slot_t *esphome_peers;
    haus_ir_button_t *ir_buttons;
    haus_ir_tx_ring_t *ir_tx_ring;
    haus_matter_port_t matter;
    haus_cluster_t *cluster;
    haus_hub_live_fn on_live;
    void *live_ctx;
    void (*on_exec_wake)(void *ctx);
    void *exec_wake_ctx;
    void (*on_event_wake)(void *ctx);
    void *event_wake_ctx;
    bool (*exec_wait_fn)(void *ctx, uint64_t action_id, uint32_t timeout_ms);
    void *exec_wait_ctx;
    void (*io_unlock_fn)(void *ctx);
    void (*io_lock_fn)(void *ctx);
    void *io_lock_ctx;
} haus_hub_t;

/** Lazily initializes and returns the Hub's cluster state (preserves epoch persistence). */
haus_cluster_t *haus_hub_cluster_ensure(haus_hub_t *hub);

/** Boots the autonomous Hub: mounts storage & journal, initializes auth, restores all state. */
bool haus_hub_boot(haus_hub_t *hub, const haus_hub_config_t *cfg, uint64_t now_ms);

/** Cleanly shuts down active network sessions and zeroizes in-RAM secrets. */
void haus_hub_shutdown(haus_hub_t *hub);

/** Periodic runtime tick: clock, auth window, automations, scheduler, due polls, recovery, MQTT. */
uint32_t haus_hub_tick(haus_hub_t *hub, uint64_t now_ms, size_t max_polls);

/** Non-blocking tick for async runtimes: enqueues due polls/recovery into hub->exec without doing I/O. */
uint32_t haus_hub_tick_enqueue(haus_hub_t *hub, uint64_t now_ms, size_t max_polls);

/** Admits a tracked command into hub->exec; wakes attached worker pool immediately. */
haus_action_state_t haus_hub_action_submit(haus_hub_t *hub, const haus_hub_cmd_req_t *req,
                                           uint64_t now_ms, uint64_t *out_action_id,
                                           haus_action_reason_t *out_reason);

/** Admits all member commands of `scene_id` into hub->exec for concurrent execution across devices. */
size_t haus_hub_scene_enqueue(haus_hub_t *hub, uint32_t scene_id, uint32_t actor_id, uint64_t now_ms,
                              uint64_t *out_action_ids, size_t max_ids);

/** Phase 1 (brief lock): claims next eligible job and snapshots immutable I/O target. */
bool haus_hub_exec_claim(haus_hub_t *hub, uint64_t now_ms, haus_exec_dispatch_t *out_job,
                         haus_hub_io_target_t *out_target);

/** Phase 2 (UNLOCKED): performs network I/O using only the immutable target snapshot. */
void haus_hub_exec_run_unlocked(const haus_exec_dispatch_t *job, const haus_hub_io_target_t *target,
                                haus_hub_io_result_t *out_res);

/** Zeroizes credentials/keys from a claimed target snapshot immediately after unlocked I/O. */
void haus_hub_exec_zeroize_target(haus_hub_io_target_t *target);

/** Phase 3 (brief lock): commits worker completion, updates state/polls/journal, emits live events. */
bool haus_hub_exec_commit(haus_hub_t *hub, const haus_exec_dispatch_t *job,
                          const haus_hub_io_result_t *res, uint64_t now_ms);

/** Admits (with mandatory camera gate), persists, and schedules a device for polling/control. */
haus_admit_result_t haus_hub_device_add(haus_hub_t *hub, const haus_hub_device_spec_t *spec,
                                        uint64_t now_ms, uint32_t *out_device_id,
                                        uint32_t *out_camera_signals);

/** Removes a device, its credentials, HAP pairing slot, and persists deletion tombstones. */
bool haus_hub_device_remove(haus_hub_t *hub, uint32_t device_id);

/** Finds device metadata by ID (or NULL). */
const haus_hub_device_meta_t *haus_hub_device_meta(const haus_hub_t *hub, uint32_t device_id);

/** Executes a real protocol command on `device_id`, updates state & journal, triggers automations. */
haus_cmd_result_t haus_hub_device_command(haus_hub_t *hub, uint32_t device_id, uint16_t command_id,
                                          int32_t arg_i32, uint64_t now_ms);

/** Polls live device state over its protocol, updates state cache, journal & automations. */
bool haus_hub_poll_device(haus_hub_t *hub, uint32_t device_id, uint64_t now_ms);

/** Persists a room, group, or schedule record and updates in-RAM index. */
bool haus_hub_room_upsert(haus_hub_t *hub, const char *room_id, const char *name);
bool haus_hub_room_delete(haus_hub_t *hub, const char *room_id);
bool haus_hub_group_upsert(haus_hub_t *hub, const haus_hub_group_t *group);
bool haus_hub_group_delete(haus_hub_t *hub, const char *group_id);
bool haus_hub_schedule_upsert(haus_hub_t *hub, const haus_hub_schedule_t *sched);
bool haus_hub_schedule_delete(haus_hub_t *hub, uint32_t schedule_id);
bool haus_hub_device_update(haus_hub_t *hub, uint32_t device_id, const char *name, const char *room_id);
bool haus_hub_device_update_net(haus_hub_t *hub, uint32_t device_id, const haus_net_addr_t *addr,
                                const uint8_t *cred, size_t cred_len);
void haus_hub_lan_on_advert(haus_hub_t *hub, haus_local_proto_t proto, const char *stable_id,
                            const haus_net_addr_t *addr);
void haus_hub_scene_set_name(haus_hub_t *hub, uint32_t scene_id, const char *name);

/** Persists and registers/deletes a scene; `haus_hub_scene_activate` executes its actions. */
bool haus_hub_scene_upsert(haus_hub_t *hub, const haus_scene_t *scene);
bool haus_hub_scene_delete(haus_hub_t *hub, uint32_t scene_id);
bool haus_hub_scene_activate(haus_hub_t *hub, uint32_t scene_id, uint64_t now_ms);

/** Persists a durable storage-provider history acknowledgement cursor with generation fencing. */
bool haus_hub_journal_ack(haus_hub_t *hub, uint64_t acked_seq, const char *provider_id,
                          uint32_t generation);

/** Persists and registers/removes an autonomous automation rule. */
bool haus_hub_rule_upsert(haus_hub_t *hub, const haus_rule_t *rule);
bool haus_hub_rule_delete(haus_hub_t *hub, uint32_t rule_id);

/** Configures and persists MQTT broker connection (password stored encrypted). */
bool haus_hub_mqtt_configure(haus_hub_t *hub, const haus_net_addr_t *broker, const char *username,
                             const char *password, const char *topic_prefix);
/** Configures and persists MQTT with TLS verification (CA PEM / SHA-256 pin) and discovery. */
bool haus_hub_mqtt_configure_ex(haus_hub_t *hub, const haus_hub_mqtt_ext_t *cfg);
/** Disconnects, removes persisted MQTT broker config & credentials, and clears live state. */
bool haus_hub_mqtt_clear(haus_hub_t *hub);

/** Persists a paired HomeKit accessory for `device_id` so pairings survive reboots. */
bool haus_hub_hap_store_peer(haus_hub_t *hub, uint32_t device_id, const haus_hap_peer_t *peer);
/** Persists a HomeKit peer with address & c#/s# and returns its shared peer slot index. */
int haus_hub_hap_store_peer_ex(haus_hub_t *hub, uint32_t primary_device_id, const haus_hap_peer_t *peer,
                               const haus_net_addr_t *addr, uint32_t config_number, uint32_t state_number);
/** Persists per-device HomeKit characteristic bindings (lazy heap + HAUS_REC_ENDPOINT). */
bool haus_hub_hap_store_bindings(haus_hub_t *hub, uint32_t device_id, const haus_hap_dev_bindings_t *bindings);
/** Non-blocking poll of ready HAP EVENT/1.0 notifications & staggered reconnect watchdog. */
uint32_t haus_hub_hap_poll_events(haus_hub_t *hub, uint64_t now_ms);
/** Processes a discovered _hap._tcp mDNS advert (updates discovery cache, moved IP, c#, s#). */
void haus_hub_hap_on_advert(haus_hub_t *hub, const haus_hap_advert_t *advert, const haus_net_addr_t *addr,
                            const char *name, uint64_t now_ms);
uint32_t haus_hub_esphome_poll_events(haus_hub_t *hub, uint64_t now_ms);
void haus_hub_esphome_on_advert(haus_hub_t *hub, const char *mac, const char *name, const haus_net_addr_t *addr, uint64_t now_ms);
bool haus_hub_ir_button_upsert(haus_hub_t *hub, uint32_t button_id, uint32_t device_id, const char *name, const char *code, uint32_t *out_id);
bool haus_hub_ir_button_delete(haus_hub_t *hub, uint32_t button_id);

/** Loads or generates persistent Matter controller fabric_id and controller_node_id in domain store. */
bool haus_hub_matter_fabric_get_or_create(haus_hub_t *hub, uint64_t *out_fabric_id,
                                          uint64_t *out_controller_node_id);
/** Allocates and persists the next monotonic Matter operational Node ID for commissioning. */
bool haus_hub_matter_alloc_node_id(haus_hub_t *hub, uint64_t *out_node_id);

/** Applies a Matter subscription/read reported On/Off or typed attribute update into state & automations. */
bool haus_hub_report_matter_on_off(haus_hub_t *hub, uint64_t node_id, uint16_t endpoint_id,
                                   bool on, uint64_t now_ms);
bool haus_hub_report_matter_attr(haus_hub_t *hub, uint64_t node_id, uint16_t endpoint_id,
                                 uint8_t prop_id, int32_t value, uint64_t event_ts_ms, uint64_t now_ms);
void haus_hub_set_matter_sub_health(haus_hub_t *hub, uint64_t node_id, bool healthy, uint64_t now_ms);
bool haus_hub_update_matter_peer_addr(haus_hub_t *hub, uint64_t node_id, const haus_net_addr_t *addr);

/** Applies a confirmed device-state event directly with stale-timestamp & indexed automation dispatch. */
bool haus_hub_report_state(haus_hub_t *hub, uint32_t device_id, uint16_t property_id, int32_t value,
                           uint8_t origin_kind, uint64_t event_ts_ms, uint64_t now_ms);

/** Enqueues a confirmed device-state event into the bounded ingress ring and wakes event dispatch. */
bool haus_hub_enqueue_state_event(haus_hub_t *hub, const haus_state_event_t *ev);

/** Iteratively drains queued device-state events, evaluates indexed rules, and handles overflows. */
uint32_t haus_hub_drain_events(haus_hub_t *hub, uint64_t now_ms);

/** Accounts for external bounded-queue overflow (e.g., Matter FreeRTOS queue) and schedules reconcile. */
void haus_hub_note_event_overflow(haus_hub_t *hub, uint32_t dropped_count, uint32_t device_id,
                                  bool reconcile_matter, uint64_t now_ms);

/** Copies event ingress, indexed evaluation, and overflow accounting counters. */
bool haus_hub_event_stats(const haus_hub_t *hub, haus_event_stats_t *out);

/** Wi-Fi lifecycle notifications integrated with recovery FSM and post-reconnect reconciliation. */
void haus_hub_on_wifi_got_ip(haus_hub_t *hub, uint64_t now_ms, bool wan_reachable);
haus_wifi_rec_decision_t haus_hub_on_wifi_lost(haus_hub_t *hub, haus_rec_reason_t reason,
                                               uint64_t now_ms);

#ifdef __cplusplus
}
#endif
