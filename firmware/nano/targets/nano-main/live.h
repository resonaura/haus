/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

// Only the HTTP server task touches WSS sockets. A generation is bound to the
// actual IDF session context, never a recycled file descriptor or cached role.
static void haus_live_close(void *ctx) {
    haus_live_slot_t *c = ctx;
    haus_nano_http_t *s = g_nano_http;
    xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    c->fd = -1;
    c->admin = c->dirty = c->resync = false;
    c->keepalive_tick = 0U;
    c->kind = (haus_live_event_kind_t)0;
    c->id = 0U;
    memset(c->detail, 0, sizeof(c->detail));
    haus_zeroize(c->token_hash, sizeof(c->token_hash));
    xSemaphoreGive(s->ws_lock);
}

static void haus_live_flush(void *ctx) {
    haus_live_slot_t *c = ctx;
    haus_nano_http_t *s = g_nano_http;
    char data[256];
    xSemaphoreTake(s->lock, portMAX_DELAY);
    xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    int fd = c->fd;
    c->scheduled = false;
    size_t n = 0;
    if (fd >= 0 && c->dirty && httpd_sess_get_ctx(s->server, fd) == c) {
        uint64_t now = (uint64_t)(esp_timer_get_time() / 1000LL);
        const haus_client_session_t *sess = haus_auth_live_session(&s->hub->auth, now, c->token_hash);
        if (sess) {
            if (c->resync) {
                const char msg[] = "{\"type\":\"sync.resync\",\"topic\":\"sync\",\"registryChanged\":true}";
                memcpy(data, msg, sizeof(msg));
                n = sizeof(msg) - 1U;
            } else if (c->kind != HAUS_LIVE_PAIRING_REQ || sess->role == HAUS_ROLE_ADMIN) {
                n = haus_api_format_live_event(c->kind, c->id, c->detail, s->hub->state.home_revision,
                                               s->hub->caps_rev, data, sizeof(data));
            }
        }
    } else fd = -1;
    c->dirty = c->resync = false;
    xSemaphoreGive(s->ws_lock);
    xSemaphoreGive(s->lock);
    if (fd < 0) return;
    if (httpd_ws_get_fd_info(s->server, fd) != HTTPD_WS_CLIENT_WEBSOCKET) {
        // Still pre-101 or already closed: defer event as resync rather than emitting a frame pre-upgrade.
        xSemaphoreTake(s->ws_lock, portMAX_DELAY);
        if (c->fd == fd) { c->dirty = true; c->resync = true; }
        xSemaphoreGive(s->ws_lock);
        return;
    }
    httpd_ws_frame_t frame = {.type = HTTPD_WS_TYPE_TEXT, .payload = (uint8_t *)data, .len = n};
    if (!n || httpd_ws_send_frame_async(s->server, fd, &frame) != ESP_OK)
        (void)httpd_sess_trigger_close(s->server, fd);
    else (void)httpd_sess_update_lru_counter(s->server, fd);
}

static void haus_live_dispatch_work(haus_nano_http_t *s, haus_live_slot_t *const *todo, unsigned count) {
    for (unsigned i = 0; i < count; ++i) {
        haus_live_slot_t *c = todo[i];
        if (httpd_queue_work(s->server, haus_live_flush, c) != ESP_OK) {
            xSemaphoreTake(s->ws_lock, portMAX_DELAY);
            c->scheduled = false;
            c->resync = true;
            xSemaphoreGive(s->ws_lock);
        }
    }
}

static void haus_nano_live_broadcast(void *ctx, haus_live_event_kind_t kind, uint32_t id, const char *detail) {
    haus_nano_http_t *s = ctx;
    if (!s || !s->server) return;
    haus_live_slot_t *todo[HAUS_NANO_MAX_WS_CLIENTS];
    unsigned ntodo = 0U;
    xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    for (unsigned i = 0; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        haus_live_slot_t *c = &s->clients[i];
        if (c->fd < 0 || (kind == HAUS_LIVE_PAIRING_REQ && !c->admin)) continue;
        if (c->dirty) c->resync = true;
        c->dirty = true;
        c->kind = kind;
        c->id = id;
        strlcpy(c->detail, detail ? detail : "", sizeof(c->detail));
        if (!c->scheduled) {
            c->scheduled = true;
            todo[ntodo++] = c;
        }
    }
    xSemaphoreGive(s->ws_lock);
    haus_live_dispatch_work(s, todo, ntodo);
}

