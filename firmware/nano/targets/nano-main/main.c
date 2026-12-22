/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Haus Nano / Mini production runtime entry point.
 * Composes the autonomous haus_hub_t over persistent domain & journal flash partitions,
 * real Wi-Fi SoftAP/STA provisioning (NO Bluetooth on Nano), unified local HTTP/WS API
 * (HUB_ROUTES), mDNS Hub advertisement, adaptive polling, and autonomous automations.
 */

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sdkconfig.h"
#include "prod_guards.h"
#if CONFIG_IDF_TARGET_ESP32 || CONFIG_IDF_TARGET_ESP32S3
#include "bootloader_random.h"
#endif
#include "capabilities.h"
#include "drivers.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_netif.h"
#include "esp_ota_ops.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "haus/runtime/hub.h"
#include "matter.h"
#include "matter_loop.h"
#include "mdns.h"
#include "metrics.h"
#include "storage_key.h"
#include "partition.h"
#include "pool.h"
#include "prov.h"
#include "server.h"
#include "tls_client.h"
#include "workers.h"

#if CONFIG_IDF_TARGET_ESP32P4
#include "diagnostics.h"
#include "eh_host_feat_peer_data.h"
#include "hbus.h"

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

static haus_hub_t *g_hub;
static SemaphoreHandle_t g_hub_lock;
static haus_nano_http_t g_http;
static haus_nano_workers_t g_workers;
static haus_esp_block_ctx_t g_domain_ctx;
static haus_esp_block_ctx_t g_journal_ctx;
static uint64_t g_state_gen;
static haus_mem_profile_t g_mem_profile;
static esp_timer_handle_t g_wifi_retry_timer;
static TaskHandle_t g_main_task;
static esp_netif_t *g_sta_netif;
static esp_netif_t *g_ap_netif;
static uint32_t g_boot_ready_ms;
static bool g_sta_started;
static atomic_bool g_prov_notified;
static atomic_uint g_wifi_pending_esc = HAUS_ESC_L1_RETRY;
static atomic_bool g_wifi_reboot_ok;
static atomic_int g_wifi_lost_reason = -1;

#define HAUS_NOTIFY_TICK_BIT (1UL << 0)
#define HAUS_NOTIFY_EVENT_BIT (1UL << 1)
#define HAUS_NOTIFY_MATTER_RESUB_BIT (1UL << 2)
#define HAUS_NOTIFY_WIFI_LOST_BIT (1UL << 3)

static __attribute__((noinline)) void start_wifi_sta_with_creds(void) {
    if (!g_hub) return;
    wifi_config_t wcfg;
    memset(&wcfg, 0, sizeof(wcfg));
    bool configured = false;
    if (g_hub_lock) xSemaphoreTake(g_hub_lock, portMAX_DELAY);
    configured = g_hub->auth.wifi.configured;
    if (configured) {
        strncpy((char *)wcfg.sta.ssid, g_hub->auth.wifi.ssid, sizeof(wcfg.sta.ssid) - 1U);
        strncpy((char *)wcfg.sta.password, g_hub->auth.wifi.password, sizeof(wcfg.sta.password) - 1U);
    }
    if (g_hub_lock) xSemaphoreGive(g_hub_lock);
    if (!configured) return;
    wcfg.sta.threshold.authmode = wcfg.sta.password[0] != '\0' ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wcfg));
    haus_zeroize(&wcfg, sizeof(wcfg));
    if (!g_sta_started) { ESP_ERROR_CHECK(esp_wifi_start()); g_sta_started = true; }
    else (void)esp_wifi_connect();
}

static void on_wifi_provisioned_cb(void);

