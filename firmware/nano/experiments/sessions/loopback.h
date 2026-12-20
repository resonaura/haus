/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

// Included only in the temporary esp-emu build. Both ends consume the same
// internal heap and lwIP descriptor table. No test code in the shipping image.
#include "esp_tls.h"
#include "lwip/sockets.h"
#include <errno.h>
#include "mbedtls/base64.h"

static atomic_uint probe_failures;

static void probe_alloc_failed(size_t bytes, uint32_t caps, const char *where) {
    (void)bytes;
    (void)caps;
    (void)where;
    atomic_fetch_add(&probe_failures, 1U);
}

static void report_session(const char *step, unsigned count, int status, int64_t start) {
    const uint32_t caps = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
    xSemaphoreTake(g_http.ws_lock, portMAX_DELAY);
    const uint32_t stack = g_http.requests[0].stack_free;
    xSemaphoreGive(g_http.ws_lock);
    printf("probe step=%s count=%u status=%d free=%u min=%u largest=%u worker=%u elapsed_ms=%u alloc_failed=%u\n",
           step, count, status, (unsigned)heap_caps_get_free_size(caps),
           (unsigned)heap_caps_get_minimum_free_size(caps), (unsigned)heap_caps_get_largest_free_block(caps),
           (unsigned)stack, (unsigned)((esp_timer_get_time() - start) / 1000LL), atomic_load(&probe_failures));
}

static bool probe_claim(haus_session_creds_t *creds, unsigned index) {
    char client[16];
    snprintf(client, sizeof client, "loop-%u", index);
    char id[HAUS_AUTH_ID_MAX], nonce[HAUS_AUTH_NONCE_HEX+1], grant[HAUS_AUTH_ID_MAX];
    const uint64_t now = esp_timer_get_time() / 1000;
    xSemaphoreTake(g_hub_lock, portMAX_DELAY);
    haus_hub_auth_t *a = &g_hub->auth;
    bool ok = haus_auth_open_challenge(a, now, "Loopback", false, HAUS_ROLE_NONE, id, NULL, nonce) &&
              (!index || (haus_auth_authenticate(a, now, creds[0].session_token) &&
                          haus_auth_decide_challenge(a, id, true, HAUS_ROLE_MEMBER))) &&
              haus_auth_confirm_challenge(a, now, id, index ? a->challenge.code : NULL, a->identity.setup_pop, nonce, client, "Loopback",
                                          a->identity.home_id, a->identity.hub_id, grant, NULL) &&
              haus_auth_pair(a, now, grant, &creds[index], NULL);
    xSemaphoreGive(g_hub_lock);
    return ok;
}

static int probe_request(esp_tls_t *conn, const char *token, bool live) {
    unsigned char bytes[16], key[25] = {0};
    size_t written = 0;
    esp_fill_random(bytes, sizeof bytes);
    if (mbedtls_base64_encode(key, sizeof key, &written, bytes, sizeof bytes) != 0) return -1;
    char buffer[768];
    const int size = snprintf(buffer, sizeof buffer,
        "GET %s HTTP/1.1\r\nHost: %s\r\nAuthorization: Bearer %s\r\n%s%s%s\r\n",
        live ? "/api/live" : "/api/sync/snapshot?stream=config", g_hub->auth.identity.hub_id, token,
        live ? "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " : "",
        live ? (const char *)key : "", live ? "\r\n" : "");
    int status = 0;
    if (size > 0 && size < sizeof buffer && esp_tls_conn_write(conn, buffer, size) == size) {
        int used = 0;
        while (used < sizeof buffer - 1U) {
            int n = esp_tls_conn_read(conn, buffer + used, sizeof buffer - used - 1U);
            if (n <= 0) break;
            used += n;
            buffer[used] = 0;
            char *body = strstr(buffer, "\r\n\r\n");
            if (!body) continue;
            char *length = strstr(buffer, "Content-Length: ");
            if (!live && (!length || used < (body + 4 - buffer) + atoi(length + 16))) continue;
            if (strncmp(buffer, "HTTP/1.1 ", 9) == 0) status = atoi(buffer + 9);
            break;
        }
    }
    haus_zeroize(buffer, sizeof buffer);
    return status;
}

