/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Lightweight RFC 6762 / 6763 mDNS announcement for `_haus._tcp.local` on IPv4 multicast
 * 224.0.0.251:5353. Publishes ONLY non-sensitive discovery metadata (hubId, product, capsRev,
 * api=1) — never credentials, tokens, or pairing setup codes.
 */

#pragma once

#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "lwip/inet.h"
#include "lwip/sockets.h"

static size_t haus_mdns_put_label(uint8_t *buf, size_t cap, size_t pos, const char *label) {
    size_t len = strlen(label);
    if (len == 0U || len > 63U || pos + 1U + len >= cap) return 0U;
    buf[pos++] = (uint8_t)len;
    memcpy(buf + pos, label, len);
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

static void haus_nano_mdns_announce(const char *hub_id, const char *product, uint32_t caps_rev,
                                    uint32_t ipv4_be, uint16_t port) {
    if (!hub_id || !product || ipv4_be == 0U) return;
    uint8_t pkt[512];
    memset(pkt, 0, sizeof(pkt));
    /* Header: ID=0, Flags=0x8400 (QR+AA), ANCOUNT=3 (PTR + SRV + TXT + A => 4 records). */
    haus_mdns_put_u16(pkt + 2U, 0x8400U);
    haus_mdns_put_u16(pkt + 6U, 4U);
    size_t pos = 12U;

    char inst[40];
    char host[40];
    size_t idlen = strlen(hub_id);
    const char *tail = idlen >= 8U ? hub_id + idlen - 8U : hub_id;
    snprintf(inst, sizeof(inst), "haus-%s", tail);
    snprintf(host, sizeof(host), "haus-%s", tail);

    const char *svc_labels[3] = {"_haus", "_tcp", "local"};
    const char *inst_labels[4] = {inst, "_haus", "_tcp", "local"};
    const char *host_labels[2] = {host, "local"};

    /* 1. PTR _haus._tcp.local -> <inst>._haus._tcp.local */
    pos = haus_mdns_put_name(pkt, sizeof(pkt), pos, svc_labels, 3U);
    if (pos == 0U || pos + 10U >= sizeof(pkt)) return;
    haus_mdns_put_u16(pkt + pos, 12U);
    haus_mdns_put_u16(pkt + pos + 2U, 1U);
    haus_mdns_put_u32(pkt + pos + 4U, 120U);
    size_t rdlen_pos = pos + 8U;
    pos += 10U;
    size_t end = haus_mdns_put_name(pkt, sizeof(pkt), pos, inst_labels, 4U);
    if (end == 0U) return;
    haus_mdns_put_u16(pkt + rdlen_pos, (uint16_t)(end - pos));
    pos = end;

    /* 2. SRV <inst>._haus._tcp.local -> <host>.local:<port> */
    pos = haus_mdns_put_name(pkt, sizeof(pkt), pos, inst_labels, 4U);
    if (pos == 0U || pos + 16U >= sizeof(pkt)) return;
    haus_mdns_put_u16(pkt + pos, 33U);
    haus_mdns_put_u16(pkt + pos + 2U, 0x8001U);
    haus_mdns_put_u32(pkt + pos + 4U, 120U);
    rdlen_pos = pos + 8U;
    pos += 10U;
    haus_mdns_put_u16(pkt + pos + 4U, port);
    end = haus_mdns_put_name(pkt, sizeof(pkt), pos + 6U, host_labels, 2U);
    if (end == 0U) return;
    haus_mdns_put_u16(pkt + rdlen_pos, (uint16_t)(end - pos));
    pos = end;

    /* 3. TXT <inst>._haus._tcp.local -> id=...,product=...,capsRev=...,api=1 */
    pos = haus_mdns_put_name(pkt, sizeof(pkt), pos, inst_labels, 4U);
    if (pos == 0U || pos + 10U >= sizeof(pkt)) return;
    haus_mdns_put_u16(pkt + pos, 16U);
    haus_mdns_put_u16(pkt + pos + 2U, 0x8001U);
    haus_mdns_put_u32(pkt + pos + 4U, 120U);
    rdlen_pos = pos + 8U;
    pos += 10U;
    char kv[4][64];
    snprintf(kv[0], sizeof(kv[0]), "id=%s", hub_id);
    snprintf(kv[1], sizeof(kv[1]), "product=%s", product);
    snprintf(kv[2], sizeof(kv[2]), "capsRev=%lu", (unsigned long)caps_rev);
    snprintf(kv[3], sizeof(kv[3]), "api=1");
    end = pos;
    for (size_t i = 0U; i < 4U; ++i) {
        end = haus_mdns_put_label(pkt, sizeof(pkt), end, kv[i]);
        if (end == 0U) return;
    }
    haus_mdns_put_u16(pkt + rdlen_pos, (uint16_t)(end - pos));
    pos = end;

    /* 4. A <host>.local -> ipv4_be */
    pos = haus_mdns_put_name(pkt, sizeof(pkt), pos, host_labels, 2U);
    if (pos == 0U || pos + 14U > sizeof(pkt)) return;
    haus_mdns_put_u16(pkt + pos, 1U);
    haus_mdns_put_u16(pkt + pos + 2U, 0x8001U);
    haus_mdns_put_u32(pkt + pos + 4U, 120U);
    haus_mdns_put_u16(pkt + pos + 8U, 4U);
    memcpy(pkt + pos + 10U, &ipv4_be, 4U);
    pos += 14U;

    int fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (fd < 0) return;
    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_port = htons(5353U);
    dst.sin_addr.s_addr = inet_addr("224.0.0.251");
    (void)sendto(fd, pkt, pos, 0, (const struct sockaddr *)&dst, sizeof(dst));
    close(fd);
}
