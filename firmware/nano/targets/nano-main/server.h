/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESP-IDF HTTPS & WSS server adapter for Haus Nano/Mini (Wave 1 §6).
 * Serves all /api/ routes and /api/live WebSocket exclusively over TLS (port 443) using the
 * Hub's persistent device-bound ECDSA P-256 certificate. Verifies AP-interface subnet origin
 * for SoftAP provisioning requests and restricts pairing notifications on WSS strictly to
 * authenticated admin clients.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "esp_https_server.h"
#include "esp_heap_caps.h"
#include <stdatomic.h>
#include "esp_netif.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "haus/api/router.h"
#include "haus/crypto/sha256.h"
#include "haus/runtime/hub.h"
#include "lwip/sockets.h"
#include "tls_cert.h"

#define HAUS_NANO_MAX_WS_CLIENTS 3U // reserve one of four sockets for HTTPS
#define HAUS_NANO_HTTPS_PORT 443U

#define HAUS_REQUEST_CAP HAUS_EXEC_DEFAULT_WORKERS
typedef struct {
    TaskHandle_t task;
    httpd_req_t *req;
    uint32_t stack_free;
    bool unauth;
} haus_http_slot_t;

typedef struct {
    int fd;
    uint8_t token_hash[HAUS_SHA256_BYTES];
    uint32_t id;
    haus_live_event_kind_t kind;
    uint8_t keepalive_tick;
    bool admin, scheduled, dirty, resync, keepalive_queued;
    char detail[HAUS_AUTH_ID_MAX];
} haus_live_slot_t;

typedef struct {
    haus_hub_t *hub;
    SemaphoreHandle_t lock;
    SemaphoreHandle_t ws_lock;
    httpd_handle_t server;
    esp_netif_t *ap_netif;
    haus_device_tls_t tls;
    haus_http_slot_t requests[HAUS_REQUEST_CAP];
    haus_live_slot_t clients[HAUS_NANO_MAX_WS_CLIENTS];
    uint32_t rejected;
    atomic_uint completion_errors;
    uint8_t unauth_workers;
    bool pq_busy;
    void (*on_wifi_provisioned)(void);
} haus_nano_http_t;

static haus_nano_http_t *g_nano_http;

#include "live.h"

static bool haus_sockaddr_ipv4(const struct sockaddr_storage *addr, uint32_t *out_v4) {
    if (addr->ss_family == AF_INET) {
        *out_v4 = ((const struct sockaddr_in *)addr)->sin_addr.s_addr;
        return true;
    }
    if (addr->ss_family == AF_INET6) {
        const uint8_t *b = ((const struct sockaddr_in6 *)addr)->sin6_addr.s6_addr;
        static const uint8_t v4mapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
        if (memcmp(b, v4mapped, sizeof(v4mapped)) != 0) return false;
        memcpy(out_v4, b + 12U, 4U);
        return true;
    }
    return false;
}

/* Genuine AP-interface binding: requires SoftAP netif up, local socket bound to AP IP, and peer in AP subnet. */
static bool haus_nano_peer_is_softap(const haus_nano_http_t *s, httpd_req_t *r) {
    if (!s || !s->ap_netif || !r || !esp_netif_is_netif_up(s->ap_netif)) return false;
    esp_netif_ip_info_t ap_ip;
    memset(&ap_ip, 0, sizeof(ap_ip));
    if (esp_netif_get_ip_info(s->ap_netif, &ap_ip) != ESP_OK || ap_ip.ip.addr == 0U ||
        ap_ip.netmask.addr == 0U)
        return false;
    int fd = httpd_req_to_sockfd(r);
    struct sockaddr_storage local_addr, peer_addr;
    socklen_t local_len = sizeof(local_addr), peer_len = sizeof(peer_addr);
    uint32_t local_v4 = 0U, peer_v4 = 0U;
    if (fd < 0 || lwip_getsockname(fd, (struct sockaddr *)&local_addr, &local_len) != 0 ||
        lwip_getpeername(fd, (struct sockaddr *)&peer_addr, &peer_len) != 0 ||
        !haus_sockaddr_ipv4(&local_addr, &local_v4) || !haus_sockaddr_ipv4(&peer_addr, &peer_v4))
        return false;
    return local_v4 == ap_ip.ip.addr &&
           (peer_v4 & ap_ip.netmask.addr) == (ap_ip.ip.addr & ap_ip.netmask.addr);
}

static const char *haus_http_method_str(httpd_method_t m) {
    switch (m) {
        case HTTP_GET: return "GET";
        case HTTP_POST: return "POST";
        case HTTP_PATCH: return "PATCH";
        case HTTP_DELETE: return "DELETE";
        default: return "UNKNOWN";
    }
}

