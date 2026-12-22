/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome Native API client (C ABI): plaintext (0x00) and Noise_NNpsk0_25519_ChaChaPoly_SHA256
 * (0x01) framing over TCP port 6053, compact Protobuf varint messages, entity enumeration
 * (with mandatory camera detection), multi-entity commands, keepalive ping, graceful disconnect,
 * non-blocking state polling, and FoxyIR IR transceiver support.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/platform/net.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_ESPHOME_MSG_HELLO_REQ 1U
#define HAUS_ESPHOME_MSG_HELLO_RESP 2U
#define HAUS_ESPHOME_MSG_CONNECT_REQ 3U
#define HAUS_ESPHOME_MSG_CONNECT_RESP 4U
#define HAUS_ESPHOME_MSG_DISCONNECT_REQ 5U
#define HAUS_ESPHOME_MSG_DISCONNECT_RESP 6U
#define HAUS_ESPHOME_MSG_PING_REQ 7U
#define HAUS_ESPHOME_MSG_PING_RESP 8U
#define HAUS_ESPHOME_MSG_DEVICE_INFO_REQ 9U
#define HAUS_ESPHOME_MSG_DEVICE_INFO_RESP 10U
#define HAUS_ESPHOME_MSG_LIST_ENTITIES_REQ 11U
#define HAUS_ESPHOME_MSG_LIST_BINARY_SENSOR 12U
#define HAUS_ESPHOME_MSG_LIST_COVER 13U
#define HAUS_ESPHOME_MSG_LIST_FAN 14U
#define HAUS_ESPHOME_MSG_LIST_LIGHT 15U
#define HAUS_ESPHOME_MSG_LIST_SENSOR 16U
#define HAUS_ESPHOME_MSG_LIST_SWITCH 17U
#define HAUS_ESPHOME_MSG_LIST_TEXT_SENSOR 18U
#define HAUS_ESPHOME_MSG_LIST_DONE 19U
#define HAUS_ESPHOME_MSG_SUBSCRIBE_STATES_REQ 20U
#define HAUS_ESPHOME_MSG_BINARY_SENSOR_STATE 21U
#define HAUS_ESPHOME_MSG_COVER_STATE 22U
#define HAUS_ESPHOME_MSG_FAN_STATE 23U
#define HAUS_ESPHOME_MSG_LIGHT_STATE 24U
#define HAUS_ESPHOME_MSG_SENSOR_STATE 25U
#define HAUS_ESPHOME_MSG_SWITCH_STATE 26U
#define HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE 27U
#define HAUS_ESPHOME_MSG_COVER_CMD 30U
#define HAUS_ESPHOME_MSG_FAN_CMD 31U
#define HAUS_ESPHOME_MSG_LIGHT_CMD 32U
#define HAUS_ESPHOME_MSG_SWITCH_CMD 33U
#define HAUS_ESPHOME_MSG_LIST_CAMERA 43U
#define HAUS_ESPHOME_MSG_LIST_CLIMATE 46U
#define HAUS_ESPHOME_MSG_CLIMATE_STATE 47U
#define HAUS_ESPHOME_MSG_CLIMATE_CMD 48U
#define HAUS_ESPHOME_MSG_LIST_LOCK 58U
#define HAUS_ESPHOME_MSG_LOCK_STATE 59U
#define HAUS_ESPHOME_MSG_LOCK_CMD 60U
#define HAUS_ESPHOME_MSG_LIST_BUTTON 61U
#define HAUS_ESPHOME_MSG_BUTTON_CMD 62U
#define HAUS_ESPHOME_MSG_LIST_TEXT 95U
#define HAUS_ESPHOME_MSG_TEXT_STATE 96U
#define HAUS_ESPHOME_MSG_TEXT_CMD 97U

#define HAUS_ESPHOME_MAX_PAYLOAD 2048U

