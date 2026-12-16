/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Secure SoftAP Wi-Fi provisioning over ESP-IDF Protocomm Security 2 (SRP6a + AES-GCM, NO BLE)
 * for Haus Nano/Mini (Wave 1 §6.1). Derives a fresh CSPRNG salt + 3072-bit SRP6a verifier from
 * the Hub's unique per-device setup_pop, shares the active HTTPS server handle so credentials
 * are never sent over plaintext HTTP, persists received Wi-Fi credentials encrypted in
 * haus_domain_store_t, and enforces bounded provisioning window expiry.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sdkconfig.h"
#include "esp_event.h"
#include "esp_timer.h"
#include "haus/crypto/sha256.h"
#include "haus/runtime/hub.h"
#if defined(CONFIG_ESP_WIFI_ENABLED) || defined(CONFIG_ESP_HOST_WIFI_ENABLED)
#include "esp_srp.h"
#include "wifi_provisioning/manager.h"
#include "wifi_provisioning/scheme_softap.h"
#endif

#if defined(CONFIG_ESP_WIFI_ENABLED) || defined(CONFIG_ESP_HOST_WIFI_ENABLED)
#define HAUS_PROV_SRP_USER "haus"
#define HAUS_PROV_SRP_SALT_LEN 16

typedef struct {
    haus_hub_t *hub;
    SemaphoreHandle_t lock;
    bool active;
    char *srp_salt;
    char *srp_verifier;
    wifi_prov_security2_params_t sec2;
    void (*on_provisioned)(void);
} haus_nano_prov_t;

static haus_nano_prov_t g_nano_prov;

static void haus_nano_prov_cleanup_sec2(haus_nano_prov_t *p) {
    if (!p) return;
    if (p->srp_verifier) {
        haus_zeroize(p->srp_verifier, p->sec2.verifier_len);
        free(p->srp_verifier);
        p->srp_verifier = NULL;
    }
    if (p->srp_salt) {
        haus_zeroize(p->srp_salt, p->sec2.salt_len);
        free(p->srp_salt);
        p->srp_salt = NULL;
    }
    memset(&p->sec2, 0, sizeof(p->sec2));
}

static void haus_nano_prov_stop(void) {
    if (!g_nano_prov.active) return;
    wifi_prov_mgr_stop_provisioning();
    wifi_prov_mgr_deinit();
    haus_nano_prov_cleanup_sec2(&g_nano_prov);
    g_nano_prov.active = false;
    printf("haus provisioning protocomm-sec2 stopped\n");
}

static void haus_nano_prov_event_cb(void *user_data, wifi_prov_cb_event_t event, void *event_data) {
    haus_nano_prov_t *p = (haus_nano_prov_t *)user_data;
    if (!p || !p->hub) return;
    if (event == WIFI_PROV_CRED_RECV && event_data != NULL) {
        const wifi_sta_config_t *sta = (const wifi_sta_config_t *)event_data;
        char ssid[HAUS_AUTH_SSID_MAX + 1U];
        char pass[HAUS_AUTH_PASS_MAX + 1U];
        memset(ssid, 0, sizeof(ssid));
        memset(pass, 0, sizeof(pass));
        memcpy(ssid, sta->ssid, HAUS_AUTH_SSID_MAX);
        memcpy(pass, sta->password, HAUS_AUTH_PASS_MAX);
        uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
        bool ok = false;
        if (p->lock) xSemaphoreTake(p->lock, portMAX_DELAY);
        /* Authenticated via Protocomm Security 2 SRP6a PoP -> persist encrypted in domain store. */
        ok = haus_auth_provision_wifi(&p->hub->auth, ssid, pass, p->hub->auth.identity.setup_pop,
                                      false, now_ms, NULL);
        if (ok) haus_wifi_rec_set_provisioned(&p->hub->wifi_rec, true);
        if (p->lock) xSemaphoreGive(p->lock);
        haus_zeroize(pass, sizeof(pass));
        if (ok) {
            printf("haus protocomm-sec2 credentials persisted encrypted for ssid=%s\n", ssid);
        }
    } else if (event == WIFI_PROV_CRED_SUCCESS) {
        printf("haus protocomm-sec2 wifi verified; closing SoftAP\n");
        if (p->on_provisioned) p->on_provisioned();
    } else if (event == WIFI_PROV_END) {
        haus_nano_prov_cleanup_sec2(p);
        p->active = false;
    }
}

