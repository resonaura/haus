/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "admission.h"
#include "automation.h"
#include "capabilities.h"
#include "drivers.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_netif.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hbus.h"
#include "kitsune/driver.h"
#include "metrics.h"
#include "net/govee.h"
#include "net/hap.h"
#include "net/http.h"
#include "net/lan_drivers.h"
#include "net/matter.h"
#include "net/mdns.h"
#include "net/mqtt.h"
#include "net/policy.h"
#include "net/tuya_lan.h"
#include "partition.h"
#include "pool.h"
#include "protocols.h"
#include "scheduler.h"
#include "state_sync.h"
#include "net/wifi_recovery.h"

#if CONFIG_IDF_TARGET_ESP32P4
#include "diagnostics.h"
#include "eh_host_feat_peer_data.h"
#include "esp_random.h"
#include <stdatomic.h>

static atomic_uint expected;
static haus_cp_supervisor_t cp_sup;

static void health(uint32_t id, const uint8_t *data, size_t len, void *context) {
    (void)id;
    (void)context;
    haus_health_status_t status;
    if (!haus_health_parse(data, len, &status)) return;
    unsigned nonce = status.nonce;
    if (!atomic_compare_exchange_strong(&expected, &nonce, 0)) return;
    cp_sup.last_heartbeat_mono_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    printf("mini-net reset=%u internal=%lu\n", status.reason, (unsigned long)status.heap);
}

static void probe_coprocessor(void) {
    uint8_t request[HAUS_REQUEST_BYTES];
    const unsigned nonce = esp_random() | 1U;
    if (!haus_health_request(nonce, request)) return;
    atomic_store(&expected, nonce);
    esp_err_t result = eh_host_peer_data_send(HAUS_HEALTH_REQUEST, request, sizeof(request));
    if (result != ESP_OK) printf("mini-net probe failed: %s\n", esp_err_to_name(result));
}
#endif

static haus_clock_t nano_clock;
static haus_diag_ring_t nano_diag;
static haus_auto_engine_t nano_auto;
static haus_comm_pool_t nano_comm_pool;
static haus_conn_pool_t nano_conn_pool;
static haus_lifetime_mgr_t nano_life;
static haus_mem_profile_t nano_mem_profile;
static haus_net_policy_t nano_net_policy;
static haus_local_registry_t nano_devices;
static const uint8_t *nano_design_mask;
static haus_hap_identity_t nano_hap_id;
static bool nano_hap_id_ready;
static haus_hap_peer_t nano_hap_peers[2];
static bool nano_hap_paired[2];
static haus_esp_state_ctx_t nano_state_ctx;
static haus_snapshot_store_t nano_store;
static haus_backoff_t wifi_backoff;
static haus_net_scheduler_t nano_sched;
static haus_state_cache_t nano_state_cache;
static haus_wifi_recovery_t nano_wifi_rec;
static esp_timer_handle_t wifi_retry_timer;
static TaskHandle_t main_task_handle;
static uint32_t boot_ready_ms;

static bool nano_read_state(void *ctx, uint32_t ep, uint16_t prop, int32_t *out) {
    (void)ctx;
    (void)prop;
    for (size_t i = 0; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
        if (nano_devices.slots[i].in_use && nano_devices.slots[i].device_id == ep) {
            *out = nano_devices.slots[i].last_on_off;
            return true;
        }
    }
    return false;
}

