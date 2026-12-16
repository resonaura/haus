/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESP-IDF HTTP & WebSocket server adapter for Haus Nano/Mini.
 * Delegates all /api/ routes to the unified native router (haus_api_handle) and streams
 * live Hub events (state deltas, pairing notifications, capability changes) over /api/live.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "esp_http_server.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "haus/api/router.h"
#include "haus/runtime/hub.h"

#define HAUS_NANO_MAX_WS_CLIENTS 4U

typedef struct {
    haus_hub_t *hub;
    SemaphoreHandle_t lock;
    httpd_handle_t server;
    int ws_fds[HAUS_NANO_MAX_WS_CLIENTS];
    void (*on_wifi_provisioned)(void);
} haus_nano_http_t;

static haus_nano_http_t *g_nano_http;

static void haus_nano_ws_drop(haus_nano_http_t *s, int fd) {
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        if (s->ws_fds[i] == fd) s->ws_fds[i] = -1;
    }
}

static void haus_nano_ws_add(haus_nano_http_t *s, int fd) {
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        if (s->ws_fds[i] == fd) return;
    }
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        if (s->ws_fds[i] < 0) {
            s->ws_fds[i] = fd;
            return;
        }
    }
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
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        int fd = s->ws_fds[i];
        if (fd < 0) continue;
        if (httpd_ws_send_frame_async(s->server, fd, &frame) != ESP_OK) {
            s->ws_fds[i] = -1;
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
        case 304: return "304 Not Modified";
        case 400: return "400 Bad Request";
        case 401: return "401 Unauthorized";
        case 403: return "403 Forbidden";
        case 404: return "404 Not Found";
        case 409: return "409 Conflict";
        case 429: return "429 Too Many Requests";
        case 502: return "502 Bad Gateway";
        case 503: return "503 Service Unavailable";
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

    char *body = NULL;
    size_t body_len = 0U;
    if (r->content_len > 0) {
        body = (char *)calloc(1U, (size_t)r->content_len + 1U);
        if (!body) return httpd_resp_send_500(r);
        size_t got = 0U;
        while (got < (size_t)r->content_len) {
            int n = httpd_req_recv(r, body + got, (size_t)r->content_len - got);
            if (n <= 0) {
                free(body);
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
        free(body);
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

    bool was_prov = false;
    bool now_prov = false;
    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    if (s->lock) xSemaphoreTake(s->lock, portMAX_DELAY);
    was_prov = s->hub->auth.wifi.configured;
    req.from_softap = (s->hub->auth.prov_state == HAUS_PROV_SOFTAP_ACTIVE ||
                       s->hub->auth.prov_state == HAUS_PROV_RECOVERY_SOFTAP);
    haus_api_handle(s->hub, &req, res, now_ms);
    now_prov = s->hub->auth.wifi.configured;
    if (s->lock) xSemaphoreGive(s->lock);

    httpd_resp_set_status(r, haus_http_status_str(res->status));
    httpd_resp_set_type(r, "application/json");
    if (res->etag[0] != '\0') httpd_resp_set_hdr(r, "ETag", res->etag);
    esp_err_t err = httpd_resp_send(r, res->body, (ssize_t)res->body_len);
    free(res);
    free(body);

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
        bool authed = false;
        uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
        if (httpd_req_get_hdr_value_str(r, "Authorization", auth_hdr, sizeof(auth_hdr)) == ESP_OK &&
            haus_api_extract_bearer(auth_hdr, bearer, sizeof(bearer))) {
            if (s->lock) xSemaphoreTake(s->lock, portMAX_DELAY);
            authed = haus_auth_authenticate(&s->hub->auth, now_ms, bearer) != NULL;
            if (s->lock) xSemaphoreGive(s->lock);
        }
        if (!authed) return ESP_ERR_HTTPD_INVALID_REQ;
        haus_nano_ws_add(s, httpd_req_to_sockfd(r));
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

static bool haus_nano_http_start(haus_nano_http_t *s, haus_hub_t *hub, SemaphoreHandle_t lock,
                                 void (*on_wifi_provisioned)(void)) {
    memset(s, 0, sizeof(*s));
    s->hub = hub;
    s->lock = lock;
    s->on_wifi_provisioned = on_wifi_provisioned;
    for (size_t i = 0U; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) s->ws_fds[i] = -1;
    g_nano_http = s;

    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.uri_match_fn = httpd_uri_match_wildcard;
    cfg.stack_size = 6144U;
    cfg.max_open_sockets = 4U;
    cfg.max_uri_handlers = 8U;
    if (httpd_start(&s->server, &cfg) != ESP_OK) return false;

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
    return true;
}