static __attribute__((noinline)) void start_softap_provisioning(uint64_t now_ms) {
    if (!g_hub) return;
    char ap_ssid[32];
    size_t id_len = strlen(g_hub->auth.identity.hub_id);
    const char *tail = id_len >= 4U ? g_hub->auth.identity.hub_id + id_len - 4U : "0000";
    snprintf(ap_ssid, sizeof(ap_ssid), "Haus-Nano-%s", tail);
    if (haus_nano_prov_start(g_hub, g_hub_lock, &g_http.server, ap_ssid,
                             g_hub->auth.identity.setup_pop, now_ms, on_wifi_provisioned_cb)) {
        g_sta_started = true;
        return;
    }
    /* Fallback: SoftAP WPA2 + AP-bound HTTPS /api/provisioning/wifi with PoP + rate limit (NO BT). */
    (void)haus_auth_begin_softap(&g_hub->auth, now_ms, 900000ULL, false);
    wifi_config_t ap;
    memset(&ap, 0, sizeof(ap));
    strncpy((char *)ap.ap.ssid, ap_ssid, sizeof(ap.ap.ssid) - 1U);
    ap.ap.ssid_len = (uint8_t)strlen((const char *)ap.ap.ssid);
    snprintf((char *)ap.ap.password, sizeof(ap.ap.password), "%s", g_hub->auth.identity.setup_pop);
    ap.ap.max_connection = 2U;
    ap.ap.authmode = WIFI_AUTH_WPA2_PSK;
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap));
    if (!g_sta_started) { ESP_ERROR_CHECK(esp_wifi_start()); g_sta_started = true; }
    printf("haus provisioning softap-https=%s (NO Bluetooth)\n", (const char *)ap.ap.ssid);
}

static void on_wifi_provisioned_cb(void) {
    if (atomic_exchange(&g_prov_notified, true)) return;
    printf("haus wifi provisioned; switching to STA mode\n");
    haus_nano_prov_stop();
    start_wifi_sta_with_creds();
}

static void on_wifi_retry_timer(void *arg) {
    (void)arg;
    if (!g_hub) return;
    const unsigned esc = atomic_exchange(&g_wifi_pending_esc, (unsigned)HAUS_ESC_L1_RETRY);
    const bool reboot_ok = atomic_exchange(&g_wifi_reboot_ok, false);
    if (g_hub_lock) xSemaphoreTake(g_hub_lock, portMAX_DELAY);
    const bool ready = haus_wifi_rec_lan_ready(&g_hub->wifi_rec);
    if (!ready && esc == (unsigned)HAUS_ESC_L4_CONTROLLED_REBOOT && reboot_ok) {
        haus_auth_checkpoint_sessions(&g_hub->auth, (uint64_t)(esp_timer_get_time() / 1000LL));
        if (g_hub_lock) xSemaphoreGive(g_hub_lock);
        esp_restart();
        return;
    }
    if (!ready) (void)haus_wifi_rec_begin_connect(&g_hub->wifi_rec);
    if (g_hub_lock) xSemaphoreGive(g_hub_lock);
    if (ready) return;
    if (esc == (unsigned)HAUS_ESC_L2_NETIF_DHCP_DNS_RESET && g_sta_netif) {
        (void)esp_netif_dhcpc_stop(g_sta_netif);
        (void)esp_netif_dhcpc_start(g_sta_netif);
        (void)esp_wifi_connect();
    } else if (esc >= (unsigned)HAUS_ESC_L3_WIFI_REINIT) {
        (void)esp_wifi_stop();
        (void)esp_wifi_start();
    } else {
        (void)esp_wifi_connect();
    }
}