/* https_server_handle MUST be `&httpd_handle_t` (pointer to httpd_handle_t), as required by protocomm_httpd. */
static __attribute__((noinline)) bool haus_nano_prov_start(haus_hub_t *hub, SemaphoreHandle_t lock, void *https_server_handle_ptr,
                                 const char *ap_ssid, const char *ap_pass, uint64_t now_ms,
                                 void (*on_provisioned)(void)) {
    if (!hub || !ap_ssid || !ap_pass) return false;
    if (g_nano_prov.active) return true;
    memset(&g_nano_prov, 0, sizeof(g_nano_prov));
    g_nano_prov.hub = hub;
    g_nano_prov.lock = lock;
    g_nano_prov.on_provisioned = on_provisioned;

    if (!haus_auth_begin_softap(&hub->auth, now_ms, 900000ULL, false)) return false;

    int verifier_len = 0;
    esp_err_t srp_err = esp_srp_gen_salt_verifier(
        HAUS_PROV_SRP_USER, (int)strlen(HAUS_PROV_SRP_USER), hub->auth.identity.setup_pop,
        (int)strlen(hub->auth.identity.setup_pop), &g_nano_prov.srp_salt, HAUS_PROV_SRP_SALT_LEN,
        &g_nano_prov.srp_verifier, &verifier_len);
    if (srp_err != ESP_OK || !g_nano_prov.srp_salt || !g_nano_prov.srp_verifier || verifier_len <= 0) {
        haus_nano_prov_cleanup_sec2(&g_nano_prov);
        return false;
    }
    g_nano_prov.sec2.salt = g_nano_prov.srp_salt;
    g_nano_prov.sec2.salt_len = HAUS_PROV_SRP_SALT_LEN;
    g_nano_prov.sec2.verifier = g_nano_prov.srp_verifier;
    g_nano_prov.sec2.verifier_len = (uint16_t)verifier_len;

    if (https_server_handle_ptr != NULL) {
        wifi_prov_scheme_softap_set_httpd_handle(https_server_handle_ptr);
    }
    wifi_prov_mgr_config_t mcfg = {
        .scheme = wifi_prov_scheme_softap,
        .scheme_event_handler = WIFI_PROV_EVENT_HANDLER_NONE,
        .app_event_handler = {.event_cb = haus_nano_prov_event_cb, .user_data = &g_nano_prov},
        .wifi_prov_conn_cfg = {.wifi_conn_attempts = 5U},
    };
    if (wifi_prov_mgr_init(mcfg) != ESP_OK) {
        haus_nano_prov_cleanup_sec2(&g_nano_prov);
        return false;
    }
    if (wifi_prov_mgr_start_provisioning(WIFI_PROV_SECURITY_2, &g_nano_prov.sec2, ap_ssid,
                                         ap_pass) != ESP_OK) {
        wifi_prov_mgr_deinit();
        haus_nano_prov_cleanup_sec2(&g_nano_prov);
        return false;
    }
    g_nano_prov.active = true;
    printf("haus provisioning protocomm-sec2 softap=%s (NO Bluetooth)\n", ap_ssid);
    return true;
}
#else
typedef struct {
    bool active;
} haus_nano_prov_t;
static haus_nano_prov_t g_nano_prov = {false};
static void haus_nano_prov_stop(void) { g_nano_prov.active = false; }
/* https_server_handle MUST be `&httpd_handle_t` (pointer to httpd_handle_t), as required by protocomm_httpd. */
static __attribute__((noinline)) bool haus_nano_prov_start(haus_hub_t *hub, SemaphoreHandle_t lock, void *https_server_handle_ptr,
                                 const char *ap_ssid, const char *ap_pass, uint64_t now_ms,
                                 void (*on_provisioned)(void)) {
    (void)hub;
    (void)lock;
    (void)https_server_handle_ptr;
    (void)ap_ssid;
    (void)ap_pass;
    (void)now_ms;
    (void)on_provisioned;
    /* ESP-IDF v5.5.4 wifi_provisioning omits manager/softap on ESP_WIFI_REMOTE targets (P4);
     * caller uses WPA2-PSK SoftAP + AP-bound HTTPS /api/provisioning/wifi with PoP + rate limit. */
    return false;
}
#endif
