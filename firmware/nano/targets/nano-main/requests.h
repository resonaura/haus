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
        esp_err_t result = haus_nano_api_dispatch(req);
        if (result != ESP_OK) lwip_shutdown(fd, SHUT_RDWR);
        const bool completion_failed = httpd_req_async_handler_complete(req) != ESP_OK;

        xSemaphoreTake(s->ws_lock, portMAX_DELAY);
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
    if (r->content_len > HAUS_API_MAX_REQ_BODY) {
        httpd_resp_set_status(r, "413 Payload Too Large");
        httpd_resp_sendstr(r, "{\"error\":\"payload_too_large\"}");
        return ESP_FAIL; // close without attempting to drain an untrusted length
    }
    if (!s->hub->on_exec_wake || !s->hub->exec->max_concurrency) {
        httpd_resp_set_status(r, "503 Service Unavailable");
        httpd_resp_sendstr(r, "{\"error\":\"workers_unavailable\"}");
        return ESP_FAIL;
    }
    httpd_req_t *copy = NULL;
    xSemaphoreTake(s->ws_lock, portMAX_DELAY);
    for (unsigned i = 0; i < HAUS_REQUEST_CAP; ++i) {
        haus_http_slot_t *slot = &s->requests[i];
        if (slot->req) continue;
        size_t reserve = 16384U + sizeof(haus_api_response_t) + r->content_len + (slot->task ? 0U : 8192U);
        if (heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) < reserve ||
            httpd_req_async_handler_begin(r, &copy) != ESP_OK) break;
        slot->req = copy;
        if (slot->task) xTaskNotifyGive(slot->task);
        else if (xTaskCreate(haus_request_worker, "haus-api", 8192U, slot, 4, &slot->task) != pdPASS) {
            slot->task = NULL;
            slot->req = NULL;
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