static void on_wifi_event(void *arg, esp_event_base_t base, int32_t id, void *data) {
    (void)arg;
    if (!g_hub) return;
    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    if (g_hub_lock) xSemaphoreTake(g_hub_lock, portMAX_DELAY);
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        const bool do_connect = g_hub->auth.wifi.configured;
        if (do_connect) (void)haus_wifi_rec_begin_connect(&g_hub->wifi_rec);
        if (g_hub_lock) xSemaphoreGive(g_hub_lock);
        if (do_connect) (void)esp_wifi_connect();
        return;
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_CONNECTED) {
        (void)haus_wifi_rec_on_associated(&g_hub->wifi_rec);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *ev = (wifi_event_sta_disconnected_t *)data;
        haus_rec_reason_t reason = HAUS_REC_REASON_UNKNOWN;
        if (ev && (ev->reason == WIFI_REASON_AUTH_FAIL || ev->reason == WIFI_REASON_HANDSHAKE_TIMEOUT))
            reason = HAUS_REC_REASON_AUTH_FAIL;
        else if (ev && ev->reason == WIFI_REASON_BEACON_TIMEOUT) reason = HAUS_REC_REASON_BEACON_TIMEOUT;
        else if (ev && ev->reason == WIFI_REASON_NO_AP_FOUND) reason = HAUS_REC_REASON_AP_GONE;
        // Defer teardown (MQTT/ESPHome/HAP TLS closes) off the 2.5 KiB sys_evt stack onto app_main.
        atomic_store(&g_wifi_lost_reason, (int)reason);
        if (g_main_task) (void)xTaskNotify(g_main_task, HAUS_NOTIFY_WIFI_LOST_BIT, eSetBits);
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *ip = (ip_event_got_ip_t *)data;
        haus_hub_on_wifi_got_ip(g_hub, now_ms, true);
        atomic_store(&g_wifi_pending_esc, (unsigned)HAUS_ESC_L1_RETRY);
        atomic_store(&g_wifi_reboot_ok, false);
        if (g_wifi_retry_timer) (void)esp_timer_stop(g_wifi_retry_timer);
        char hub_id[sizeof(g_hub->auth.identity.hub_id)];
        char home_id[sizeof(g_hub->auth.identity.home_id)];
        char prod[32];
        char fp[sizeof(g_hub->auth.identity.tls_fingerprint)];
        memcpy(hub_id, g_hub->auth.identity.hub_id, sizeof(hub_id));
        memcpy(home_id, g_hub->auth.identity.home_id, sizeof(home_id));
        strncpy(prod, g_hub->caps.product, sizeof(prod) - 1U);
        prod[sizeof(prod) - 1U] = '\0';
        memcpy(fp, g_hub->auth.identity.tls_fingerprint, sizeof(fp));
        const uint32_t crev = g_hub->caps_rev;
        if (g_hub_lock) xSemaphoreGive(g_hub_lock);
        if (ip) {
            haus_nano_mdns_start(hub_id, home_id, prod, fp, crev, ip->ip_info.ip.addr, HAUS_NANO_HTTPS_PORT, now_ms);
        }
#if defined(HAUS_ENABLE_MATTER)
        haus_matter_request_resubscribe(true);
#endif
        return;
    } else if (base == IP_EVENT && id == IP_EVENT_GOT_IP6) {
        if (g_hub_lock) xSemaphoreGive(g_hub_lock);
#if defined(HAUS_ENABLE_MATTER)
        haus_matter_request_resubscribe(true);
#endif
        return;
    } else if (base == IP_EVENT && id == IP_EVENT_STA_LOST_IP) {
        atomic_store(&g_wifi_lost_reason, (int)HAUS_REC_REASON_IP_LOST);
        if (g_hub_lock) xSemaphoreGive(g_hub_lock);
        if (g_main_task) (void)xTaskNotify(g_main_task, HAUS_NOTIFY_WIFI_LOST_BIT, eSetBits);
        haus_nano_mdns_goodbye();
        return;
    }
    if (g_hub_lock) xSemaphoreGive(g_hub_lock);
}

static void on_tick_timer(void *arg) { (void)arg; if (g_main_task) (void)xTaskNotify(g_main_task, HAUS_NOTIFY_TICK_BIT, eSetBits); }

static void on_hub_event_wake(void *ctx) { (void)ctx; if (g_main_task) (void)xTaskNotify(g_main_task, HAUS_NOTIFY_EVENT_BIT, eSetBits); }