static const char *haus_http_status_str(uint16_t code) {
    switch (code) {
        case 200: return "200 OK";
        case 201: return "201 Created";
        case 202: return "202 Accepted";
        case 304: return "304 Not Modified";
        case 400: return "400 Bad Request";
        case 401: return "401 Unauthorized";
        case 403: return "403 Forbidden";
        case 404: return "404 Not Found";
        case 409: return "409 Conflict";
        case 428: return "428 Precondition Required";
        case 429: return "429 Too Many Requests";
        case 502: return "502 Bad Gateway";
        case 503: return "503 Service Unavailable";
        case 504: return "504 Gateway Timeout";
        default: return "500 Internal Server Error";
    }
}

static bool haus_req_is_pq_complete(const httpd_req_t *r) {
    return r && r->method == HTTP_POST && strcmp(r->uri, "/api/auth/pq/complete") == 0;
}

static bool haus_req_is_pq(const httpd_req_t *r) {
    return r && r->method == HTTP_POST &&
           (strcmp(r->uri, "/api/auth/pq/offer") == 0 || strcmp(r->uri, "/api/auth/pq/complete") == 0);
}

static esp_err_t haus_nano_api_dispatch(httpd_req_t *r) {
    haus_nano_http_t *s = (haus_nano_http_t *)r->user_ctx;
    if (!s || !s->hub) { (void)httpd_resp_send_500(r); return ESP_FAIL; }
    const size_t max_body = haus_req_is_pq_complete(r) ? HAUS_API_MAX_PQ_REQ_BODY : HAUS_API_MAX_REQ_BODY;
    if (r->content_len > max_body) {
        httpd_resp_set_status(r, "413 Payload Too Large");
        (void)httpd_resp_sendstr(r, "{\"error\":\"payload_too_large\"}");
        return ESP_FAIL;
    }

    char small_body[257];
    char *heap_body = NULL;
    char *body = NULL;
    size_t body_len = 0U;
    if (r->content_len > 0) {
        if ((size_t)r->content_len < sizeof(small_body)) {
            memset(small_body, 0, (size_t)r->content_len + 1U);
            body = small_body;
        } else {
            heap_body = (char *)calloc(1U, (size_t)r->content_len + 1U);
            if (!heap_body) {
                (void)httpd_resp_send_500(r);
                return ESP_FAIL; // Close socket so unread body cannot desync keep-alive framing.
            }
            body = heap_body;
        }
        size_t got = 0U;
        const int64_t deadline_us = esp_timer_get_time() + 3000000LL;
        while (got < (size_t)r->content_len) {
            int n = httpd_req_recv(r, body + got, (size_t)r->content_len - got);
            // Per-read socket timeouts alone allow an indefinite trickle to retain a worker.
            if (n <= 0 || esp_timer_get_time() >= deadline_us) {
                haus_zeroize(body, (size_t)r->content_len);
                free(heap_body);
                return ESP_FAIL;
            }
            got += (size_t)n;
        }
        body_len = got;
    }

    char path[128];
    char query[128];
    memset(path, 0, sizeof(path));
    memset(query, 0, sizeof(query));
    const char *qmark = strchr(r->uri, '?');
    size_t plen = qmark ? (size_t)(qmark - r->uri) : strlen(r->uri);
    if (plen >= sizeof(path)) plen = sizeof(path) - 1U;
    memcpy(path, r->uri, plen);
    if (qmark) {
        size_t qlen = strlen(qmark + 1U);
        if (qlen >= sizeof(query)) qlen = sizeof(query) - 1U;
        memcpy(query, qmark + 1U, qlen);
    }

    char auth_hdr[128];
    char bearer[HAUS_AUTH_TOKEN_HEX + 8U];
    const char *bearer_ptr = NULL;
    if (httpd_req_get_hdr_value_str(r, "Authorization", auth_hdr, sizeof(auth_hdr)) == ESP_OK &&
        haus_api_extract_bearer(auth_hdr, bearer, sizeof(bearer))) {
        bearer_ptr = bearer;
    }

    char etag_hdr[48];
    const char *etag_ptr = NULL;
    if (httpd_req_get_hdr_value_str(r, "If-None-Match", etag_hdr, sizeof(etag_hdr)) == ESP_OK) {
        etag_ptr = etag_hdr;
    }

    haus_api_response_t *res = (haus_api_response_t *)calloc(1U, sizeof(*res));
    if (!res) {
        if (body) haus_zeroize(body, body_len);
        free(heap_body);
        haus_zeroize(bearer, sizeof(bearer));
        haus_zeroize(auth_hdr, sizeof(auth_hdr));
        return httpd_resp_send_500(r);
    }

    haus_api_request_t req;
    memset(&req, 0, sizeof(req));
    req.method = haus_http_method_str((httpd_method_t)r->method);
    req.path = path;
    req.query = query[0] != '\0' ? query : NULL;
    req.bearer_token = bearer_ptr;
    req.if_none_match = etag_ptr;
    req.body = body;
    req.body_len = body_len;
    req.from_softap = haus_nano_peer_is_softap(s, r);

    if (s->lock) xSemaphoreTake(s->lock, portMAX_DELAY);
    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    haus_api_handle(s->hub, &req, res, now_ms);
    if (s->lock) xSemaphoreGive(s->lock);

    const bool did_wifi_prov = r->method == HTTP_POST && strcmp(path, "/api/provisioning/wifi") == 0 && res->status == 200U;
    httpd_resp_set_status(r, haus_http_status_str(res->status));
    httpd_resp_set_type(r, "application/json");
    if (res->etag[0] != '\0') httpd_resp_set_hdr(r, "ETag", res->etag);
    esp_err_t err = httpd_resp_send(r, res->body, (ssize_t)res->body_len);
    haus_zeroize(res->body, sizeof(res->body));
    free(res);
    if (body) haus_zeroize(body, body_len);
    free(heap_body);
    haus_zeroize(bearer, sizeof(bearer));
    haus_zeroize(auth_hdr, sizeof(auth_hdr));

    if (did_wifi_prov && s->on_wifi_provisioned) s->on_wifi_provisioned();
    return err;
}

