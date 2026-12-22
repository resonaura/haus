/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Genuine RFC 6762 / 6763 mDNS/DNS-SD responder for Haus Nano/Mini (Wave 1 §8.1).
 * Advertises the canonical `_haus-hub._tcp.local` service with PTR/SRV/TXT/A records,
 * joins multicast 224.0.0.251:5353 to answer live DNS-SD queries (supporting both multicast
 * and QU unicast responses), refreshes before TTL expiry, handles IP address changes cleanly,
 * and sends TTL=0 goodbye packets on IP loss or shutdown.
 */

#pragma once

#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "lwip/inet.h"
#include "lwip/sockets.h"

#define HAUS_MDNS_TTL_SEC 120U
#define HAUS_MDNS_REFRESH_MS 60000ULL

typedef struct {
    int sock;
    bool active;
    char hub_id[48];
    char home_id[48];
    char product[16];
    char tls_fp[65];
    char inst[40];
    char host[40];
    uint32_t caps_rev;
    uint32_t ipv4_be;
    uint16_t port;
    uint64_t last_announce_ms;
} haus_nano_mdns_t;

static haus_nano_mdns_t g_nano_mdns = {.sock = -1};

static size_t haus_mdns_put_label(uint8_t *buf, size_t cap, size_t pos, const char *label) {
    size_t len = strlen(label);
    if (len == 0U || len > 63U || pos + 1U + len >= cap) return 0U;
    buf[pos++] = (uint8_t)len;
    memcpy(buf + pos, label, len);
    return pos + len;
}

static size_t haus_mdns_put_txt(uint8_t *buf, size_t cap, size_t pos, const char *txt) {
    size_t len = strlen(txt);
    if (len == 0U || len > 255U || pos + 1U + len >= cap) return 0U;
    buf[pos++] = (uint8_t)len;
    memcpy(buf + pos, txt, len);
    return pos + len;
}

static size_t haus_mdns_put_name(uint8_t *buf, size_t cap, size_t pos, const char *const *labels,
                                 size_t count) {
    for (size_t i = 0U; i < count; ++i) {
        pos = haus_mdns_put_label(buf, cap, pos, labels[i]);
        if (pos == 0U) return 0U;
    }
    if (pos >= cap) return 0U;
    buf[pos++] = 0U;
    return pos;
}

static void haus_mdns_put_u16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v >> 8U);
    p[1] = (uint8_t)(v & 0xffU);
}

static void haus_mdns_put_u32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24U);
    p[1] = (uint8_t)((v >> 16U) & 0xffU);
    p[2] = (uint8_t)((v >> 8U) & 0xffU);
    p[3] = (uint8_t)(v & 0xffU);
}

