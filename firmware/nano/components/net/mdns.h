/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "policy.h"

// RFC 6762 / 6763 mDNS / DNS-SD query builder and compression-safe response parser.
// Extracts PTR, SRV, TXT key=value pairs, A (IPv4), and AAAA (IPv6 + rx_scope_id).
#define HAUS_DNS_TYPE_A 1U
#define HAUS_DNS_TYPE_PTR 12U
#define HAUS_DNS_TYPE_TXT 16U
#define HAUS_DNS_TYPE_AAAA 28U
#define HAUS_DNS_TYPE_SRV 33U
#define HAUS_DNS_CLASS_IN 1U
#define HAUS_MDNS_MAX_TXT 8U
#define HAUS_MDNS_MAX_ADDRS 4U

typedef struct {
    char key[24];
    char value[64];
} haus_mdns_txt_kv_t;

typedef struct {
    char service_name[96];
    char target_host[96];
    uint16_t port;
    uint8_t txt_count;
    haus_mdns_txt_kv_t txt[HAUS_MDNS_MAX_TXT];
    uint8_t addr_count;
    haus_net_addr_t addrs[HAUS_MDNS_MAX_ADDRS];
} haus_mdns_service_t;

static inline uint16_t haus_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

static inline size_t haus_mdns_build_query(const char *service_fqdn, uint16_t qtype, uint8_t *out,
                                           size_t cap) {
    if (!service_fqdn || !out || cap < 32U) return 0U;
    memset(out, 0, 12U);
    out[5] = 1U; // QDCOUNT = 1
    size_t pos = 12U;
    const char *cur = service_fqdn;
    while (*cur) {
        const char *dot = strchr(cur, '.');
        size_t len = dot ? (size_t)(dot - cur) : strlen(cur);
        if (len == 0U || len > 63U || pos + 1U + len + 5U > cap) return 0U;
        out[pos++] = (uint8_t)len;
        memcpy(out + pos, cur, len);
        pos += len;
        if (!dot) break;
        cur = dot + 1;
    }
    if (pos + 5U > cap) return 0U;
    out[pos++] = 0U;
    out[pos++] = (uint8_t)(qtype >> 8);
    out[pos++] = (uint8_t)(qtype & 0xffU);
    out[pos++] = 0U;
    out[pos++] = (uint8_t)HAUS_DNS_CLASS_IN;
    return pos;
}

// Bounds-checked DNS name reader with pointer-loop defense (max 16 jumps).
static inline size_t haus_dns_read_name(const uint8_t *pkt, size_t pkt_len, size_t offset,
                                        char *out, size_t out_cap) {
    if (!pkt || offset >= pkt_len) return 0U;
    size_t pos = offset, end_after = 0U, out_pos = 0U;
    unsigned jumps = 0U;
    while (pos < pkt_len) {
        uint8_t len = pkt[pos];
        if (len == 0U) {
            if (end_after == 0U) end_after = pos + 1U;
            break;
        }
        if ((len & 0xc0U) == 0xc0U) {
            if (pos + 1U >= pkt_len || ++jumps > 16U) return 0U;
            size_t target = (size_t)(((len & 0x3fU) << 8) | pkt[pos + 1U]);
            if (target >= pkt_len) return 0U;
            if (end_after == 0U) end_after = pos + 2U;
            pos = target;
            continue;
        }
        if ((len & 0xc0U) != 0U || pos + 1U + len > pkt_len) return 0U;
        pos++;
        if (out && out_cap > 1U) {
            if (out_pos > 0U && out_pos + 1U < out_cap) out[out_pos++] = '.';
            for (uint8_t i = 0; i < len && out_pos + 1U < out_cap; ++i) {
                out[out_pos++] = (char)pkt[pos + i];
            }
        }
        pos += len;
    }
    if (out && out_cap > 0U) out[out_pos] = '\0';
    return end_after;
}

