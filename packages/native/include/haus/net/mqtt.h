/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Bounded MQTT 3.1.1 client over the platform network interface or a caller's TLS layer (C
 * ABI). Packets are built and read by the portable core (haus/net/mqtt.hpp).
 */

#ifndef HAUS_NET_MQTT_H
#define HAUS_NET_MQTT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/net/http.h"
#include "haus/policy.h"
#include "haus/pool.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_MQTT_BUF_SIZE 1024U
#define HAUS_MQTT_MAX_TOPIC 128U
#define HAUS_MQTT_MAX_PAYLOAD 512U

typedef struct {
    char topic[HAUS_MQTT_MAX_TOPIC];
    uint8_t payload[HAUS_MQTT_MAX_PAYLOAD];
    size_t payload_len;
    uint8_t qos;
    bool retain;
    bool dup;
    uint16_t packet_id;
} haus_mqtt_message_t;

typedef struct {
    const char *topic;
    const uint8_t *payload;
    size_t payload_len;
    uint8_t qos;
    bool retain;
} haus_mqtt_will_t;

typedef struct {
    haus_socket_t fd;
    const haus_tls_ops_t *tls;
    bool (*tls_pending)(void *tls_ctx);
    bool connected;
    uint16_t next_pkt_id;
    uint16_t keepalive_s;
    haus_backoff_t backoff;
    uint8_t tx_buf[HAUS_MQTT_BUF_SIZE];
    uint8_t rx_buf[HAUS_MQTT_BUF_SIZE];
    /* A PUBLISH that came while the client waited for an acknowledgement, for the next poll. */
    haus_mqtt_message_t held;
    bool has_held;
    uint16_t dropped; /* PUBLISH packets that came while one was already held */
} haus_mqtt_client_t;

void haus_mqtt_init(haus_mqtt_client_t *c, uint16_t keepalive_s);
/** Connects (through `tls` when given), sends CONNECT and waits for an accepting CONNACK. */
bool haus_mqtt_connect(haus_mqtt_client_t *c, const haus_net_policy_t *policy,
                       const haus_net_addr_t *addr, const char *client_id, const char *username,
                       const char *password, const haus_tls_ops_t *tls, uint32_t timeout_ms);
/** Extended connect with optional TLS SNI hostname, Last Will (LWT), and clean_session flag. */
bool haus_mqtt_connect_ex(haus_mqtt_client_t *c, const haus_net_policy_t *policy,
                          const haus_net_addr_t *addr, const char *sni_host, const char *client_id,
                          const char *username, const char *password, const haus_mqtt_will_t *will,
                          bool clean_session, const haus_tls_ops_t *tls, uint32_t timeout_ms);
/** QoS 0 or 1 (waits for its PUBACK); the topic has no wildcards and is not empty. */
bool haus_mqtt_publish(haus_mqtt_client_t *c, const char *topic, const uint8_t *payload,
                       size_t payload_len, uint8_t qos, bool retain);
bool haus_mqtt_subscribe(haus_mqtt_client_t *c, const char *topic_filter, uint8_t qos);
bool haus_mqtt_unsubscribe(haus_mqtt_client_t *c, const char *topic_filter);
bool haus_mqtt_ping(haus_mqtt_client_t *c);
/**
 * The held message if there is one; otherwise reads the next packet. True for a PUBLISH, in
 * `out_msg` (acknowledged at QoS 1). A packet cut short, too large or with QoS 2 or 3 ends the
 * connection.
 */
bool haus_mqtt_poll(haus_mqtt_client_t *c, haus_mqtt_message_t *out_msg);
/** Non-blocking poll: 1 message decoded, 0 nothing ready right now, -1 peer EOF or broken stream. */
int haus_mqtt_poll_nonblock(haus_mqtt_client_t *c, haus_mqtt_message_t *out_msg);
void haus_mqtt_disconnect(haus_mqtt_client_t *c);

#ifdef __cplusplus
}
#endif

#endif
