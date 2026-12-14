/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "http.h"
#include "policy.h"
#include "../pool.h"

// Bounded MQTT 3.1.1 / MQTTS client over POSIX or ESP-IDF lwIP + optional TLS transport.
#define HAUS_MQTT_BUF_SIZE 1024U
#define HAUS_MQTT_MAX_TOPIC 128U
#define HAUS_MQTT_MAX_PAYLOAD 512U

typedef struct {
    int fd;
    const haus_tls_ops_t *tls;
    bool connected;
    uint16_t next_pkt_id;
    uint16_t keepalive_s;
    haus_backoff_t backoff;
    uint8_t tx_buf[HAUS_MQTT_BUF_SIZE];
    uint8_t rx_buf[HAUS_MQTT_BUF_SIZE];
} haus_mqtt_client_t;

typedef struct {
    char topic[HAUS_MQTT_MAX_TOPIC];
    uint8_t payload[HAUS_MQTT_MAX_PAYLOAD];
    size_t payload_len;
    uint8_t qos;
    bool retain;
    uint16_t packet_id;
} haus_mqtt_message_t;

void haus_mqtt_init(haus_mqtt_client_t *c, uint16_t keepalive_s);
bool haus_mqtt_connect(haus_mqtt_client_t *c, const haus_net_policy_t *policy,
                       const haus_net_addr_t *addr, const char *client_id, const char *username,
                       const char *password, const haus_tls_ops_t *tls, uint32_t timeout_ms);
bool haus_mqtt_publish(haus_mqtt_client_t *c, const char *topic, const uint8_t *payload,
                       size_t payload_len, uint8_t qos, bool retain);
bool haus_mqtt_subscribe(haus_mqtt_client_t *c, const char *topic_filter, uint8_t qos);
bool haus_mqtt_ping(haus_mqtt_client_t *c);
bool haus_mqtt_poll(haus_mqtt_client_t *c, haus_mqtt_message_t *out_msg);
void haus_mqtt_disconnect(haus_mqtt_client_t *c);