static inline void haus_mdns_parse_txt(const uint8_t *rdata, size_t rdlen,
                                       haus_mdns_service_t *svc) {
    size_t pos = 0U;
    while (pos < rdlen && svc->txt_count < HAUS_MDNS_MAX_TXT) {
        uint8_t item_len = rdata[pos++];
        if (pos + item_len > rdlen) break;
        const uint8_t *item = rdata + pos;
        pos += item_len;
        if (item_len == 0U) continue;
        const uint8_t *eq = (const uint8_t *)memchr(item, '=', item_len);
        size_t klen = eq ? (size_t)(eq - item) : item_len;
        size_t vlen = eq ? (size_t)(item_len - klen - 1U) : 0U;
        if (klen == 0U) continue;
        haus_mdns_txt_kv_t *kv = &svc->txt[svc->txt_count++];
        memset(kv, 0, sizeof(*kv));
        if (klen >= sizeof(kv->key)) klen = sizeof(kv->key) - 1U;
        if (vlen >= sizeof(kv->value)) vlen = sizeof(kv->value) - 1U;
        memcpy(kv->key, item, klen);
        if (eq && vlen > 0U) memcpy(kv->value, eq + 1, vlen);
    }
}

static inline bool haus_mdns_parse_packet(const uint8_t *pkt, size_t pkt_len, uint32_t rx_scope_id,
                                          haus_mdns_service_t *out) {
    if (!pkt || !out || pkt_len < 12U) return false;
    memset(out, 0, sizeof(*out));
    uint16_t qdcount = haus_be16(pkt + 4);
    uint16_t ancount = haus_be16(pkt + 6);
    uint16_t nscount = haus_be16(pkt + 8);
    uint16_t arcount = haus_be16(pkt + 10);
    uint32_t total_rr = (uint32_t)ancount + nscount + arcount;
    if (total_rr == 0U || total_rr > 64U) return false;

    size_t pos = 12U;
    for (uint16_t q = 0; q < qdcount; ++q) {
        pos = haus_dns_read_name(pkt, pkt_len, pos, NULL, 0U);
        if (pos == 0U || pos + 4U > pkt_len) return false;
        pos += 4U;
    }

    bool got_any = false;
    for (uint32_t r = 0; r < total_rr && pos < pkt_len; ++r) {
        char rr_name[96];
        pos = haus_dns_read_name(pkt, pkt_len, pos, rr_name, sizeof(rr_name));
        if (pos == 0U || pos + 10U > pkt_len) return false;
        uint16_t rtype = haus_be16(pkt + pos);
        uint16_t rdlen = haus_be16(pkt + pos + 8);
        pos += 10U;
        if (pos + rdlen > pkt_len) return false;
        const uint8_t *rdata = pkt + pos;

        if (rtype == HAUS_DNS_TYPE_PTR && out->service_name[0] == '\0') {
            if (haus_dns_read_name(pkt, pkt_len, pos, out->service_name,
                                   sizeof(out->service_name)) > 0U)
                got_any = true;
        } else if (rtype == HAUS_DNS_TYPE_SRV && rdlen >= 6U) {
            out->port = haus_be16(rdata + 4);
            if (haus_dns_read_name(pkt, pkt_len, pos + 6U, out->target_host,
                                   sizeof(out->target_host)) > 0U)
                got_any = true;
        } else if (rtype == HAUS_DNS_TYPE_TXT) {
            haus_mdns_parse_txt(rdata, rdlen, out);
            got_any = true;
        } else if (rtype == HAUS_DNS_TYPE_A && rdlen == 4U &&
                   out->addr_count < HAUS_MDNS_MAX_ADDRS) {
            out->addrs[out->addr_count++] =
                haus_addr_ipv4(rdata[0], rdata[1], rdata[2], rdata[3], out->port);
            got_any = true;
        } else if (rtype == HAUS_DNS_TYPE_AAAA && rdlen == 16U &&
                   out->addr_count < HAUS_MDNS_MAX_ADDRS) {
            uint32_t sc = haus_ipv6_is_link_local(rdata) ? rx_scope_id : 0U;
            out->addrs[out->addr_count++] = haus_addr_ipv6(rdata, sc, out->port);
            got_any = true;
        }
        pos += rdlen;
    }
    for (uint8_t i = 0; i < out->addr_count; ++i) {
        if (out->addrs[i].port == 0U) out->addrs[i].port = out->port;
    }
    return got_any;
}

static inline const char *haus_mdns_txt_find(const haus_mdns_service_t *svc, const char *key) {
    if (!svc || !key) return NULL;
    for (uint8_t i = 0; i < svc->txt_count; ++i) {
        if (strcmp(svc->txt[i].key, key) == 0) return svc->txt[i].value;
    }
    return NULL;
}
