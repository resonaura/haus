/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the RFC 6762 / 6763 mDNS / DNS-SD query builder and response parser
 * (haus/net/mdns.hpp). Packets are untrusted: every read is bounds-checked, name compression
 * follows at most 16 pointers, and a name must end with its root label inside the packet. A
 * parsed packet yields PTR, SRV, TXT key=value pairs, A (IPv4) and AAAA (IPv6, with the
 * receiving interface as the zone of link-local addresses).
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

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

/** Query for `service_fqdn` (dot-separated labels of 1..63 bytes); its length, or 0. */
size_t haus_mdns_build_query(const char *service_fqdn, uint16_t qtype, uint8_t *out, size_t cap);

/**
 * Reads the name at `offset` into `out` as dotted text (truncated to fit, NUL-terminated);
 * returns the offset after the name where it started, or 0 when it is malformed.
 */
size_t haus_dns_read_name(const uint8_t *pkt, size_t pkt_len, size_t offset, char *out, size_t out_cap);

/** Appends the key=value items of TXT rdata to `svc` (keys truncated to 23, values to 63 bytes). */
void haus_mdns_parse_txt(const uint8_t *rdata, size_t rdlen, haus_mdns_service_t *svc);

/** Parses a response into `out`; true when it carried a usable record. */
bool haus_mdns_parse_packet(const uint8_t *pkt, size_t pkt_len, uint32_t rx_scope_id, haus_mdns_service_t *out);

/** Value of the first TXT key equal to `key` ignoring ASCII case (RFC 6763 §6.4), or NULL. */
const char *haus_mdns_txt_find(const haus_mdns_service_t *svc, const char *key);

#ifdef __cplusplus
}
#endif
