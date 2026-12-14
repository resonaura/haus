/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <stdio.h>
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include <esp_matter.h>
#include <esp_matter_controller_client.h>
#include <platform/CHIPDeviceLayer.h>

static void print_heap(const char *stage) {
    printf("matter-exp stage=%s free_int=%u min_int=%u largest_int=%u free_psram=%u boot_ms=%lld\n",
           stage,
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
           (long long)(esp_timer_get_time() / 1000LL));
}

static void on_matter_event(const ChipDeviceEvent *event, intptr_t arg) {
    (void)event;
    (void)arg;
}

extern "C" void app_main(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    print_heap("pre_matter");

    esp_matter::start(on_matter_event);
    print_heap("post_matter_start");

    auto &client = esp_matter::controller::matter_controller_client::get_instance();
    (void)client.init(112233, 1, 5580);
    print_heap("post_controller_init");
}
