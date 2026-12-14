/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "esp_event.h"
#include "esp_openthread.h"
#include "esp_vfs_eventfd.h"
#include "nvs_flash.h"

void app_main(void) {
    const esp_vfs_eventfd_config_t events = {.max_fds = 2};
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    ESP_ERROR_CHECK(esp_vfs_eventfd_register(&events));

    // DevKit UART0. Board RTS/CTS routing still needs physical validation.
    static esp_openthread_config_t config = {
        .platform_config = {
            .radio_config.radio_mode = RADIO_MODE_NATIVE,
            .host_config = {
                .host_connection_mode = HOST_CONNECTION_MODE_RCP_UART,
                .host_uart_config = {
                    .port = UART_NUM_0,
                    .uart_config = {
                        .baud_rate = 460800, .data_bits = UART_DATA_8_BITS,
                        .parity = UART_PARITY_DISABLE, .stop_bits = UART_STOP_BITS_1,
                        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE, .source_clk = UART_SCLK_DEFAULT,
                    },
                    .rx_pin = UART_PIN_NO_CHANGE, .tx_pin = UART_PIN_NO_CHANGE,
                },
            },
            .port_config = {
                .storage_partition_name = "nvs", .netif_queue_size = 10, .task_queue_size = 10,
            },
        },
    };
    ESP_ERROR_CHECK(esp_openthread_start(&config));
}