static size_t haus_mdns_build_response(const haus_nano_mdns_t *m, uint32_t ttl, uint8_t *pkt,
                                       size_t cap) {
    if (!m || !m->active || m->ipv4_be == 0U || cap < 512U) return 0U;
    memset(pkt, 0, cap);
    /* Header: ID=0, Flags=0x8400 (QR+AA), ANCOUNT=5 (meta-PTR + PTR + SRV + TXT + A). */
    haus_mdns_put_u16(pkt + 2U, 0x8400U);
    haus_mdns_put_u16(pkt + 6U, 5U);
    size_t pos = 12U;

    const char *meta_labels[4] = {"_services", "_dns-sd", "_udp", "local"};
    const char *svc_labels[3] = {"_haus-hub", "_tcp", "local"};
    const char *inst_labels[4] = {m->inst, "_haus-hub", "_tcp", "local"};
    const char *host_labels[2] = {m->host, "local"};

    /* 1. PTR _services._dns-sd._udp.local -> _haus-hub._tcp.local */
    pos = haus_mdns_put_name(pkt, cap, pos, meta_labels, 4U);
    if (pos == 0U || pos + 10U >= cap) return 0U;
    haus_mdns_put_u16(pkt + pos, 12U);
    haus_mdns_put_u16(pkt + pos + 2U, 1U);
    haus_mdns_put_u32(pkt + pos + 4U, ttl);
    size_t rdlen_pos = pos + 8U;
    pos += 10U;
    size_t end = haus_mdns_put_name(pkt, cap, pos, svc_labels, 3U);
    if (end == 0U) return 0U;
    haus_mdns_put_u16(pkt + rdlen_pos, (uint16_t)(end - pos));
    pos = end;

    /* 2. PTR _haus-hub._tcp.local -> <inst>._haus-hub._tcp.local */
    pos = haus_mdns_put_name(pkt, cap, pos, svc_labels, 3U);
    if (pos == 0U || pos + 10U >= cap) return 0U;
    haus_mdns_put_u16(pkt + pos, 12U);
    haus_mdns_put_u16(pkt + pos + 2U, 1U);
    haus_mdns_put_u32(pkt + pos + 4U, ttl);
    rdlen_pos = pos + 8U;
    pos += 10U;
    end = haus_mdns_put_name(pkt, cap, pos, inst_labels, 4U);
    if (end == 0U) return 0U;
    haus_mdns_put_u16(pkt + rdlen_pos, (uint16_t)(end - pos));
    pos = end;

    /* 3. SRV <inst>._haus-hub._tcp.local -> <host>.local:<port> */
    pos = haus_mdns_put_name(pkt, cap, pos, inst_labels, 4U);
    if (pos == 0U || pos + 16U >= cap) return 0U;
    haus_mdns_put_u16(pkt + pos, 33U);
    haus_mdns_put_u16(pkt + pos + 2U, 0x8001U);
    haus_mdns_put_u32(pkt + pos + 4U, ttl);
    rdlen_pos = pos + 8U;
    pos += 10U;
    haus_mdns_put_u16(pkt + pos + 4U, m->port);
    end = haus_mdns_put_name(pkt, cap, pos + 6U, host_labels, 2U);
    if (end == 0U) return 0U;
    haus_mdns_put_u16(pkt + rdlen_pos, (uint16_t)(end - pos));
    pos = end;

    /* 4. TXT <inst>._haus-hub._tcp.local -> canonical Haus TXT keys */
    pos = haus_mdns_put_name(pkt, cap, pos, inst_labels, 4U);
    if (pos == 0U || pos + 10U >= cap) return 0U;
    haus_mdns_put_u16(pkt + pos, 16U);
    haus_mdns_put_u16(pkt + pos + 2U, 0x8001U);
    haus_mdns_put_u32(pkt + pos + 4U, ttl);
    rdlen_pos = pos + 8U;
    pos += 10U;
    char kv[96];
    end = pos;
    end = haus_mdns_put_txt(pkt, cap, end, "protocol=1");
    if (end == 0U) return 0U;
    snprintf(kv, sizeof(kv), "hubId=%s", m->hub_id);
    if ((end = haus_mdns_put_txt(pkt, cap, end, kv)) == 0U) return 0U;
    snprintf(kv, sizeof(kv), "homeId=%s", m->home_id);
    if ((end = haus_mdns_put_txt(pkt, cap, end, kv)) == 0U) return 0U;
    snprintf(kv, sizeof(kv), "product=%s", m->product);
    if ((end = haus_mdns_put_txt(pkt, cap, end, kv)) == 0U) return 0U;
    snprintf(kv, sizeof(kv), "capsRev=%lu", (unsigned long)m->caps_rev);
    if ((end = haus_mdns_put_txt(pkt, cap, end, kv)) == 0U) return 0U;
    if ((end = haus_mdns_put_txt(pkt, cap, end, "tls=1")) == 0U) return 0U;
    if (m->tls_fp[0] != '\0') {
        snprintf(kv, sizeof(kv), "fingerprint=%s", m->tls_fp);
        if ((end = haus_mdns_put_txt(pkt, cap, end, kv)) == 0U) return 0U;
    }
    haus_mdns_put_u16(pkt + rdlen_pos, (uint16_t)(end - pos));
    pos = end;

    /* 5. A <host>.local -> ipv4_be */
    pos = haus_mdns_put_name(pkt, cap, pos, host_labels, 2U);
    if (pos == 0U || pos + 14U > cap) return 0U;
    haus_mdns_put_u16(pkt + pos, 1U);
    haus_mdns_put_u16(pkt + pos + 2U, 0x8001U);
    haus_mdns_put_u32(pkt + pos + 4U, ttl);
    haus_mdns_put_u16(pkt + pos + 8U, 4U);
    memcpy(pkt + pos + 10U, &m->ipv4_be, 4U);
    return pos + 14U;
}