static __attribute__((noinline)) void report_metrics(const char *phase, int stage_idx) {
    if (!g_hub) return;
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
    m.boot_time_ms = g_boot_ready_ms;
    haus_heap_thresholds_t thr = haus_default_heap_thresholds(m.free_psram_bytes > 0U);
    uint32_t boot_count = 0U;
    uint64_t journal_head = 0U;
    const char *wifi_name = "UNKNOWN";
    if (g_hub_lock) xSemaphoreTake(g_hub_lock, portMAX_DELAY);
    m.active_rules = haus_auto_active_rule_count(&g_hub->automations);
    m.active_devices = g_hub->devices.count;
    m.queue_drops = g_hub->automations.queue_drops + g_hub->event_stats.queue_overflows;
    m.degrade_level = haus_eval_degradation(&m, &thr);
    haus_net_scheduler_set_degrade(&g_hub->sched, m.degrade_level);
    boot_count = g_hub->boot_count;
    wifi_name = haus_wifi_rec_state_name(g_hub->wifi_rec.state);
    journal_head = g_hub->journal.stats.head_seq;
    if (g_hub_lock) xSemaphoreGive(g_hub_lock);
    if (stage_idx >= 0 && stage_idx < (int)HAUS_MEM_STAGE_COUNT) {
        haus_mem_profile_record(&g_mem_profile, (haus_mem_stage_t)stage_idx, &m,
                                (uint64_t)(esp_timer_get_time() / 1000LL));
    }
    uint64_t state_gen = g_state_gen ? g_state_gen : (uint64_t)boot_count;
    printf(
        "haus metrics phase=%s free=%lu min=%lu largest=%lu frag=%u psram=%lu hwm=%lu boot_ms=%lu "
        "degrade=%u boots=%lu devs=%lu rules=%lu wifi=%s journal=%lu state_gen=%lu\n",
        phase, (unsigned long)m.free_internal_bytes, (unsigned long)m.min_free_internal_bytes,
        (unsigned long)m.largest_free_block_bytes, (unsigned)m.fragmentation_pct,
        (unsigned long)m.free_psram_bytes, (unsigned long)m.main_stack_hwm_bytes,
        (unsigned long)m.boot_time_ms, (unsigned)m.degrade_level,
        (unsigned long)boot_count, (unsigned long)m.active_devices,
        (unsigned long)m.active_rules, wifi_name,
        (unsigned long)journal_head, (unsigned long)state_gen);
}

static __attribute__((noinline)) void nano_boot_hub_and_banner(uint64_t now_ms) {
    haus_nvs_posture_t nvs;
    ESP_ERROR_CHECK(haus_nvs_init_safe(&nvs));
    const esp_partition_t *running = esp_ota_get_running_partition();
    haus_mem_profile_init(&g_mem_profile);

    // Allocate haus_hub_t on heap (or PSRAM on S3/P4) to preserve classic ESP32 .bss budget.
    uint32_t alloc_caps = heap_caps_get_free_size(MALLOC_CAP_SPIRAM) > sizeof(haus_hub_t) * 2U
                              ? (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
                              : (MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    g_hub = (haus_hub_t *)heap_caps_calloc(1U, sizeof(haus_hub_t), alloc_caps);
    if (!g_hub) abort();
    g_hub_lock = xSemaphoreCreateMutex();

    haus_hub_config_t hcfg;
    memset(&hcfg, 0, sizeof(hcfg));
    (void)haus_esp_domain_bind(&g_domain_ctx, &hcfg.domain_flash);
    (void)haus_esp_journal_bind(&g_journal_ctx, &hcfg.journal_flash);
#if defined(HAUS_PROD_BUILD) && HAUS_PROD_BUILD
    hcfg.trust_domain = HAUS_DOMAIN_PROD;
    hcfg.nvs_encrypted = nvs.nvs_encryption_compiled;
#else
    hcfg.trust_domain = nvs.nvs_encryption_compiled ? HAUS_DOMAIN_PROD : HAUS_DOMAIN_DEV;
    hcfg.nvs_encrypted = nvs.nvs_encryption_compiled;
#endif
    if (!load_or_create_storage_key(hcfg.storage_key, hcfg.nvs_encrypted, hcfg.trust_domain)) abort();
    hcfg.on_live = haus_nano_live_broadcast;
    hcfg.live_ctx = &g_http;
    hcfg.tls_client_create = haus_nano_tls_client_create;
    hcfg.tls_client_destroy = haus_nano_tls_client_destroy;
    hcfg.tls_client_pending = haus_nano_tls_client_pending;

    if (!haus_hub_boot(g_hub, &hcfg, now_ms)) {
        haus_zeroize(hcfg.storage_key, sizeof(hcfg.storage_key));
        haus_ota_boot_confirm(false);
        abort();
    }
    haus_zeroize(hcfg.storage_key, sizeof(hcfg.storage_key));

    // Preserve legacy A/B snapshot boot counter compatibility on `state` partition, then release
    // the temporary snapshot store (~688 B heap) immediately after committing the boot marker.
    haus_esp_state_ctx_t state_ctx;
    memset(&state_ctx, 0, sizeof(state_ctx));
    haus_flash_ops_t state_ops;
    haus_snapshot_store_t *legacy_store = (haus_snapshot_store_t *)calloc(1U, sizeof(*legacy_store));
    if (legacy_store) {
        if (haus_esp_state_bind(&state_ctx, &state_ops) &&
            haus_snapshot_init(legacy_store, state_ops, 1U, 1U, 5000ULL, 12U) == HAUS_STORE_OK) {
            uint8_t marker[8];
            uint64_t next_boot = legacy_store->active_generation + 1ULL;
            memcpy(marker, &next_boot, sizeof(marker));
            (void)haus_snapshot_commit(legacy_store, now_ms, 1U, marker, sizeof(marker));
            g_state_gen = legacy_store->active_generation;
        }
        free(legacy_store);
    }

    char *caps_json = (char *)malloc(HAUS_CAPS_JSON_MAX);
    if (caps_json && haus_capabilities_format_json(&g_hub->caps, caps_json, HAUS_CAPS_JSON_MAX) > 0) {
        printf("Haus %s %s %s slot=%s hub=%s nvs_enc=%u drivers=0x%lx caps=%s\n", g_hub->caps.product,
               hcfg.trust_domain == HAUS_DOMAIN_PROD ? "prod" : "dev", CONFIG_IDF_TARGET,
               running ? running->label : "none", g_hub->auth.identity.hub_id,
               (unsigned)nvs.nvs_encryption_compiled, (unsigned long)HAUS_COMPILED_DRIVER_MASK,
               caps_json);
    }
    free(caps_json);
}

static __attribute__((noinline)) void nano_init_wifi_and_matter(void) {
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    g_sta_netif = esp_netif_create_default_wifi_sta();
    if (!g_sta_netif) abort();
    g_ap_netif = esp_netif_create_default_wifi_ap();
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_GOT_IP6, on_wifi_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_LOST_IP, on_wifi_event, NULL));

    const esp_timer_create_args_t retry_args = {.callback = on_wifi_retry_timer, .name = "wrec"};
    (void)esp_timer_create(&retry_args, &g_wifi_retry_timer);

    wifi_init_config_t winit = WIFI_INIT_CONFIG_DEFAULT();
    winit.nvs_enable = false;
    ESP_ERROR_CHECK(esp_wifi_init(&winit));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));

