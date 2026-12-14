/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "policy.h"

// Bounded local HTTP/HTTPS client + WLED and Shelly Gen1/Gen2 protocol controllers.
// Works identically over POSIX sockets (host E2E) and ESP-IDF lwIP sockets (MCU).
#define HAUS_HTTP_MAX_BODY 4096U
#define HAUS_HTTP_DEFAULT_TIMEOUT_MS 3000U

typedef struct {
    int status_code;
    size_t body_len;
    char body[HAUS_HTTP_MAX_BODY];
} haus_http_response_t;

typedef struct {
    void *tls_ctx;
    int (*connect_tls)(void *ctx, int fd, const char *sni_host);
    int (*send_tls)(void *ctx, const uint8_t *buf, size_t len);
    int (*recv_tls)(void *ctx, uint8_t *buf, size_t len);
    void (*close_tls)(void *ctx);
} haus_tls_ops_t;

int haus_net_tcp_connect(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                         uint32_t required_cap, uint32_t timeout_ms);
bool haus_net_send_all(int fd, const haus_tls_ops_t *tls, const uint8_t *buf, size_t len);
int haus_net_recv_some(int fd, const haus_tls_ops_t *tls, uint8_t *buf, size_t cap);

bool haus_http_request(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                       const char *method, const char *path, const char *content_type,
                       const char *body, size_t body_len, const haus_tls_ops_t *tls,
                       uint32_t timeout_ms, haus_http_response_t *out);

// Real WLED controller calls (/json/info, /json/state).
bool haus_wled_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                        char *out_mac, size_t mac_cap, char *out_name, size_t name_cap);
bool haus_wled_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                         uint8_t brightness, const uint8_t rgb[3]);

// Real Shelly Gen1 (/status, /relay/N?turn=on|off) and Gen2/Gen3 RPC (/rpc/Switch.Set).
bool haus_shelly_gen1_set_relay(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                uint8_t relay_idx, bool on, bool *out_ison);
bool haus_shelly_gen2_set_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                 uint8_t switch_id, bool on, bool *out_was_on);
bool haus_shelly_gen2_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                               char *out_id, size_t id_cap, char *out_mac, size_t mac_cap);