static __attribute__((noinline)) void haus_mdns_send_packet(const haus_nano_mdns_t *m, uint32_t ttl,
                                  const struct sockaddr_in *unicast_dst) {
    if (!m || m->sock < 0) return;
    uint8_t *pkt = (uint8_t *)malloc(768U);
    if (!pkt) return;
    size_t len = haus_mdns_build_response(m, ttl, pkt, 768U);
    if (len > 0U) {
        struct sockaddr_in mcast;
        memset(&mcast, 0, sizeof(mcast));
        mcast.sin_family = AF_INET;
        mcast.sin_port = htons(5353U);
        mcast.sin_addr.s_addr = inet_addr("224.0.0.251");
        const struct sockaddr_in *dst = unicast_dst ? unicast_dst : &mcast;
        (void)sendto(m->sock, pkt, len, 0, (const struct sockaddr *)dst, sizeof(*dst));
    }
    free(pkt);
}

static bool haus_mdns_open_socket(haus_nano_mdns_t *m) {
    if (m->sock >= 0) return true;
    int fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (fd < 0) return false;
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    struct sockaddr_in bind_addr;
    memset(&bind_addr, 0, sizeof(bind_addr));
    bind_addr.sin_family = AF_INET;
    bind_addr.sin_port = htons(5353U);
    bind_addr.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(fd, (const struct sockaddr *)&bind_addr, sizeof(bind_addr)) < 0) {
        close(fd);
        return false;
    }
    struct ip_mreq mreq;
    memset(&mreq, 0, sizeof(mreq));
    mreq.imr_multiaddr.s_addr = inet_addr("224.0.0.251");
    mreq.imr_interface.s_addr = htonl(INADDR_ANY);
    (void)setsockopt(fd, IPPROTO_IP, IP_ADD_MEMBERSHIP, &mreq, sizeof(mreq));
    uint8_t ttl = 255U;
    (void)setsockopt(fd, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, sizeof(ttl));
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) (void)fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    m->sock = fd;
    return true;
}

static bool haus_mdns_query_matches(const uint8_t *buf, size_t len, const haus_nano_mdns_t *m,
                                    bool *out_unicast) {
    if (len < 12U || (buf[2] & 0x80U) != 0U) return false; /* Must be a DNS query (QR=0). */
    uint16_t qdcount = (uint16_t)((buf[4] << 8U) | buf[5]);
    if (qdcount == 0U || qdcount > 16U) return false;
    size_t pos = 12U;
    for (uint16_t q = 0U; q < qdcount && pos < len; ++q) {
        char qname[128];
        size_t qlen = 0U;
        while (pos < len) {
            uint8_t lab = buf[pos++];
            if (lab == 0U) break;
            if ((lab & 0xc0U) != 0U || pos + lab > len) return false;
            if (qlen > 0U && qlen < sizeof(qname) - 1U) qname[qlen++] = '.';
            for (uint8_t i = 0U; i < lab && qlen < sizeof(qname) - 1U; ++i) {
                char c = (char)buf[pos + i];
                if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
                qname[qlen++] = c;
            }
            pos += lab;
        }
        qname[qlen] = '\0';
        if (pos + 4U > len) return false;
        uint16_t qclass = (uint16_t)((buf[pos + 2U] << 8U) | buf[pos + 3U]);
        pos += 4U;
        char full_inst[96], full_host[64];
        snprintf(full_inst, sizeof(full_inst), "%s._haus-hub._tcp.local", m->inst);
        snprintf(full_host, sizeof(full_host), "%s.local", m->host);
        if (strcasecmp(qname, "_haus-hub._tcp.local") == 0 ||
            strcasecmp(qname, "_services._dns-sd._udp.local") == 0 ||
            strcasecmp(qname, full_inst) == 0 || strcasecmp(qname, full_host) == 0) {
            if (out_unicast) *out_unicast = (qclass & 0x8000U) != 0U;
            return true;
        }
    }
    return false;
}