#if defined(HAUS_ENABLE_MATTER)
    haus_matter_loop_init(g_main_task, HAUS_NOTIFY_EVENT_BIT);
    uint64_t matter_fabric_id = 0U;
    uint64_t matter_node_id = 0U;
    if (haus_hub_matter_fabric_get_or_create(g_hub, &matter_fabric_id, &matter_node_id) &&
        haus_esp_matter_init(&g_hub->matter, matter_fabric_id, matter_node_id)) {
        if (g_hub->matter.set_event_callback) {
            g_hub->matter.set_event_callback(g_hub->matter.ctx, haus_on_matter_event, g_hub);
        }
        printf("haus matter controller ready fabric=%08lx%08lx node=%08lx%08lx (NO-BT on-network)\n",
               (unsigned long)(matter_fabric_id >> 32), (unsigned long)(matter_fabric_id & 0xffffffffUL),
               (unsigned long)(matter_node_id >> 32), (unsigned long)(matter_node_id & 0xffffffffUL));
    }
#endif
}

void app_main(void) {
    g_main_task = xTaskGetCurrentTaskHandle();
    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    haus_device_tls_t tls = {0};
    // ESP-IDF disables its bootloader entropy source before handing off to the application.
    // Keep SAR active while creating identities, then release it before RF initialization.
#if CONFIG_IDF_TARGET_ESP32 || CONFIG_IDF_TARGET_ESP32S3
    bootloader_random_enable();
#endif
    nano_boot_hub_and_banner(now_ms);
    const bool tls_ready = haus_device_tls_load_or_create(g_hub, &tls);
#if CONFIG_IDF_TARGET_ESP32 || CONFIG_IDF_TARGET_ESP32S3
    bootloader_random_disable();
#endif
    g_hub->on_event_wake = on_hub_event_wake;
    nano_init_wifi_and_matter();

    g_boot_ready_ms = (uint32_t)(esp_timer_get_time() / 1000LL);
    report_metrics("boot", (int)HAUS_MEM_STAGE_BOOT);

    const bool workers_ok = haus_nano_workers_start(&g_workers, g_hub, g_hub_lock);
    if (!workers_ok) printf("haus execution workers degraded\n");
    const bool http_ok = tls_ready && haus_nano_http_start(&g_http, g_hub, g_hub_lock, g_ap_netif, on_wifi_provisioned_cb, &tls);
    haus_device_tls_free(&tls);
    if (!http_ok) printf("haus security: HTTPS unavailable\n");
    haus_ota_boot_confirm(http_ok && workers_ok);
    if (g_hub->auth.wifi.configured) start_wifi_sta_with_creds();
    else start_softap_provisioning(now_ms);

#if CONFIG_IDF_TARGET_ESP32P4
    haus_cp_sup_init(&cp_sup, 1U, 30000U, 3U);
    (void)haus_cp_sup_negotiate(&cp_sup, 1U, 2U, 1U, now_ms);
    ESP_ERROR_CHECK(eh_host_peer_data_register(HAUS_HEALTH_RESPONSE, health, NULL));
#endif

    g_boot_ready_ms = (uint32_t)(esp_timer_get_time() / 1000LL);
    report_metrics("ready", (int)HAUS_MEM_STAGE_WIFI_UP);

    esp_timer_handle_t tick_timer = NULL;
    const esp_timer_create_args_t timer_args = {.callback = on_tick_timer, .name = "auto"};
    ESP_ERROR_CHECK(esp_timer_create(&timer_args, &tick_timer));
    ESP_ERROR_CHECK(esp_timer_start_periodic(tick_timer, 1000000ULL));

    uint32_t ticks = 0;
    for (;;) {
        uint32_t notify_bits = 0U;
        (void)xTaskNotifyWait(0U, HAUS_NOTIFY_TICK_BIT | HAUS_NOTIFY_EVENT_BIT | HAUS_NOTIFY_MATTER_RESUB_BIT |
                              HAUS_NOTIFY_WIFI_LOST_BIT, &notify_bits, pdMS_TO_TICKS(1500));
        const bool is_tick = (notify_bits == 0U) || ((notify_bits & HAUS_NOTIFY_TICK_BIT) != 0U);
        const int lost_r = atomic_exchange(&g_wifi_lost_reason, -1);
        uint64_t t_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
        bool wake_workers = false;
        bool prov_expired = false;
        if (g_hub_lock) xSemaphoreTake(g_hub_lock, portMAX_DELAY);
        if (lost_r >= 0) {
            haus_wifi_rec_decision_t dec = haus_hub_on_wifi_lost(g_hub, (haus_rec_reason_t)lost_r, t_ms);
            atomic_store(&g_wifi_pending_esc, (unsigned)dec.escalation);
            atomic_store(&g_wifi_reboot_ok, dec.reboot_allowed);
            if (g_wifi_retry_timer && g_hub->auth.wifi.configured) {
                (void)esp_timer_stop(g_wifi_retry_timer);
                (void)esp_timer_start_once(g_wifi_retry_timer, (uint64_t)dec.next_retry_delay_ms * 1000ULL);
            }
        }
#if defined(HAUS_ENABLE_MATTER)
        haus_matter_drain_events_locked(g_hub, t_ms);
#endif
        (void)haus_hub_drain_events(g_hub, t_ms);
        if (is_tick) {
            (void)haus_hub_hap_poll_events(g_hub, t_ms);
            (void)haus_hub_tick_enqueue(g_hub, t_ms, 4U);
            haus_live_retry(&g_http);
            haus_nano_workers_update_resources_locked(&g_workers, t_ms);
            prov_expired = g_nano_prov.active &&
                           g_hub->auth.prov_state != HAUS_PROV_SOFTAP_ACTIVE &&
                           g_hub->auth.prov_state != HAUS_PROV_RECOVERY_SOFTAP;
        }
        wake_workers = g_hub->exec && g_hub->exec->stats.queued > 0U;
        if (g_hub_lock) xSemaphoreGive(g_hub_lock);
        if (wake_workers) haus_nano_workers_wake(&g_workers);
#if defined(HAUS_ENABLE_MATTER)
        if (is_tick || ((notify_bits & HAUS_NOTIFY_MATTER_RESUB_BIT) != 0U)) {
            haus_matter_watchdog_tick(g_hub, g_hub_lock, t_ms);
        }
#endif
        if (!is_tick) continue;
        if (prov_expired) haus_nano_prov_stop();
        haus_nano_mdns_poll(g_hub, g_hub_lock, t_ms);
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