typedef enum {
    HAUS_ESPHOME_ENT_NONE = 0,
    HAUS_ESPHOME_ENT_SWITCH = 1,
    HAUS_ESPHOME_ENT_LIGHT = 2,
    HAUS_ESPHOME_ENT_SENSOR = 3,
    HAUS_ESPHOME_ENT_BINARY_SENSOR = 4,
    HAUS_ESPHOME_ENT_FAN = 5,
    HAUS_ESPHOME_ENT_CLIMATE = 6,
    HAUS_ESPHOME_ENT_COVER = 7,
    HAUS_ESPHOME_ENT_BUTTON = 8,
    HAUS_ESPHOME_ENT_LOCK = 9,
    HAUS_ESPHOME_ENT_TEXT_SENSOR = 10,
    HAUS_ESPHOME_ENT_TEXT = 11,
    HAUS_ESPHOME_ENT_CAMERA = 12,
} haus_esphome_entity_kind_t;

typedef struct {
    uint8_t kind; /* haus_esphome_entity_kind_t */
    uint32_t key;
    uint32_t cap_mask;
    char object_id[32];
    char name[32];
} haus_esphome_entity_t;

typedef struct {
    char name[48];
    char mac[24];
    char project_name[48]; /* "haus.foxyir" identifies FoxyIR IR transceiver nodes */
    char project_version[24];
    uint16_t api_major;
    uint16_t api_minor;
    bool is_foxyir;
} haus_esphome_info_t;

typedef struct {
    uint32_t msg_type;
    uint32_t entity_key;
    bool state_bool;
    bool missing_state;
    int32_t value_i32;  /* brightness 0..255, cover 0..100, fan 0..100, sensor/temp centi-units, lock state */
    int32_t value2_i32; /* color_temp K or climate target_temp centi-C */
    int32_t mode_i32;   /* climate mode */
    bool has_value;
    bool has_value2;
    char text[96]; /* e.g. FoxyIR JSON {"seq":12,"code":"nec:0x4:0x8"} */
} haus_esphome_event_t;

typedef struct {
    haus_socket_t fd;
    bool connected;
    bool encrypted;
    bool auth_failed;
    uint8_t tx_key[32];
    uint8_t rx_key[32];
    uint64_t tx_nonce;
    uint64_t rx_nonce;
    haus_esphome_info_t info;
    bool has_held;
    haus_esphome_event_t held;
} haus_esphome_client_t;

void haus_esphome_init(haus_esphome_client_t *c);

bool haus_esphome_connect(haus_esphome_client_t *c, const haus_net_policy_t *policy,
                          const haus_net_addr_t *addr, const char *client_name,
                          const uint8_t psk32[32], uint32_t timeout_ms);
bool haus_esphome_connect_ex(haus_esphome_client_t *c, const haus_net_policy_t *policy,
                             const haus_net_addr_t *addr, const char *client_name,
                             const uint8_t psk32[32], const char *password, uint32_t timeout_ms);

bool haus_esphome_list_entities(haus_esphome_client_t *c, haus_esphome_entity_t *out_list,
                                size_t max_entities, size_t *out_count, bool *out_camera_detected);
bool haus_esphome_subscribe_states(haus_esphome_client_t *c);
bool haus_esphome_ping(haus_esphome_client_t *c);

bool haus_esphome_switch_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on);
bool haus_esphome_light_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on, uint8_t brightness);
bool haus_esphome_light_ct_cmd(haus_esphome_client_t *c, uint32_t entity_key, uint16_t kelvin);
bool haus_esphome_cover_cmd(haus_esphome_client_t *c, uint32_t entity_key, int32_t position_pct);
bool haus_esphome_fan_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on, uint8_t speed_pct);
bool haus_esphome_climate_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool has_mode, int32_t mode,
                              bool has_target, int32_t target_centi_c);
bool haus_esphome_lock_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool locked);
bool haus_esphome_button_cmd(haus_esphome_client_t *c, uint32_t entity_key);
bool haus_esphome_valid_ir_code(const char *ir_code);
bool haus_esphome_foxyir_tx(haus_esphome_client_t *c, uint32_t entity_key, const char *ir_code);

bool haus_esphome_poll_event(haus_esphome_client_t *c, uint32_t timeout_ms, haus_esphome_event_t *out);
/** Non-blocking poll: 1 event decoded, 0 idle/control frame, -1 peer EOF/disconnect/broken. */
int haus_esphome_poll_nonblock(haus_esphome_client_t *c, haus_esphome_event_t *out);
void haus_esphome_close(haus_esphome_client_t *c);

#ifdef __cplusplus
}
#endif