static void haus_nano_mdns_goodbye(void) {
    if (!g_nano_mdns.active) return;
    haus_mdns_send_packet(&g_nano_mdns, 0U, NULL);
    g_nano_mdns.active = false;
    if (g_nano_mdns.sock >= 0) {
        close(g_nano_mdns.sock);
        g_nano_mdns.sock = -1;
    }
}

static __attribute__((noinline)) void haus_nano_mdns_start(const char *hub_id, const char *home_id, const char *product,
                                 const char *tls_fp, uint32_t caps_rev, uint32_t ipv4_be,
                                 uint16_t port, uint64_t now_ms) {
    if (!hub_id || !product || ipv4_be == 0U) return;
    if (g_nano_mdns.active && g_nano_mdns.ipv4_be != ipv4_be) {
        haus_mdns_send_packet(&g_nano_mdns, 0U, NULL); /* Goodbye old IP on address change. */
    }
    if (!haus_mdns_open_socket(&g_nano_mdns)) return;
    strncpy(g_nano_mdns.hub_id, hub_id, sizeof(g_nano_mdns.hub_id) - 1U);
    g_nano_mdns.hub_id[sizeof(g_nano_mdns.hub_id) - 1U] = '\0';
    strncpy(g_nano_mdns.home_id, home_id ? home_id : "", sizeof(g_nano_mdns.home_id) - 1U);
    g_nano_mdns.home_id[sizeof(g_nano_mdns.home_id) - 1U] = '\0';
    strncpy(g_nano_mdns.product, product, sizeof(g_nano_mdns.product) - 1U);
    g_nano_mdns.product[sizeof(g_nano_mdns.product) - 1U] = '\0';
    if (tls_fp && tls_fp[0] != '\0') {
        strncpy(g_nano_mdns.tls_fp, tls_fp, sizeof(g_nano_mdns.tls_fp) - 1U);
        g_nano_mdns.tls_fp[sizeof(g_nano_mdns.tls_fp) - 1U] = '\0';
    } else {
        g_nano_mdns.tls_fp[0] = '\0';
    }
    size_t idlen = strlen(hub_id);
    const char *tail = idlen >= 8U ? hub_id + idlen - 8U : hub_id;
    snprintf(g_nano_mdns.inst, sizeof(g_nano_mdns.inst), "haus-%.8s", tail);
    snprintf(g_nano_mdns.host, sizeof(g_nano_mdns.host), "haus-%.8s", tail);
    g_nano_mdns.caps_rev = caps_rev;
    g_nano_mdns.ipv4_be = ipv4_be;
    g_nano_mdns.port = port;
    g_nano_mdns.active = true;
    g_nano_mdns.last_announce_ms = now_ms;
    /* RFC 6762 §8.3: announce twice on startup/IP change for reliable discovery. */
    haus_mdns_send_packet(&g_nano_mdns, HAUS_MDNS_TTL_SEC, NULL);
    haus_mdns_send_packet(&g_nano_mdns, HAUS_MDNS_TTL_SEC, NULL);
}

