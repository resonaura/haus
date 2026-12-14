/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "esp_err.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_system.h"
#include "nvs_flash.h"
#include "eh_common_caps.h"
#include "eh_cp_core.h"
#include "eh_cp_feat_peer_data.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "diagnostics.h"

static const char *TAG = "haus_net";

// Security closure (P75 / Risk Register R04):
// ESP-Hosted v3.1.0 unconditionally compiles its unauthenticated coprocessor System OTA RPC
// service. Link-time --wrap replaces all four OTA handlers with fail-closed denials so
// esp_ota_{begin,write,end,set_boot_partition} are unreachable and garbage-collected from the
// C5/C6 ELF (verified by build.sh nm audit), and app_main strips EH_FEAT_IDX_OTA capability.
esp_err_t __wrap_req_ota_begin_handler(void *req, void *resp, void *priv_data) {
    (void)req;
    (void)resp;
    (void)priv_data;
    ESP_LOGW(TAG, "Blocked unauthenticated ESP-Hosted OTA begin RPC");
    return ESP_ERR_NOT_SUPPORTED;
}

esp_err_t __wrap_req_ota_write_handler(void *req, void *resp, void *priv_data) {
    (void)req;
    (void)resp;
    (void)priv_data;
    return ESP_ERR_NOT_SUPPORTED;
}

esp_err_t __wrap_req_ota_end_handler(void *req, void *resp, void *priv_data) {
    (void)req;
    (void)resp;
    (void)priv_data;
    return ESP_ERR_NOT_SUPPORTED;
}

esp_err_t __wrap_req_ota_activate_handler(void *req, void *resp, void *priv_data) {
    (void)req;
    (void)resp;
    (void)priv_data;
    ESP_LOGW(TAG, "Blocked unauthenticated ESP-Hosted OTA activate RPC");
    return ESP_ERR_NOT_SUPPORTED;
}

// Public diagnostic probe cannot mutate the radio or authorize an OTA.
static void health(uint32_t id, const uint8_t *request, size_t size, void *ctx) {
    (void)id;
    (void)ctx;
    uint8_t frame[HAUS_HEALTH_BYTES];
    if (!haus_health_reply(request, size, esp_reset_reason(),
                           heap_caps_get_free_size(MALLOC_CAP_INTERNAL), frame))
        return;
    eh_cp_feat_peer_data_send(HAUS_HEALTH_RESPONSE, frame, sizeof(frame));
}

void app_main(void) {
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_err_t status = ESP_ERR_INVALID_STATE;
    for (int attempt = 0; attempt < 200; ++attempt) {
        status = eh_cp_feat_peer_data_register_callback(HAUS_HEALTH_REQUEST, health, NULL);
        if (status != ESP_ERR_INVALID_STATE) break;
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    ESP_ERROR_CHECK(status);
    eh_cp_clear_feat_cap_bits_idx(EH_FEAT_IDX_OTA, 0x1u);
    ESP_LOGI(TAG, "ESP-Hosted unauthenticated System OTA capability stripped");
}
