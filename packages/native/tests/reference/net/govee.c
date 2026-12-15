/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/net/lan.h"

#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#if defined(HAUS_DRV_GOVEE) || defined(HAUS_DRV_ALL)

static bool json_extract_str(const char *json, const char *key, char *out, size_t cap) {
    char pat[32];
    int pn = snprintf(pat, sizeof(pat), "\"%s\":\"", key);
    if (pn <= 0 || (size_t)pn >= sizeof(pat)) return false;
    const char *p = strstr(json, pat);
    if (!p) return false;
    p += (size_t)pn;
    size_t i = 0U;
    while (*p && *p != '"' && i + 1U < cap) out[i++] = *p++;
    if (*p != '"') return false;
    out[i] = '\0';
    return i > 0U;
}

static bool json_extract_int(const char *json, const char *key, int *out) {
    char pat[32];
    int pn = snprintf(pat, sizeof(pat), "\"%s\":", key);
    if (pn <= 0 || (size_t)pn >= sizeof(pat)) return false;
    const char *p = strstr(json, pat);
    if (!p) return false;
    p += (size_t)pn;
    while (*p == ' ') p++;
    char *end = NULL;
    long v = strtol(p, &end, 10);
    if (end == p) return false;
    *out = (int)v;
    return true;
}

size_t haus_govee_build_turn_json(char *out, size_t cap, bool on) {
    if (!out || cap == 0U) return 0U;
    int n = snprintf(out, cap, "{\"msg\":{\"cmd\":\"turn\",\"data\":{\"value\":%u}}}", on ? 1U : 0U);
    return (n > 0 && (size_t)n < cap) ? (size_t)n : 0U;
}

size_t haus_govee_build_brightness_json(char *out, size_t cap, uint8_t value) {
    if (!out || cap == 0U) return 0U;
    if (value < 1U) value = 1U;
    if (value > 100U) value = 100U;
    int n = snprintf(out, cap, "{\"msg\":{\"cmd\":\"brightness\",\"data\":{\"value\":%u}}}",
                     (unsigned)value);
    return (n > 0 && (size_t)n < cap) ? (size_t)n : 0U;
}

size_t haus_govee_build_colorwc_json(char *out, size_t cap, uint8_t r, uint8_t g, uint8_t b,
                                     uint16_t kelvin) {
    if (!out || cap == 0U) return 0U;
    int n = snprintf(out, cap,
                     "{\"msg\":{\"cmd\":\"colorwc\",\"data\":{\"color\":{\"r\":%u,\"g\":%u,"
                     "\"b\":%u},\"colorTemInKelvin\":%u}}}",
                     (unsigned)r, (unsigned)g, (unsigned)b, (unsigned)kelvin);
    return (n > 0 && (size_t)n < cap) ? (size_t)n : 0U;
}

bool haus_govee_parse_scan_reply(const char *json, size_t len, haus_govee_scan_dev_t *out) {
    if (!json || !out || len == 0U || len >= 1024U) return false;
    char buf[1024];
    memcpy(buf, json, len);
    buf[len] = '\0';
    memset(out, 0, sizeof(*out));
    if (!strstr(buf, "\"scan\"")) return false;
    return json_extract_str(buf, "ip", out->ip, sizeof(out->ip)) &&
           json_extract_str(buf, "device", out->device, sizeof(out->device)) &&
           json_extract_str(buf, "sku", out->sku, sizeof(out->sku));
}

static bool fill_v4_sockaddr(const haus_net_addr_t *addr, struct sockaddr_in *sin) {
    if (!addr || addr->family != HAUS_ADDR_IPV4 || addr->port == 0U) return false;
    memset(sin, 0, sizeof(*sin));
    sin->sin_family = AF_INET;
    sin->sin_port = htons(addr->port);
    memcpy(&sin->sin_addr, addr->bytes, 4U);
    return true;
}

bool haus_govee_lan_send(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                         const char *json, size_t len) {
    if (!policy || !addr || !json || len == 0U || len > 1024U) return false;
    if (!haus_net_policy_check(policy, addr, HAUS_NET_CAP_HTTP)) return false;
    struct sockaddr_in dst;
    if (!fill_v4_sockaddr(addr, &dst)) return false;
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return false;
    ssize_t sent = sendto(fd, json, len, 0, (const struct sockaddr *)&dst, sizeof(dst));
    close(fd);
    return sent == (ssize_t)len;
}

bool haus_govee_lan_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                              bool on) {
    char body[96];
    size_t len = haus_govee_build_turn_json(body, sizeof(body), on);
    return len > 0U && haus_govee_lan_send(policy, addr, body, len);
}

bool haus_govee_lan_set_brightness(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                   uint8_t brightness) {
    char body[96];
    size_t len = haus_govee_build_brightness_json(body, sizeof(body), brightness);
    return len > 0U && haus_govee_lan_send(policy, addr, body, len);
}

bool haus_govee_lan_set_color(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                              uint8_t r, uint8_t g, uint8_t b, uint16_t kelvin) {
    char body[160];
    size_t len = haus_govee_build_colorwc_json(body, sizeof(body), r, g, b, kelvin);
    return len > 0U && haus_govee_lan_send(policy, addr, body, len);
}

bool haus_govee_lan_query_status(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                 uint32_t timeout_ms, haus_govee_status_t *out) {
    if (!policy || !addr || !out) return false;
    if (!haus_net_policy_check(policy, addr, HAUS_NET_CAP_HTTP)) return false;
    struct sockaddr_in dst;
    if (!fill_v4_sockaddr(addr, &dst)) return false;
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return false;
    struct timeval tv;
    tv.tv_sec = (time_t)(timeout_ms / 1000U);
    tv.tv_usec = (suseconds_t)((timeout_ms % 1000U) * 1000U);
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    static const char req[] = "{\"msg\":{\"cmd\":\"devStatus\",\"data\":{}}}";
    bool ok = false;
    if (sendto(fd, req, sizeof(req) - 1U, 0, (const struct sockaddr *)&dst, sizeof(dst)) ==
        (ssize_t)(sizeof(req) - 1U)) {
        char rx[512];
        ssize_t n = recvfrom(fd, rx, sizeof(rx) - 1U, 0, NULL, NULL);
        if (n > 0) {
            rx[n] = '\0';
            memset(out, 0, sizeof(*out));
            int on_off = 0, bri = 0, rv = 0, gv = 0, bv = 0, kelv = 0;
            if (json_extract_int(rx, "onOff", &on_off)) {
                out->on = (on_off != 0);
                if (json_extract_int(rx, "brightness", &bri)) out->brightness = (uint8_t)bri;
                if (json_extract_int(rx, "r", &rv)) out->r = (uint8_t)rv;
                if (json_extract_int(rx, "g", &gv)) out->g = (uint8_t)gv;
                if (json_extract_int(rx, "b", &bv)) out->b = (uint8_t)bv;
                if (json_extract_int(rx, "colorTemInKelvin", &kelv)) out->kelvin = (uint16_t)kelv;
                ok = true;
            }
        }
    }
    close(fd);
    return ok;
}

#endif