static void haus_live_keepalive(void *ctx) {
    haus_live_slot_t *c = ctx;
    haus_nano_http_t *s = g_nano_http;
    xSemaphoreTake(s->lock, portMAX_DELAY);
    xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    c->keepalive_queued = false;
    int fd = c->fd;
    bool valid = false;
    if (fd >= 0 && httpd_sess_get_ctx(s->server, fd) == c) {
        uint64_t now = (uint64_t)(esp_timer_get_time() / 1000LL);
        valid = haus_auth_live_session(&s->hub->auth, now, c->token_hash) != NULL;
    } else fd = -1;
    xSemaphoreGive(s->ws_lock);
    xSemaphoreGive(s->lock);
    if (fd < 0) return;
    // Keep authenticated WSS sockets freshest so unauthenticated HTTP sockets are evicted first.
    if (valid) (void)httpd_sess_update_lru_counter(s->server, fd);
    else (void)httpd_sess_trigger_close(s->server, fd);
}

static void haus_live_retry(haus_nano_http_t *s) {
    if (!s->server) return;
    haus_live_slot_t *todo[HAUS_NANO_MAX_WS_CLIENTS];
    haus_live_slot_t *ka_todo[HAUS_NANO_MAX_WS_CLIENTS];
    unsigned ntodo = 0U, nka = 0U;
    xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    for (unsigned i = 0; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
        haus_live_slot_t *c = &s->clients[i];
        if (c->dirty && !c->scheduled) {
            c->scheduled = true;
            todo[ntodo++] = c;
        }
        if (c->fd >= 0 && !c->scheduled && !c->keepalive_queued) {
            if (++c->keepalive_tick >= 10U) {
                c->keepalive_tick = 0U;
                c->keepalive_queued = true;
                ka_todo[nka++] = c;
            }
        }
    }
    xSemaphoreGive(s->ws_lock);
    haus_live_dispatch_work(s, todo, ntodo);
    for (unsigned i = 0; i < nka; ++i) {
        haus_live_slot_t *c = ka_todo[i];
        if (httpd_queue_work(s->server, haus_live_keepalive, c) != ESP_OK) {
            xSemaphoreTake(s->ws_lock, portMAX_DELAY);
            c->keepalive_queued = false;
            xSemaphoreGive(s->ws_lock);
        }
    }
}

static esp_err_t haus_nano_ws_authorize(httpd_req_t *r) {
    haus_nano_http_t *s = r->user_ctx;
    if (r->method != HTTP_GET) return ESP_FAIL; // server-push only, IDF handles control frames
    char hdr[128], token[HAUS_AUTH_TOKEN_HEX + 8U];
    esp_err_t result = ESP_ERR_HTTPD_INVALID_REQ;
    if (httpd_req_get_hdr_value_str(r, "Authorization", hdr, sizeof(hdr)) == ESP_OK &&
        haus_api_extract_bearer(hdr, token, sizeof(token))) {
        xSemaphoreTake(s->lock, portMAX_DELAY);
        const haus_client_session_t *auth = haus_auth_authenticate(&s->hub->auth, esp_timer_get_time() / 1000LL, token);
        if (auth) {
            xSemaphoreTake(s->ws_lock, portMAX_DELAY);
            for (unsigned i = 0; i < HAUS_NANO_MAX_WS_CLIENTS; ++i) {
                haus_live_slot_t *c = &s->clients[i];
                if (c->fd >= 0 || c->scheduled || c->keepalive_queued) continue;
                c->fd = httpd_req_to_sockfd(r);
                c->admin = auth->role == HAUS_ROLE_ADMIN;
                c->dirty = c->resync = c->keepalive_queued = false;
                c->keepalive_tick = 0U;
                c->kind = (haus_live_event_kind_t)0;
                c->id = 0U;
                memset(c->detail, 0, sizeof(c->detail));
                memcpy(c->token_hash, auth->token_hash, sizeof(c->token_hash));
                r->sess_ctx = c;
                r->free_ctx = haus_live_close;
                result = ESP_OK;
                break;
            }
            xSemaphoreGive(s->ws_lock);
        }
        xSemaphoreGive(s->lock);
    }
    haus_zeroize(hdr, sizeof(hdr));
    haus_zeroize(token, sizeof(token));
    return result;
}

static esp_err_t haus_nano_ws_handler(httpd_req_t *r) {
    return r->method == HTTP_GET && r->sess_ctx ? ESP_OK : ESP_FAIL;
}