static bool read_all(esp_tls_t *peer, unsigned char *dest, size_t remaining) {
    while (remaining) {
        const int n = esp_tls_conn_read(peer, dest, remaining);
        if (n <= 0 || (size_t)n > remaining) return false;
        dest += n;
        remaining -= (size_t)n;
    }
    return true;
}

static bool probe_event(esp_tls_t *peer) {
    unsigned char header[2];
    if (!read_all(peer, header, 2) || header[0] != 0x81 || header[1] > 126U) return false;
    size_t length = header[1];
    if (length == 126U) {
        if (!read_all(peer, header, 2)) return false;
        length = ((size_t)header[0] << 8) | header[1];
    }
    unsigned char payload[257] = {0};
    return length < sizeof payload && read_all(peer, payload, length) &&
           strstr((const char *)payload, "state.delta") && strstr((const char *)payload, "probe");
}

static void probe_loopback(void *context) {
    (void)context;
    ESP_ERROR_CHECK(heap_caps_register_failed_alloc_callback(probe_alloc_failed));
    haus_session_creds_t creds[4] = {0};
    const int64_t start = esp_timer_get_time();
    bool paired = true;
    for (unsigned i = 0; i < 4 && paired; ++i) paired = probe_claim(creds, i);
    report_session("claim", 0, paired, start);
    esp_tls_cfg_t config = {
        .cacert_buf = g_http.tls.cert_der, .cacert_bytes = g_http.tls.cert_len,
        .common_name = g_hub->auth.identity.hub_id, .timeout_ms = 6000,
    };
    // The emulator never connects outside loopback. The peer must present the
    // freshly generated certificate and matching Hub name.
    for (unsigned trial = 0; paired && trial < 3; ++trial) {
        esp_tls_t *peers[4] = {0};
        for (unsigned i = 0; i < 4; i++) {
            const int64_t begin = esp_timer_get_time();
            esp_tls_t *peer = peers[i] = esp_tls_init();
            int rc = peer ? esp_tls_conn_new_sync("127.0.0.1", 9, HAUS_NANO_HTTPS_PORT, &config, peer) : -1;
            report_session("handshake", i + 1, rc, begin);
            if (rc != 1) {
                int fd = lwip_socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
                const int exhausted = fd < 0 && (errno == EMFILE || errno == ENFILE);
                if (fd >= 0) lwip_close(fd);
                report_session("no_fd", i + 1, exhausted, begin);
                break;
            }
            const bool live = trial == 1 && i < HAUS_NANO_MAX_WS_CLIENTS;
            const bool invalid = trial == 2 && i == 0;
            int status = probe_request(peer, invalid ? "" : creds[i].session_token, live);
            vTaskDelay(pdMS_TO_TICKS(100));
            report_session(live ? "live" : invalid ? "unauthorized" : "snapshot", i + 1, status, begin);
            if (status != (live ? 101 : invalid ? 401 : 200)) break;
            if (live) {
                const int64_t signal = esp_timer_get_time();
                haus_nano_live_broadcast(&g_http, HAUS_LIVE_STATE_DELTA, 1, "probe");
                for (unsigned j = 0; j <= i; ++j) {
                    const int ok = probe_event(peers[j]);
                    report_session("event", j + 1, ok, signal);
                }
            }
        }
        for (unsigned i = 0; i < 4; i++) if (peers[i]) esp_tls_conn_destroy(peers[i]);
        vTaskDelay(pdMS_TO_TICKS(11000));
        report_session("released", trial + 1, 0, start);
    }
    haus_zeroize(&creds, sizeof creds);
    report_session("done", 0, 0, start);
    vTaskDelete(NULL);
}