static haus_cmd_result_t nano_dispatch_cmd(void *ctx, uint64_t key, const haus_device_cmd_t *cmd) {
    (void)ctx;
    (void)key;
    if (!cmd) return HAUS_CMD_FAILED;
    const haus_local_device_t *dev = NULL;
    for (size_t i = 0; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
        if (nano_devices.slots[i].in_use && nano_devices.slots[i].device_id == cmd->endpoint_id) {
            dev = &nano_devices.slots[i];
            break;
        }
    }
    if (!dev) return HAUS_CMD_FAILED;
    bool on = (cmd->arg_i32 != 0);
    bool ok = false;
    switch ((haus_local_proto_t)dev->proto) {
        case HAUS_PROTO_WLED_HTTP:
            ok = haus_wled_set_state(&nano_net_policy, &dev->addr, on, 255U, NULL);
            break;
        case HAUS_PROTO_SHELLY_GEN1:
            ok = haus_shelly_gen1_set_relay(&nano_net_policy, &dev->addr, 0U, on, NULL);
            break;
        case HAUS_PROTO_SHELLY_GEN2:
            ok = haus_shelly_gen2_set_switch(&nano_net_policy, &dev->addr, 0U, on, NULL);
            break;
        case HAUS_PROTO_HAP_IP: {
            size_t slot = dev->device_id & 1U;
            if (!nano_hap_id_ready) {
                nano_hap_id_ready = haus_hap_identity_create("haus-nano", &nano_hap_id);
            }
            uint8_t *work = (uint8_t *)malloc(HAUS_HAP_WORK_BYTES);
            if (!nano_hap_id_ready || !work) {
                free(work);
                break;
            }
            haus_hap_error_t herr;
            if (!nano_hap_paired[slot]) {
                ok = (dev->stable_id[0] != '\0') &&
                     haus_hap_pair_setup(&nano_net_policy, &dev->addr, &nano_hap_id, dev->stable_id,
                                         NULL, work, HAUS_HAP_WORK_BYTES, &nano_hap_peers[slot],
                                         &herr);
                if (ok) nano_hap_paired[slot] = true;
            } else {
                haus_hap_session_t *sess = (haus_hap_session_t *)calloc(1U, sizeof(*sess));
                if (sess &&
                    haus_hap_pair_verify(&nano_net_policy, &dev->addr, &nano_hap_id,
                                         &nano_hap_peers[slot], work, HAUS_HAP_WORK_BYTES, NULL,
                                         NULL, sess, &herr)) {
                    haus_hap_value_t val = {.kind = HAUS_HAP_VALUE_BOOL, .flag = on};
                    ok = haus_hap_write(sess, 1U, 10U, &val, &herr);
                    haus_hap_session_close(sess);
                }
                free(sess);
            }
            haus_zeroize(work, HAUS_HAP_WORK_BYTES);
            free(work);
            break;
        }
#if defined(HAUS_DRV_GOVEE) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_GOVEE_LAN:
            ok = haus_govee_lan_set_power(&nano_net_policy, &dev->addr, on);
            break;
#endif
#if defined(HAUS_DRV_TUYA_LAN) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_TUYA_LAN: {
            static const uint8_t zero_key[16] = {0};
            ok = haus_tuya_lan_send_dps(&nano_net_policy, &dev->addr, dev->stable_id, zero_key,
                                        HAUS_TUYA_V33, on ? "{\"1\":true}" : "{\"1\":false}",
                                        1500U);
            break;
        }
#endif
#if defined(HAUS_DRV_TPLINK) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_TPLINK_KASA: {
            char reply[128];
            ok = haus_tplink_kasa_cmd(
                &nano_net_policy, &dev->addr,
                on ? "{\"system\":{\"set_relay_state\":{\"state\":1}}}"
                   : "{\"system\":{\"set_relay_state\":{\"state\":0}}}",
                1500U, reply, sizeof(reply));
            break;
        }
#endif
#if defined(HAUS_DRV_SONOFF) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_SONOFF_LAN:
            ok = haus_sonoff_lan_switch(&nano_net_policy, &dev->addr, dev->stable_id, on, 1500U);
            break;
#endif
#if defined(HAUS_DRV_WIZ) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_WIZ_UDP:
            ok = haus_wiz_set_pilot(&nano_net_policy, &dev->addr, on, 100U, 1500U);
            break;
#endif
#if defined(HAUS_DRV_YEELIGHT) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_YEELIGHT:
            ok = haus_yeelight_set_power(&nano_net_policy, &dev->addr, on, 1500U);
            break;
