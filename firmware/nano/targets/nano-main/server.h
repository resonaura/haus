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
#include "esp_netif.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "haus/api/router.h"
#include "haus/crypto/sha256.h"
#include "haus/runtime/hub.h"
#include "lwip/sockets.h"
#include "tls_cert.h"

#define HAUS_NANO_MAX_WS_CLIENTS 4U
#define HAUS_NANO_HTTPS_PORT 443U

typedef struct {
    haus_hub_t *hub;
    SemaphoreHandle_t lock;
    SemaphoreHandle_t ws_lock;
    httpd_handle_t server;
    esp_netif_t *ap_netif;
    haus_device_tls_t tls;
    int ws_fds[HAUS_NANO_MAX_WS_CLIENTS];
    haus_client_role_t ws_roles[HAUS_NANO_MAX_WS_CLIENTS];
    void (*on_wifi_provisioned)(void);
} haus_nano_http_t;

static haus_nano_http_t *g_nano_http;

static void haus_nano_ws_drop(haus_nano_http_t *s, int fd) {
    if (s->ws_lock) xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        if (s->ws_fds[i] == fd) {
            s->ws_fds[i] = -1;
            s->ws_roles[i] = HAUS_ROLE_NONE;
        }
    }
    if (s->ws_lock) xSemaphoreGive(s->ws_lock);
}

static void haus_nano_ws_add(haus_nano_http_t *s, int fd, haus_client_role_t role) {
    if (s->ws_lock) xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        if (s->ws_fds[i] == fd) {
            s->ws_roles[i] = role;
            if (s->ws_lock) xSemaphoreGive(s->ws_lock);
            return;
        }
    }
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        if (s->ws_fds[i] < 0) {
            s->ws_fds[i] = fd;
            s->ws_roles[i] = role;
            break;
        }
    }
    if (s->ws_lock) xSemaphoreGive(s->ws_lock);
}

/* Genuine AP-interface binding: checks peer IPv4 address against SoftAP netif subnet mask. */
static bool haus_nano_peer_is_softap(const haus_nano_http_t *s, httpd_req_t *r) {
    if (!s || !s->ap_netif || !r) return false;
    esp_netif_ip_info_t ap_ip;
    memset(&ap_ip, 0, sizeof(ap_ip));
    if (esp_netif_get_ip_info(s->ap_netif, &ap_ip) != ESP_OK || ap_ip.ip.addr == 0U ||
        ap_ip.netmask.addr == 0U)
        return false;
    struct sockaddr_storage addr;
    socklen_t addr_len = sizeof(addr);
    int fd = httpd_req_to_sockfd(r);
    if (fd < 0 || lwip_getpeername(fd, (struct sockaddr *)&addr, &addr_len) != 0) return false;
    uint32_t peer_v4 = 0U;
    if (addr.ss_family == AF_INET) {
        peer_v4 = ((const struct sockaddr_in *)&addr)->sin_addr.s_addr;
    } else if (addr.ss_family == AF_INET6) {
        const uint8_t *b = ((const struct sockaddr_in6 *)&addr)->sin6_addr.s6_addr;
        static const uint8_t v4mapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
        if (memcmp(b, v4mapped, sizeof(v4mapped)) != 0) return false;
        memcpy(&peer_v4, b + 12U, 4U);
    } else {
        return false;
    }
    return (peer_v4 & ap_ip.netmask.addr) == (ap_ip.ip.addr & ap_ip.netmask.addr);
}

static void haus_nano_live_broadcast(void *ctx, haus_live_event_kind_t kind, uint32_t entity_id,
                                     const char *detail) {
    haus_nano_http_t *s = (haus_nano_http_t *)ctx;
    if (!s || !s->server || !s->hub) return;
    char payload[256];
    size_t len = haus_api_format_live_event(kind, entity_id, detail, s->hub->state.home_revision,
                                            s->hub->caps_rev, payload, sizeof(payload));
    if (len == 0U) return;
    httpd_ws_frame_t frame;
    memset(&frame, 0, sizeof(frame));
    frame.type = HTTPD_WS_TYPE_TEXT;
    frame.payload = (uint8_t *)payload;
    frame.len = len;
    int targets[HAUS_NANO_MAX_WS_CLIENTS];
    size_t target_count = 0U;
    if (s->ws_lock) xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        int fd = s->ws_fds[i];
        if (fd < 0) continue;
        /* Security invariant (Wave 1 §7.4): pairing notifications go ONLY to authenticated admins. */
        if (kind == HAUS_LIVE_PAIRING_REQ && s->ws_roles[i] != HAUS_ROLE_ADMIN) continue;
        targets[target_count++] = fd;
    }
    if (s->ws_lock) xSemaphoreGive(s->ws_lock);
    for (size_t i = 0U; i < target_count; ++i) {
        if (httpd_ws_send_frame_async(s->server, targets[i], &frame) != ESP_OK) {
            haus_nano_ws_drop(s, targets[i]);
        }
    }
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
        case 429: return "429 Too Many Requests";
        case 502: return "502 Bad Gateway";
        case 503: return "503 Service Unavailable";
        case 504: return "504 Gateway Timeout";
        default: return "500 Internal Server Error";
    }
}