static __attribute__((noinline)) void haus_nano_mdns_poll(haus_hub_t *hub, SemaphoreHandle_t hub_lock,
                                                          uint64_t now_ms) {
    if (!g_nano_mdns.active || g_nano_mdns.sock < 0) return;
    uint8_t *rx = (uint8_t *)malloc(512U);
    if (rx) {
        for (int i = 0; i < 8; ++i) {
            struct sockaddr_in src;
            socklen_t slen = sizeof(src);
            ssize_t n = recvfrom(g_nano_mdns.sock, rx, 512U, 0, (struct sockaddr *)&src, &slen);
            if (n <= 0) break;
            bool unicast = false;
            if (haus_mdns_query_matches(rx, (size_t)n, &g_nano_mdns, &unicast)) {
                haus_mdns_send_packet(&g_nano_mdns, HAUS_MDNS_TTL_SEC, unicast ? &src : NULL);
            } else if (hub != NULL && n >= 12 && (rx[2] & 0x80U) != 0U) {
                haus_mdns_service_t *svc = (haus_mdns_service_t *)calloc(1U, sizeof(haus_mdns_service_t));
                haus_hap_advert_t adv;
                if (svc && haus_mdns_parse_packet(rx, (size_t)n, 0U, svc)) {
                    haus_net_addr_t addr = svc->addr_count > 0U ? svc->addrs[0] : (haus_net_addr_t){0};
                    if (addr.family == HAUS_ADDR_NONE) {
                        const uint8_t *b = (const uint8_t *)&src.sin_addr.s_addr;
                        addr = haus_addr_ipv4(b[0], b[1], b[2], b[3], svc->port);
                    } else if (addr.port == 0U) {
                        addr.port = svc->port;
                    }
                    if (strstr(svc->service_name, "_hap._tcp") != NULL && haus_hap_advert_read(svc, &adv)) {
                        if (hub_lock) xSemaphoreTake(hub_lock, portMAX_DELAY);
                        haus_hub_hap_on_advert(hub, &adv, &addr, svc->service_name, now_ms);
                        if (hub_lock) xSemaphoreGive(hub_lock);
                    } else if (strstr(svc->service_name, "_esphomelib._tcp") != NULL) {
                        char mac[24] = {0};
                        for (uint8_t t = 0U; t < svc->txt_count; ++t) {
                            if (strcmp(svc->txt[t].key, "mac") == 0) {
                                strncpy(mac, svc->txt[t].value, sizeof(mac) - 1U);
                                break;
                            }
                        }
                        if (hub_lock) xSemaphoreTake(hub_lock, portMAX_DELAY);
                        haus_hub_esphome_on_advert(hub, mac, svc->service_name, &addr, now_ms);
                        if (hub_lock) xSemaphoreGive(hub_lock);
                    } else if (strstr(svc->service_name, "_ewelink._tcp") != NULL ||
                               strstr(svc->service_name, "_hwenergy._tcp") != NULL) {
                        const bool is_sonoff = strstr(svc->service_name, "_ewelink._tcp") != NULL;
                        const char *want_key = is_sonoff ? "id" : "serial";
                        const char *sid = NULL;
                        for (uint8_t t = 0U; t < svc->txt_count; ++t) {
                            if (strcmp(svc->txt[t].key, want_key) == 0 && svc->txt[t].value[0] != '\0') {
                                sid = svc->txt[t].value;
                                break;
                            }
                        }
                        if (sid != NULL) {
                            if (addr.port == 0U) addr.port = is_sonoff ? 8081U : 80U;
                            if (hub_lock) xSemaphoreTake(hub_lock, portMAX_DELAY);
                            haus_hub_lan_on_advert(hub, is_sonoff ? HAUS_PROTO_SONOFF_LAN : HAUS_PROTO_HOMEWIZARD, sid, &addr);
                            if (hub_lock) xSemaphoreGive(hub_lock);
                        }
                    }
                }
                free(svc);
            }
        }
        free(rx);
    }
    if (now_ms >= g_nano_mdns.last_announce_ms + HAUS_MDNS_REFRESH_MS) {
        g_nano_mdns.last_announce_ms = now_ms;
        haus_mdns_send_packet(&g_nano_mdns, HAUS_MDNS_TTL_SEC, NULL);
    }
}