#endif
#if defined(HAUS_DRV_LIFX) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_LIFX:
            ok = haus_lifx_set_power(&nano_net_policy, &dev->addr, on);
            break;
#endif
#if defined(HAUS_DRV_BROADLINK) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_BROADLINK:
            ok = haus_broadlink_send_hello(&nano_net_policy, &dev->addr);
            break;
#endif
#if defined(HAUS_DRV_HOMEWIZARD) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_HOMEWIZARD: {
            int32_t watts = 0;
            ok = haus_homewizard_read_power(&nano_net_policy, &dev->addr, 1500U, &watts);
            break;
        }
#endif
#if defined(HAUS_DRV_BLEBOX) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_BLEBOX:
            ok = haus_blebox_set_state(&nano_net_policy, &dev->addr, on, 1500U);
            break;
#endif
#if defined(HAUS_DRV_ECHONET) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_ECHONET: {
            const uint8_t ac[3] = {0x01U, 0x30U, 0x01U};
            ok = haus_echonet_set_power(&nano_net_policy, &dev->addr, ac, on, 1500U);
            break;
        }
#endif
#if defined(HAUS_DRV_XIAOMI) || defined(HAUS_DRV_ALL)
        case HAUS_PROTO_XIAOMI_MIOT: {
            uint32_t did = 0U;
            ok = haus_xiaomi_miot_ping(&nano_net_policy, &dev->addr, 1500U, &did);
            break;
        }
#endif
        default:
            ok = false;
            break;
    }
    return ok ? HAUS_CMD_OK : HAUS_CMD_FAILED;
}

static void on_wifi_retry_timer(void *arg) {
    (void)arg;
    if (haus_wifi_rec_lan_ready(&nano_wifi_rec)) return;
    (void)haus_wifi_rec_begin_connect(&nano_wifi_rec);
    (void)esp_wifi_connect();
}

static void on_wifi_event(void *arg, esp_event_base_t base, int32_t id, void *data) {
    (void)arg;
    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        (void)haus_wifi_rec_begin_connect(&nano_wifi_rec);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_CONNECTED) {
        (void)haus_wifi_rec_on_associated(&nano_wifi_rec);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *ev = (wifi_event_sta_disconnected_t *)data;
        haus_rec_reason_t reason = HAUS_REC_REASON_UNKNOWN;
        if (ev && (ev->reason == WIFI_REASON_AUTH_FAIL || ev->reason == WIFI_REASON_HANDSHAKE_TIMEOUT)) {
            reason = HAUS_REC_REASON_AUTH_FAIL;
        } else if (ev && ev->reason == WIFI_REASON_BEACON_TIMEOUT) {
            reason = HAUS_REC_REASON_BEACON_TIMEOUT;
        } else if (ev && ev->reason == WIFI_REASON_NO_AP_FOUND) {
            reason = HAUS_REC_REASON_AP_GONE;
        }
        (void)haus_backoff_record_failure(&wifi_backoff, now_ms);
        haus_wifi_rec_decision_t dec = haus_wifi_rec_on_failure(&nano_wifi_rec, reason, now_ms);
        haus_diag_record(&nano_diag, now_ms, 1U, (uint16_t)dec.escalation,
                         (int32_t)nano_wifi_rec.consecutive_failures);
        if (wifi_retry_timer) {
            (void)esp_timer_stop(wifi_retry_timer);
            (void)esp_timer_start_once(wifi_retry_timer, (uint64_t)dec.next_retry_delay_ms * 1000ULL);
        }
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        haus_backoff_reset(&wifi_backoff);
        (void)haus_wifi_rec_on_got_ip(&nano_wifi_rec, now_ms, true);
        if (wifi_retry_timer) (void)esp_timer_stop(wifi_retry_timer);
    } else if (base == IP_EVENT && id == IP_EVENT_STA_LOST_IP) {
        (void)haus_wifi_rec_on_failure(&nano_wifi_rec, HAUS_REC_REASON_IP_LOST, now_ms);
    }
}