static esp_err_t haus_nano_api_dispatch(httpd_req_t *r) {
    haus_nano_http_t *s = (haus_nano_http_t *)r->user_ctx;
    if (!s || !s->hub) return httpd_resp_send_500(r);
    if (r->content_len > HAUS_API_MAX_REQ_BODY) {
        httpd_resp_set_status(r, "413 Payload Too Large");
        return httpd_resp_sendstr(r, "{\"error\":\"payload_too_large\"}");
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
            if (!heap_body) return httpd_resp_send_500(r);
            body = heap_body;
        }
        size_t got = 0U;
        while (got < (size_t)r->content_len) {
            int n = httpd_req_recv(r, body + got, (size_t)r->content_len - got);
            if (n <= 0) {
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

    bool was_prov = false;
    bool now_prov = false;
    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    if (s->lock) xSemaphoreTake(s->lock, portMAX_DELAY);
    was_prov = s->hub->auth.wifi.configured;
    haus_api_handle(s->hub, &req, res, now_ms);
    now_prov = s->hub->auth.wifi.configured;
    if (s->lock) xSemaphoreGive(s->lock);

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

    if (!was_prov && now_prov && s->on_wifi_provisioned) s->on_wifi_provisioned();
    return err;
}

#if defined(CONFIG_HTTPD_WS_SUPPORT) && CONFIG_HTTPD_WS_SUPPORT
static esp_err_t haus_nano_ws_handler(httpd_req_t *r) {
    haus_nano_http_t *s = (haus_nano_http_t *)r->user_ctx;
    if (!s || !s->hub) return ESP_FAIL;
    if (r->method == HTTP_GET) {
        char auth_hdr[128];
        char bearer[HAUS_AUTH_TOKEN_HEX + 8U];
        haus_client_role_t role = HAUS_ROLE_NONE;
        uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
        if (httpd_req_get_hdr_value_str(r, "Authorization", auth_hdr, sizeof(auth_hdr)) == ESP_OK &&
            haus_api_extract_bearer(auth_hdr, bearer, sizeof(bearer))) {
            if (s->lock) xSemaphoreTake(s->lock, portMAX_DELAY);
            const haus_client_session_t *sess = haus_auth_authenticate(&s->hub->auth, now_ms, bearer);
            if (sess) role = sess->role;
            if (s->lock) xSemaphoreGive(s->lock);
        }
        haus_zeroize(bearer, sizeof(bearer));
        haus_zeroize(auth_hdr, sizeof(auth_hdr));
        if (role == HAUS_ROLE_NONE) return ESP_ERR_HTTPD_INVALID_REQ;
        haus_nano_ws_add(s, httpd_req_to_sockfd(r), role);
        return ESP_OK;
    }
    httpd_ws_frame_t pkt;
    memset(&pkt, 0, sizeof(pkt));
    if (httpd_ws_recv_frame(r, &pkt, 0) != ESP_OK) {
        haus_nano_ws_drop(s, httpd_req_to_sockfd(r));
        return ESP_FAIL;
    }
    if (pkt.type == HTTPD_WS_TYPE_CLOSE) haus_nano_ws_drop(s, httpd_req_to_sockfd(r));
    return ESP_OK;
}
#endif

static __attribute__((noinline)) bool haus_nano_http_start(haus_nano_http_t *s, haus_hub_t *hub, SemaphoreHandle_t lock,
                                 esp_netif_t *ap_netif, void (*on_wifi_provisioned)(void)) {
    memset(s, 0, sizeof(*s));
    s->hub = hub;
    s->lock = lock;
    s->ws_lock = xSemaphoreCreateMutex();
    s->ap_netif = ap_netif;
    s->on_wifi_provisioned = on_wifi_provisioned;
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        s->ws_fds[i] = -1;
        s->ws_roles[i] = HAUS_ROLE_NONE;
    }
    g_nano_http = s;

    if (!haus_device_tls_load_or_create(hub, &s->tls)) return false;

    httpd_ssl_config_t cfg = HTTPD_SSL_CONFIG_DEFAULT();
    cfg.httpd.uri_match_fn = httpd_uri_match_wildcard;
    cfg.httpd.stack_size = 8192U;
    cfg.httpd.max_open_sockets = 4U;
    cfg.httpd.max_uri_handlers = 12U;
    cfg.httpd.lru_purge_enable = true;
    cfg.servercert = s->tls.cert_der;
    cfg.servercert_len = s->tls.cert_len;
    cfg.prvtkey_pem = s->tls.key_der;
    cfg.prvtkey_len = s->tls.key_len;
    cfg.transport_mode = HTTPD_SSL_TRANSPORT_SECURE;
    cfg.port_secure = HAUS_NANO_HTTPS_PORT;
    cfg.tls_handshake_timeout_ms = 8000U;
    if (httpd_ssl_start(&s->server, &cfg) != ESP_OK) {
        haus_device_tls_free(&s->tls);
        return false;
    }

#if defined(CONFIG_HTTPD_WS_SUPPORT) && CONFIG_HTTPD_WS_SUPPORT
    const httpd_uri_t ws_uri = {.uri = "/api/live",
                                .method = HTTP_GET,
                                .handler = haus_nano_ws_handler,
                                .user_ctx = s,
                                .is_websocket = true};
    (void)httpd_register_uri_handler(s->server, &ws_uri);
#endif
    static const httpd_method_t methods[4] = {HTTP_GET, HTTP_POST, HTTP_PATCH, HTTP_DELETE};
    for (size_t i = 0U; i < 4U; ++i) {
        httpd_uri_t u;
        memset(&u, 0, sizeof(u));
        u.uri = "/api/*";
        u.method = methods[i];
        u.handler = haus_nano_api_dispatch;
        u.user_ctx = s;
        (void)httpd_register_uri_handler(s->server, &u);
    }
    printf("haus https/wss server listening on port %u tls_fp=%.16s...\n",
           (unsigned)HAUS_NANO_HTTPS_PORT, s->tls.fingerprint);
    return true;
}
