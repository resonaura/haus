/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI types for outbound TLS client factories and hardened MQTT broker/device metadata.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/net/http.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_HUB_MQTT_TOPIC_MAX 96U
#define HAUS_HUB_MQTT_HOST_MAX 64U
#define HAUS_HUB_MQTT_DISC_PFX_MAX 24U
#define HAUS_HUB_MQTT_CA_MAX 1600U
#define HAUS_MQTT_OP_RING_CAP 16U

typedef struct {
    const char *sni_host;
    const char *ca_pem;
    size_t ca_pem_len;
    bool has_sha256_pin;
    uint8_t sha256_pin[32];
    uint32_t timeout_ms;
} haus_tls_client_cfg_t;

typedef struct {
    char cmd_topic[HAUS_HUB_MQTT_TOPIC_MAX];
    char state_topic[HAUS_HUB_MQTT_TOPIC_MAX];
    char avail_topic[HAUS_HUB_MQTT_TOPIC_MAX];
    char level_cmd_topic[HAUS_HUB_MQTT_TOPIC_MAX];
    char level_state_topic[HAUS_HUB_MQTT_TOPIC_MAX];
    uint32_t cap_mask;
    uint8_t qos;
} haus_hub_mqtt_topics_t;

typedef struct {
    bool configured;
    bool connected;
    bool use_tls;
    bool has_tls_pin;
    bool has_ca_pem;
    bool discovery_enabled;
    bool in_drain;
    bool resub_pending;
    uint16_t keepalive_s;
    haus_net_addr_t broker;
    char username[32];
    char topic_prefix[32];
    char tls_hostname[HAUS_HUB_MQTT_HOST_MAX];
    uint8_t tls_pin[32];
    char discovery_prefix[HAUS_HUB_MQTT_DISC_PFX_MAX];
    uint64_t next_reconnect_ms;
    uint64_t next_ping_ms;
    uint64_t last_activity_ms;
    uint32_t backoff_failures;
    uint32_t dropped_malformed;
    uint32_t dropped_dup;
    uint32_t pub_delivered;
    uint32_t discovery_admitted;
    uint32_t discovery_rejected;
    uint32_t session_gen;
    uint64_t op_ring[HAUS_MQTT_OP_RING_CAP];
    uint8_t op_head;
    uint8_t op_count;
} haus_hub_mqtt_cfg_t;

typedef struct {
    haus_net_addr_t broker;
    const char *username;
    const char *password;
    const char *topic_prefix;
    bool use_tls;
    const char *tls_hostname;
    bool has_tls_pin;
    uint8_t tls_pin[32];
    const char *ca_pem;
    size_t ca_pem_len;
    bool discovery_enabled;
    const char *discovery_prefix;
    uint16_t keepalive_s;
} haus_hub_mqtt_ext_t;

#ifdef __cplusplus
}
#endif
