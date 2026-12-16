/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Bounded local HTTP/1.1 client and the WLED and Shelly Gen1/Gen2 controllers built on it (C
 * ABI). Requests and responses are formatted and parsed by the portable core (haus/net/http.hpp);
 * bytes move through the platform network interface (haus/platform/net.h) or a TLS layer the
 * caller supplies.
 */

#ifndef HAUS_NET_HTTP_H
#define HAUS_NET_HTTP_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/platform/net.h"
#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_HTTP_MAX_BODY 4096U
#define HAUS_HTTP_DEFAULT_TIMEOUT_MS 3000U
/** A request head (request line and headers) is shorter than this. */
#define HAUS_HTTP_MAX_HEAD 768U
/** A response is read into this many bytes, one of them kept for a terminator. */
#define HAUS_HTTP_MAX_RESPONSE (HAUS_HTTP_MAX_BODY + 1024U)

typedef struct {
    int status_code;
    size_t body_len;
    char body[HAUS_HTTP_MAX_BODY];
} haus_http_response_t;

typedef struct {
    void *tls_ctx;
    int (*connect_tls)(void *ctx, haus_socket_t fd, const char *sni_host);
    int (*send_tls)(void *ctx, const uint8_t *buf, size_t len);
    int (*recv_tls)(void *ctx, uint8_t *buf, size_t len);
    void (*close_tls)(void *ctx);
} haus_tls_ops_t;

/** A byte stream for one exchange: send everything or fail; receive some (> 0), end (0) or fail. */
typedef struct {
    void *ctx;
    bool (*send_all)(void *ctx, const uint8_t *buf, size_t len);
    int (*recv_some)(void *ctx, uint8_t *buf, size_t cap);
} haus_http_stream_t;

/** Checks the policy (and a non-zero port), then opens a TCP connection; HAUS_INVALID_SOCKET when refused. */
haus_socket_t haus_net_tcp_connect(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                   uint32_t required_cap, uint32_t timeout_ms);
bool haus_net_send_all(haus_socket_t fd, const haus_tls_ops_t *tls, const uint8_t *buf, size_t len);
int haus_net_recv_some(haus_socket_t fd, const haus_tls_ops_t *tls, uint8_t *buf, size_t cap);

/**
 * Writes a request head for `addr` with a terminator; returns its length, or 0 when it does not
 * fit in `cap` or a part would change its structure (a method that is not a token, a path that
 * is not an origin-form path without spaces or control characters, a content type with control
 * characters). `body_len` 0 sends no body headers; `content_type` NULL means application/json.
 */
size_t haus_http_format_request(const haus_net_addr_t *addr, const char *method, const char *path,
                                const char *content_type, size_t body_len, char *out, size_t cap);
/**
 * Parses an HTTP/1.x response of `raw_len` bytes. False (a zeroed record) for a missing header
 * end, another protocol, or a status outside 100..599.
 */
bool haus_http_parse_response(const char *raw, size_t raw_len, haus_http_response_t *out);
/** Sends a request over `stream` and parses the response into `out`. */
bool haus_http_exchange(const haus_http_stream_t *stream, const haus_net_addr_t *addr,
                        const char *method, const char *path, const char *content_type,
                        const char *body, size_t body_len, haus_http_response_t *out);
/** Connects (through `tls` when given), exchanges one request, and closes. */
bool haus_http_request(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                       const char *method, const char *path, const char *content_type,
                       const char *body, size_t body_len, const haus_tls_ops_t *tls,
                       uint32_t timeout_ms, haus_http_response_t *out);

/* WLED (/json/info, /json/state). */
bool haus_wled_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                        char *out_mac, size_t mac_cap, char *out_name, size_t name_cap);
bool haus_wled_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                         uint8_t brightness, const uint8_t rgb[3]);

/* Shelly Gen1 (/relay/N?turn=on|off) and Gen2/Gen3 RPC (/rpc/Switch.Set, Shelly.GetDeviceInfo). */
bool haus_shelly_gen1_set_relay(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                uint8_t relay_idx, bool on, bool *out_ison);
bool haus_shelly_gen2_set_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                 uint8_t switch_id, bool on, bool *out_was_on);
bool haus_shelly_gen2_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                               char *out_id, size_t id_cap, char *out_mac, size_t mac_cap);

#ifdef __cplusplus
}
#endif

#endif
