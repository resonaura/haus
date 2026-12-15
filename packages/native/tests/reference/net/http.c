/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Retired C11 HTTP client: the differential oracle for haus/net/http.hpp. */

#include "haus/net/http.h"
#include "haus/pool.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <netinet/in.h>
#include <unistd.h>

int haus_net_tcp_connect(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                         uint32_t required_cap, uint32_t timeout_ms) {
    if (!haus_net_policy_check(policy, addr, required_cap) || addr->port == 0U) return -1;
    int af = (addr->family == HAUS_ADDR_IPV6) ? AF_INET6 : AF_INET;
    int fd = socket(af, SOCK_STREAM, 0);
    if (fd < 0) return -1;

    uint32_t tmo = timeout_ms ? timeout_ms : HAUS_HTTP_DEFAULT_TIMEOUT_MS;
    struct timeval tv;
    tv.tv_sec = (time_t)(tmo / 1000U);
    tv.tv_usec = (suseconds_t)((tmo % 1000U) * 1000U);
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    (void)setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    int rc = -1;
    if (af == AF_INET) {
        struct sockaddr_in sin;
        memset(&sin, 0, sizeof(sin));
        sin.sin_family = AF_INET;
        sin.sin_port = htons(addr->port);
        memcpy(&sin.sin_addr, addr->bytes, 4U);
        rc = connect(fd, (struct sockaddr *)&sin, sizeof(sin));
    } else {
        struct sockaddr_in6 sin6;
        memset(&sin6, 0, sizeof(sin6));
        sin6.sin6_family = AF_INET6;
        sin6.sin6_port = htons(addr->port);
        sin6.sin6_scope_id = addr->scope_id;
        memcpy(&sin6.sin6_addr, addr->bytes, 16U);
        rc = connect(fd, (struct sockaddr *)&sin6, sizeof(sin6));
    }
    if (rc != 0) {
        close(fd);
        return -1;
    }
    return fd;
}

bool haus_net_send_all(int fd, const haus_tls_ops_t *tls, const uint8_t *buf, size_t len) {
    size_t sent = 0U;
    while (sent < len) {
        int n = tls ? tls->send_tls(tls->tls_ctx, buf + sent, len - sent)
                    : (int)send(fd, buf + sent, len - sent, 0);
        if (n <= 0) {
            if (!tls && errno == EINTR) continue;
            return false;
        }
        sent += (size_t)n;
    }
    return true;
}

int haus_net_recv_some(int fd, const haus_tls_ops_t *tls, uint8_t *buf, size_t cap) {
    for (;;) {
        int n = tls ? tls->recv_tls(tls->tls_ctx, buf, cap) : (int)recv(fd, buf, cap, 0);
        if (n < 0 && !tls && errno == EINTR) continue;
        return n;
    }
}

bool haus_http_parse_response(const char *raw, size_t raw_len, haus_http_response_t *out) {
    const char *hdr_end = NULL;
    for (size_t i = 0; i + 3U < raw_len; ++i) {
        if (raw[i] == '\r' && raw[i + 1] == '\n' && raw[i + 2] == '\r' && raw[i + 3] == '\n') {
            hdr_end = raw + i;
            break;
        }
    }
    if (!hdr_end || raw_len < 12U || strncmp(raw, "HTTP/1.", 7U) != 0) return false;
    const char *sp = strchr(raw, ' ');
    if (!sp || sp >= hdr_end) return false;
    out->status_code = atoi(sp + 1);
    const char *body = hdr_end + 4U;
    size_t avail = raw_len - (size_t)(body - raw);
    if (avail >= sizeof(out->body)) avail = sizeof(out->body) - 1U;
    memcpy(out->body, body, avail);
    out->body[avail] = '\0';
    out->body_len = avail;
    return out->status_code >= 100 && out->status_code <= 599;
}

bool haus_http_request(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                       const char *method, const char *path, const char *content_type,
                       const char *body, size_t body_len, const haus_tls_ops_t *tls,
                       uint32_t timeout_ms, haus_http_response_t *out) {
    if (!policy || !addr || !method || !path || path[0] != '/' || !out) return false;
    memset(out, 0, sizeof(*out));
    uint32_t cap = tls ? HAUS_NET_CAP_HTTPS : HAUS_NET_CAP_HTTP;
    int fd = haus_net_tcp_connect(policy, addr, cap, timeout_ms);
    if (fd < 0) return false;

    char host[64];
    if (haus_net_addr_format(addr, host, sizeof(host)) <= 0) {
        close(fd);
        return false;
    }
    if (tls && tls->connect_tls(tls->tls_ctx, fd, host) != 0) {
        close(fd);
        return false;
    }

    char req[768];
    int req_len;
    if (body && body_len > 0U) {
        req_len = snprintf(req, sizeof(req),
                           "%s %s HTTP/1.1\r\nHost: %s%s%s:%u\r\nContent-Type: %s\r\n"
                           "Content-Length: %zu\r\nConnection: close\r\n\r\n",
                           method, path, addr->family == HAUS_ADDR_IPV6 ? "[" : "", host,
                           addr->family == HAUS_ADDR_IPV6 ? "]" : "", (unsigned)addr->port,
                           content_type ? content_type : "application/json", body_len);
    } else {
        req_len = snprintf(req, sizeof(req),
                           "%s %s HTTP/1.1\r\nHost: %s%s%s:%u\r\nConnection: close\r\n\r\n",
                           method, path, addr->family == HAUS_ADDR_IPV6 ? "[" : "", host,
                           addr->family == HAUS_ADDR_IPV6 ? "]" : "", (unsigned)addr->port);
    }
    bool ok = req_len > 0 && (size_t)req_len < sizeof(req) &&
              haus_net_send_all(fd, tls, (const uint8_t *)req, (size_t)req_len);
    if (ok && body && body_len > 0U) {
        ok = haus_net_send_all(fd, tls, (const uint8_t *)body, body_len);
    }

    char raw[HAUS_HTTP_MAX_BODY + 1024U];
    size_t got = 0U;
    while (ok && got + 1U < sizeof(raw)) {
        int n = haus_net_recv_some(fd, tls, (uint8_t *)raw + got, sizeof(raw) - 1U - got);
        if (n == 0) break;
        if (n < 0) {
            if (got > 0U) break;
            ok = false;
            break;
        }
        got += (size_t)n;
    }
    raw[got] = '\0';
    if (tls) tls->close_tls(tls->tls_ctx);
    close(fd);
    return ok && haus_http_parse_response(raw, got, out);
}