#include "requests.h"

static __attribute__((noinline)) bool haus_nano_http_start(haus_nano_http_t *s, haus_hub_t *hub, SemaphoreHandle_t lock,
                                 esp_netif_t *ap_netif, void (*on_wifi_provisioned)(void),
                                 haus_device_tls_t *tls) {
    memset(s, 0, sizeof(*s));
    s->hub = hub;
    s->lock = lock;
    s->ws_lock = xSemaphoreCreateMutex();
    if (!s->ws_lock || !lock) {
        if (s->ws_lock) { vSemaphoreDelete(s->ws_lock); s->ws_lock = NULL; }
        return false;
    }
    s->ap_netif = ap_netif;
    s->on_wifi_provisioned = on_wifi_provisioned;
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        s->clients[i].fd = -1;
    }
    g_nano_http = s;

    s->tls = *tls;
    memset(tls, 0, sizeof(*tls));

    httpd_ssl_config_t cfg = HTTPD_SSL_CONFIG_DEFAULT();
    cfg.httpd.uri_match_fn = httpd_uri_match_wildcard;
    cfg.httpd.stack_size = 8192U;
    cfg.httpd.max_open_sockets = 4U;
    cfg.httpd.send_wait_timeout = 1U;
    cfg.httpd.recv_wait_timeout = 2U;
    cfg.httpd.max_uri_handlers = 12U;
    cfg.httpd.lru_purge_enable = true;
    cfg.httpd.keep_alive_enable = true;
    cfg.httpd.keep_alive_idle = 15;
    cfg.httpd.keep_alive_interval = 5;
    cfg.httpd.keep_alive_count = 3;
    cfg.servercert = s->tls.cert_der;
    cfg.servercert_len = s->tls.cert_len;
    cfg.prvtkey_pem = s->tls.key_der;
    cfg.prvtkey_len = s->tls.key_len;
    cfg.transport_mode = HTTPD_SSL_TRANSPORT_SECURE;
    cfg.port_secure = HAUS_NANO_HTTPS_PORT;
    cfg.tls_handshake_timeout_ms = 4000U;
    if (httpd_ssl_start(&s->server, &cfg) != ESP_OK) {
        haus_device_tls_free(&s->tls);
        vSemaphoreDelete(s->ws_lock);
        s->ws_lock = NULL;
        g_nano_http = NULL;
        return false;
    }

#if defined(CONFIG_HTTPD_WS_SUPPORT) && CONFIG_HTTPD_WS_SUPPORT
    const httpd_uri_t ws_uri = {.uri = "/api/live",
                                .method = HTTP_GET,
                                .handler = haus_nano_ws_handler,
                                .user_ctx = s,
                                .is_websocket = true,
                                .ws_pre_handshake_cb = haus_nano_ws_authorize};
    (void)httpd_register_uri_handler(s->server, &ws_uri);
#endif
    static const httpd_method_t methods[4] = {HTTP_GET, HTTP_POST, HTTP_PATCH, HTTP_DELETE};
    for (size_t i = 0U; i < 4U; ++i) {
        httpd_uri_t u;
        memset(&u, 0, sizeof(u));
        u.uri = "/api/*";
        u.method = methods[i];
        u.handler = haus_nano_request;
        u.user_ctx = s;
        (void)httpd_register_uri_handler(s->server, &u);
    }
    printf("haus https/wss server listening on port %u tls_fp=%.16s...\n",
           (unsigned)HAUS_NANO_HTTPS_PORT, s->tls.fingerprint);
    return true;
}