static void on_auto_tick_timer(void *arg) {
    (void)arg;
    if (main_task_handle) xTaskNotifyGive(main_task_handle);
}

static void report_metrics(const char *phase, int stage_idx) {
    haus_runtime_metrics_t m;
    memset(&m, 0, sizeof(m));
    m.free_internal_bytes = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    m.min_free_internal_bytes =
        (uint32_t)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    m.largest_free_block_bytes =
        (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    m.fragmentation_pct =
        haus_calc_fragmentation_pct(m.free_internal_bytes, m.largest_free_block_bytes);
    m.free_psram_bytes = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    m.main_stack_hwm_bytes = (uint32_t)uxTaskGetStackHighWaterMark(NULL) * sizeof(StackType_t);
    m.boot_time_ms = boot_ready_ms;
    m.active_rules = haus_auto_active_rule_count(&nano_auto);
    m.active_devices = nano_devices.count;
    m.queue_drops = nano_auto.queue_drops;
    haus_heap_thresholds_t thr = haus_default_heap_thresholds(m.free_psram_bytes > 0U);
    m.degrade_level = haus_eval_degradation(&m, &thr);
    haus_net_scheduler_set_degrade(&nano_sched, m.degrade_level);
    if (stage_idx >= 0 && stage_idx < (int)HAUS_MEM_STAGE_COUNT) {
        haus_mem_profile_record(&nano_mem_profile, (haus_mem_stage_t)stage_idx, &m,
                                (uint64_t)(esp_timer_get_time() / 1000LL));
    }
    printf(
        "haus metrics phase=%s free=%lu min=%lu largest=%lu frag=%u psram=%lu hwm=%lu boot_ms=%lu "
        "degrade=%u state_gen=%lu wifi=%s sched_exec=%lu\n",
        phase, (unsigned long)m.free_internal_bytes, (unsigned long)m.min_free_internal_bytes,
        (unsigned long)m.largest_free_block_bytes, (unsigned)m.fragmentation_pct,
        (unsigned long)m.free_psram_bytes, (unsigned long)m.main_stack_hwm_bytes,
        (unsigned long)m.boot_time_ms, (unsigned)m.degrade_level,
        (unsigned long)nano_store.active_generation,
        haus_wifi_rec_state_name(nano_wifi_rec.state),
        (unsigned long)nano_sched.executed);
}

void app_main(void) {
    haus_nvs_posture_t nvs;
    ESP_ERROR_CHECK(haus_nvs_init_safe(&nvs));
    const esp_partition_t *running = esp_ota_get_running_partition();

    haus_diag_init(&nano_diag);
    haus_comm_pool_init(&nano_comm_pool);
    haus_conn_pool_init(&nano_conn_pool);
    haus_lifetime_init(&nano_life, true, 180000U);
    haus_mem_profile_init(&nano_mem_profile);
    haus_net_policy_default(&nano_net_policy);
    haus_local_registry_init(&nano_devices);
    haus_backoff_init(&wifi_backoff, 1000U, 60000U);

    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    haus_net_scheduler_init(&nano_sched);
    haus_state_cache_init(&nano_state_cache);
    haus_wifi_rec_init(&nano_wifi_rec, now_ms, 0x77001U, true);
    const esp_timer_create_args_t retry_args = {.callback = on_wifi_retry_timer, .name = "wrec"};
    (void)esp_timer_create(&retry_args, &wifi_retry_timer);
    haus_clock_init(&nano_clock, now_ms, NULL);
    haus_auto_ports_t auto_ports = {
        .ctx = NULL, .read_state = nano_read_state, .dispatch_cmd = nano_dispatch_cmd};
    if (!haus_auto_init(&nano_auto, &nano_clock, &nano_diag, auto_ports)) abort();

    // Bind crash-safe A/B snapshot store to real `state` flash partition and record boot state.
    haus_flash_ops_t state_ops;
    if (haus_esp_state_bind(&nano_state_ctx, &state_ops) &&
        haus_snapshot_init(&nano_store, state_ops, 1U, 1U, 5000ULL, 12U) == HAUS_STORE_OK) {
        uint8_t marker[8];
        uint64_t next_boot = nano_store.active_generation + 1ULL;
        memcpy(marker, &next_boot, sizeof(marker));
        (void)haus_snapshot_commit(&nano_store, now_ms, 1U, marker, sizeof(marker));
    }

    haus_capabilities_t caps = haus_target_capabilities(nvs.nvs_encryption_compiled);
    char caps_json[320];
    if (haus_capabilities_format_json(&caps, caps_json, sizeof(caps_json)) > 0) {
        printf("Haus %s dev %s slot=%s nvs_enc=%u drivers=0x%lx caps=%s\n", caps.product,
               CONFIG_IDF_TARGET, running->label, (unsigned)nvs.nvs_encryption_compiled,
               (unsigned long)HAUS_COMPILED_DRIVER_MASK, caps_json);
    }
    // Phase 78 §51: this design never owns camera workloads; every device-add path must pass
    // haus_local_registry_admit with this mask.
    nano_design_mask = caps.design_mask;
    printf("camera workloads: %s\n",
           haus_design_serves(nano_design_mask, HAUS_CAP_CAMERA_LIVE) ? "served" : "refused");

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    if (!esp_netif_create_default_wifi_sta()) abort();
    ESP_ERROR_CHECK(
        esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi_event, NULL));
    ESP_ERROR_CHECK(
        esp_event_handler_register(IP_EVENT, IP_EVENT_STA_LOST_IP, on_wifi_event, NULL));

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    cfg.nvs_enable = false;
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    boot_ready_ms = (uint32_t)(esp_timer_get_time() / 1000LL);
    report_metrics("boot", (int)HAUS_MEM_STAGE_BOOT);
    ESP_ERROR_CHECK(esp_wifi_start());
#if CONFIG_IDF_TARGET_ESP32P4
    haus_cp_sup_init(&cp_sup, 1U, 30000U, 3U);
    (void)haus_cp_sup_negotiate(&cp_sup, 1U, 2U, 1U, now_ms);
    ESP_ERROR_CHECK(eh_host_peer_data_register(HAUS_HEALTH_RESPONSE, health, NULL));
#endif

    boot_ready_ms = (uint32_t)(esp_timer_get_time() / 1000LL);
    report_metrics("ready", (int)HAUS_MEM_STAGE_WIFI_UP);

    // Event-driven 1 s automation tick timer; network/probes never block critical automation ticks.
    main_task_handle = xTaskGetCurrentTaskHandle();
    esp_timer_handle_t tick_timer = NULL;
    const esp_timer_create_args_t timer_args = {.callback = on_auto_tick_timer, .name = "auto"};
    ESP_ERROR_CHECK(esp_timer_create(&timer_args, &tick_timer));
    ESP_ERROR_CHECK(esp_timer_start_periodic(tick_timer, 1000000ULL));

    uint32_t ticks = 0;
    for (;;) {
        (void)ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1500));
        uint64_t t_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
        (void)haus_clock_advance_mono(&nano_clock, t_ms);
        (void)haus_auto_tick(&nano_auto);
        (void)haus_net_scheduler_pump(&nano_sched, t_ms, 8U);
        if (haus_wifi_rec_lan_ready(&nano_wifi_rec)) {
            size_t r_exec = 0U, r_exp = 0U;
            (void)haus_wifi_rec_drain_batch(&nano_wifi_rec, t_ms, 4U, &r_exec, &r_exp);
        }
        ticks++;
        if ((ticks % 30U) == 0U) {
#if CONFIG_IDF_TARGET_ESP32P4
            probe_coprocessor();
            if (haus_cp_sup_watchdog_tick(&cp_sup, t_ms, cp_sup.session_id + 1U)) {
                printf("mini-net watchdog reset_count=%u\n", (unsigned)cp_sup.consecutive_resets);
            }
#endif
            report_metrics("tick", -1);
        }
    }
}