bool haus_extract_json_key(const char *json, size_t len, const char *key, char *out,
                                  size_t cap) {
    haus_json_stream_t st;
    haus_json_stream_init(&st, key, len + 16U);
    haus_json_stream_feed(&st, (const uint8_t *)json, len);
    if (!haus_json_stream_found(&st)) return false;
    if (out && cap > 0U) {
        snprintf(out, cap, "%s", st.value);
    }
    return true;
}

bool haus_wled_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                        char *out_mac, size_t mac_cap, char *out_name, size_t name_cap) {
    haus_http_response_t resp;
    if (!haus_http_request(policy, addr, "GET", "/json/info", NULL, NULL, 0U, NULL,
                           HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) ||
        resp.status_code != 200)
        return false;
    bool got_mac = haus_extract_json_key(resp.body, resp.body_len, "mac", out_mac, mac_cap);
    (void)haus_extract_json_key(resp.body, resp.body_len, "name", out_name, name_cap);
    return got_mac;
}

bool haus_wled_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                         uint8_t brightness, const uint8_t rgb[3]) {
    char payload[128];
    int plen;
    if (rgb) {
        plen = snprintf(payload, sizeof(payload), "{\"on\":%s,\"bri\":%u,\"seg\":[{\"col\":[[%u,%u,%u]]}]}",
                        on ? "true" : "false", (unsigned)brightness, (unsigned)rgb[0],
                        (unsigned)rgb[1], (unsigned)rgb[2]);
    } else {
        plen = snprintf(payload, sizeof(payload), "{\"on\":%s,\"bri\":%u}",
                        on ? "true" : "false", (unsigned)brightness);
    }
    if (plen <= 0 || (size_t)plen >= sizeof(payload)) return false;
    haus_http_response_t resp;
    return haus_http_request(policy, addr, "POST", "/json/state", "application/json", payload,
                             (size_t)plen, NULL, HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) &&
           resp.status_code == 200;
}

bool haus_shelly_gen1_set_relay(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                uint8_t relay_idx, bool on, bool *out_ison) {
    char path[48];
    snprintf(path, sizeof(path), "/relay/%u?turn=%s", (unsigned)relay_idx, on ? "on" : "off");
    haus_http_response_t resp;
    if (!haus_http_request(policy, addr, "GET", path, NULL, NULL, 0U, NULL,
                           HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) ||
        resp.status_code != 200)
        return false;
    char val[16];
    if (!haus_extract_json_key(resp.body, resp.body_len, "ison", val, sizeof(val))) return false;
    if (out_ison) *out_ison = (strcmp(val, "true") == 0);
    return true;
}

bool haus_shelly_gen2_set_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                 uint8_t switch_id, bool on, bool *out_was_on) {
    char payload[64];
    int plen = snprintf(payload, sizeof(payload), "{\"id\":%u,\"on\":%s}", (unsigned)switch_id,
                        on ? "true" : "false");
    if (plen <= 0 || (size_t)plen >= sizeof(payload)) return false;
    haus_http_response_t resp;
    if (!haus_http_request(policy, addr, "POST", "/rpc/Switch.Set", "application/json", payload,
                           (size_t)plen, NULL, HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) ||
        resp.status_code != 200)
        return false;
    char val[16];
    if (!haus_extract_json_key(resp.body, resp.body_len, "was_on", val, sizeof(val))) return false;
    if (out_was_on) *out_was_on = (strcmp(val, "true") == 0);
    return true;
}

bool haus_shelly_gen2_get_info(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                               char *out_id, size_t id_cap, char *out_mac, size_t mac_cap) {
    haus_http_response_t resp;
    if (!haus_http_request(policy, addr, "GET", "/rpc/Shelly.GetDeviceInfo", NULL, NULL, 0U, NULL,
                           HAUS_HTTP_DEFAULT_TIMEOUT_MS, &resp) ||
        resp.status_code != 200)
        return false;
    bool got_id = haus_extract_json_key(resp.body, resp.body_len, "id", out_id, id_cap);
    bool got_mac = haus_extract_json_key(resp.body, resp.body_len, "mac", out_mac, mac_cap);
    return got_id && got_mac;
}
