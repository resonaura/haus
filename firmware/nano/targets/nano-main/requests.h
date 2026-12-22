/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

// IDF invokes URI handlers on one server task. Transfer socket ownership before
// receiving the body, waiting for a command or running multi-round commissioning.
// Lazy workers retire after a burst. No pending request queue or per-action tasks.
static void haus_request_worker(void *arg) {
    haus_http_slot_t *slot = arg;
    haus_nano_http_t *s = slot->req->user_ctx;
    for (;;) {
        httpd_req_t *req = slot->req;
        int fd = httpd_req_to_sockfd(req);
        const bool is_pq = haus_req_is_pq(req);
        esp_err_t result = haus_nano_api_dispatch(req);
        if (result != ESP_OK) lwip_shutdown(fd, SHUT_RDWR);
        const bool completion_failed = httpd_req_async_handler_complete(req) != ESP_OK;

        xSemaphoreTake(s->ws_lock, portMAX_DELAY);
        if (is_pq) s->pq_busy = false;
        if (slot->unauth && s->unauth_workers > 0U) --s->unauth_workers;
        slot->unauth = false;
        if (completion_failed) ++s->completion_errors;
        slot->req = NULL;
        slot->stack_free = uxTaskGetStackHighWaterMark(NULL);
        xSemaphoreGive(s->ws_lock);
        (void)ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(10000));
        xSemaphoreTake(s->ws_lock, portMAX_DELAY);
        bool idle = !slot->req;
        if (idle) slot->task = NULL;
        xSemaphoreGive(s->ws_lock);
        if (idle) break;
    }
    vTaskDelete(NULL);
}

static esp_err_t haus_nano_request(httpd_req_t *r) {
    haus_nano_http_t *s = r->user_ctx;
    const char *query = strchr(r->uri, '?');
    if ((query ? (size_t)(query - r->uri) : strlen(r->uri)) >= 128U || (query && strlen(query + 1) >= 128U)) {
        httpd_resp_set_status(r, "414 URI Too Long");
        httpd_resp_sendstr(r, "{\"error\":\"uri_too_long\"}");
        return ESP_FAIL;
    }
    const bool is_pq = haus_req_is_pq(r);
    const bool is_pq_complete = haus_req_is_pq_complete(r);
    const size_t max_body = is_pq_complete ? HAUS_API_MAX_PQ_REQ_BODY : HAUS_API_MAX_REQ_BODY;
    if (r->content_len > max_body) {
        httpd_resp_set_status(r, "413 Payload Too Large");
        httpd_resp_sendstr(r, "{\"error\":\"payload_too_large\"}");
        return ESP_FAIL; // close without attempting to drain an untrusted length
    }
    bool workers_ok = false;
    if (s->lock && xSemaphoreTake(s->lock, pdMS_TO_TICKS(2)) == pdTRUE) {
        workers_ok = s->hub->on_exec_wake && s->hub->exec && s->hub->exec->max_concurrency > 0U;
        xSemaphoreGive(s->lock);
    }
    if (!workers_ok) {
        httpd_resp_set_status(r, "503 Service Unavailable");
        httpd_resp_sendstr(r, "{\"error\":\"workers_unavailable\"}");
        return ESP_FAIL;
    }
    // Classify strictly as unauthenticated unless bearer token verifies (fail closed if lock busy).
    bool is_unauth = true;
    char auth_hdr[128], bearer[HAUS_AUTH_TOKEN_HEX + 8U];
    if (httpd_req_get_hdr_value_str(r, "Authorization", auth_hdr, sizeof(auth_hdr)) == ESP_OK &&
        haus_api_extract_bearer(auth_hdr, bearer, sizeof(bearer))) {
        if (s->lock && xSemaphoreTake(s->lock, pdMS_TO_TICKS(2)) == pdTRUE) {
            is_unauth = haus_auth_authenticate(&s->hub->auth, esp_timer_get_time() / 1000LL, bearer) == NULL;
            xSemaphoreGive(s->lock);
        }
    }
    haus_zeroize(auth_hdr, sizeof(auth_hdr));
    haus_zeroize(bearer, sizeof(bearer));
    httpd_req_t *copy = NULL;
    xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    for (unsigned i = 0; i < HAUS_REQUEST_CAP; ++i) {
        if (is_pq && s->pq_busy) break;
        // Reserve at least one worker slot for authenticated API traffic when multiple workers exist.
        if (is_unauth && HAUS_REQUEST_CAP > 1U && s->unauth_workers >= HAUS_REQUEST_CAP - 1U) break;
        haus_http_slot_t *slot = &s->requests[i];
        if (slot->req) continue;
        // Sized to measured ESP32-WROOM-32 PQ peaks (~18.9 KiB offer / ~26.7 KiB complete) + headroom.
        const size_t base_reserve = is_pq_complete ? 28672U : is_pq ? 24576U : 16384U;
        const size_t min_block = is_pq ? 16384U : 10240U;
        const size_t reserve = base_reserve + sizeof(haus_api_response_t) + r->content_len + (slot->task ? 0U : 10240U);
        const uint32_t caps = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
        if (heap_caps_get_free_size(caps) < reserve || heap_caps_get_largest_free_block(caps) < min_block) continue;
        if (httpd_req_async_handler_begin(r, &copy) != ESP_OK) break;
        slot->req = copy;
        slot->unauth = is_unauth;
        if (is_unauth) ++s->unauth_workers;
        if (is_pq) s->pq_busy = true;
        if (slot->task) xTaskNotifyGive(slot->task);
        else if (xTaskCreate(haus_request_worker, "haus-api", 10240U, slot, 4, &slot->task) != pdPASS) {
            slot->task = NULL;
            slot->req = NULL;
            if (is_unauth && s->unauth_workers > 0U) --s->unauth_workers;
            slot->unauth = false;
            if (is_pq) s->pq_busy = false;
            break;
        }
        xSemaphoreGive(s->ws_lock);
        return ESP_OK;
    }
    ++s->rejected;
    xSemaphoreGive(s->ws_lock);
    httpd_req_t *out = copy ? copy : r;
    httpd_resp_set_status(out, "503 Service Unavailable");
    httpd_resp_sendstr(out, "{\"error\":\"backpressure\"}");
    if (copy) httpd_req_async_handler_complete(copy);
    return ESP_FAIL;
}
