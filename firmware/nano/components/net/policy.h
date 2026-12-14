/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

// Local network interface, address, and protocol capability policy.
// Supports RFC1918/RFC3927 IPv4 AND IPv6 link-local (with mandatory scope_id), ULA (fc00::/7),
// and explicitly authorized external Thread Border Router OMR prefixes, while denying public WAN.
typedef enum {
    HAUS_ADDR_NONE = 0,
    HAUS_ADDR_IPV4 = 4,
    HAUS_ADDR_IPV6 = 6,
} haus_addr_family_t;

typedef enum {
    HAUS_NET_CAP_HTTP = 1U << 0,
    HAUS_NET_CAP_HTTPS = 1U << 1,
    HAUS_NET_CAP_MQTT = 1U << 2,
    HAUS_NET_CAP_MQTTS = 1U << 3,
    HAUS_NET_CAP_HAP = 1U << 4,
    HAUS_NET_CAP_MATTER = 1U << 5,
    HAUS_NET_CAP_MDNS = 1U << 6,
    HAUS_NET_CAP_THREAD_EXT_BR = 1U << 7,
} haus_net_cap_t;

typedef struct {
    uint8_t family; // HAUS_ADDR_IPV4 or HAUS_ADDR_IPV6
    uint8_t bytes[16];
    uint32_t scope_id; // Mandatory non-zero interface/zone ID for IPv6 fe80::/10
    uint16_t port;
} haus_net_addr_t;

#define HAUS_POLICY_MAX_V6_PREFIXES 4U

typedef struct {
    uint32_t allowed_caps;
    bool allow_loopback; // False in production; explicit true only for local loopback tests.
    bool allow_ipv4_link_local;
    bool allow_ipv6_ula;
    bool allow_ipv6_link_local;
    uint8_t ext_prefix_count;
    uint8_t ext_prefixes[HAUS_POLICY_MAX_V6_PREFIXES][16];
    uint8_t ext_prefix_lens[HAUS_POLICY_MAX_V6_PREFIXES]; // e.g., 64 for Thread OMR prefix
} haus_net_policy_t;

static inline void haus_net_policy_default(haus_net_policy_t *p) {
    memset(p, 0, sizeof(*p));
    p->allowed_caps = HAUS_NET_CAP_HTTP | HAUS_NET_CAP_HTTPS | HAUS_NET_CAP_MQTT |
                      HAUS_NET_CAP_MQTTS | HAUS_NET_CAP_HAP | HAUS_NET_CAP_MATTER |
                      HAUS_NET_CAP_MDNS | HAUS_NET_CAP_THREAD_EXT_BR;
    p->allow_loopback = false;
    p->allow_ipv4_link_local = true;
    p->allow_ipv6_ula = true;
    p->allow_ipv6_link_local = true;
}

static inline bool haus_net_policy_add_v6_prefix(haus_net_policy_t *p, const uint8_t prefix[16],
                                                 uint8_t prefix_len) {
    if (!p || !prefix || prefix_len < 16U || prefix_len > 128U) return false;
    if (p->ext_prefix_count >= HAUS_POLICY_MAX_V6_PREFIXES) return false;
    memcpy(p->ext_prefixes[p->ext_prefix_count], prefix, 16U);
    p->ext_prefix_lens[p->ext_prefix_count] = prefix_len;
    p->ext_prefix_count++;
    return true;
}

static inline haus_net_addr_t haus_addr_ipv4(uint8_t a, uint8_t b, uint8_t c, uint8_t d,
                                             uint16_t port) {
    haus_net_addr_t out;
    memset(&out, 0, sizeof(out));
    out.family = HAUS_ADDR_IPV4;
    out.bytes[0] = a;
    out.bytes[1] = b;
    out.bytes[2] = c;
    out.bytes[3] = d;
    out.port = port;
    return out;
}

static inline haus_net_addr_t haus_addr_ipv6(const uint8_t addr[16], uint32_t scope_id,
                                             uint16_t port) {
    haus_net_addr_t out;
    memset(&out, 0, sizeof(out));
    out.family = HAUS_ADDR_IPV6;
    if (addr) memcpy(out.bytes, addr, 16U);
    out.scope_id = scope_id;
    out.port = port;
    return out;
}

static inline bool haus_ipv4_is_private_or_ll(const uint8_t ip[4], bool allow_ll,
                                              bool allow_loopback) {
    if (ip[0] == 0U || ip[0] >= 224U) return false; // Unspecified, multicast, broadcast/reserved
    if (ip[0] == 127U) return allow_loopback;
    if (ip[0] == 10U) return true;
    if (ip[0] == 172U && ip[1] >= 16U && ip[1] <= 31U) return true;
    if (ip[0] == 192U && ip[1] == 168U) return true;
    if (allow_ll && ip[0] == 169U && ip[1] == 254U) return true;
    return false;
}

static inline bool haus_ipv6_prefix_match(const uint8_t addr[16], const uint8_t prefix[16],
                                          uint8_t bits) {
    size_t full = bits / 8U;
    uint8_t rem = (uint8_t)(bits % 8U);
    if (full > 0U && memcmp(addr, prefix, full) != 0) return false;
    if (rem > 0U) {
        uint8_t mask = (uint8_t)(0xffU << (8U - rem));
        if ((addr[full] & mask) != (prefix[full] & mask)) return false;
    }
    return true;
}

static inline bool haus_ipv6_is_unspecified(const uint8_t a[16]) {
    uint8_t acc = 0U;
    for (size_t i = 0; i < 16U; ++i) acc |= a[i];
    return acc == 0U;
}

static inline bool haus_ipv6_is_loopback(const uint8_t a[16]) {
    for (size_t i = 0; i < 15U; ++i) {
        if (a[i] != 0U) return false;
    }
    return a[15] == 1U;
}

static inline bool haus_ipv6_is_v4_mapped(const uint8_t a[16]) {
    for (size_t i = 0; i < 10U; ++i) {
        if (a[i] != 0U) return false;
    }
    return a[10] == 0xffU && a[11] == 0xffU;
}

static inline bool haus_ipv6_is_link_local(const uint8_t a[16]) {
    return a[0] == 0xfeU && (a[1] & 0xc0U) == 0x80U; // fe80::/10
}

static inline bool haus_ipv6_is_ula(const uint8_t a[16]) {
    return (a[0] & 0xfeU) == 0xfcU; // fc00::/7 (includes fd00::/8 Thread/Matter ULA)
}

static inline bool haus_net_policy_check(const haus_net_policy_t *policy,
                                         const haus_net_addr_t *addr, uint32_t required_cap) {
    if (!policy || !addr) return false;
    if (required_cap != 0U && (policy->allowed_caps & required_cap) == 0U) return false;

    if (addr->family == HAUS_ADDR_IPV4) {
        return haus_ipv4_is_private_or_ll(addr->bytes, policy->allow_ipv4_link_local,
                                          policy->allow_loopback);
    }
    if (addr->family == HAUS_ADDR_IPV6) {
        if (haus_ipv6_is_unspecified(addr->bytes) || addr->bytes[0] == 0xffU) return false;
        if (haus_ipv6_is_loopback(addr->bytes)) return policy->allow_loopback;
        if (haus_ipv6_is_v4_mapped(addr->bytes)) {
            return haus_ipv4_is_private_or_ll(addr->bytes + 12, policy->allow_ipv4_link_local,
                                              policy->allow_loopback);
        }
        if (haus_ipv6_is_link_local(addr->bytes)) {
            // Link-local IPv6 MUST specify a valid non-zero interface scope_id.
            return policy->allow_ipv6_link_local && addr->scope_id != 0U;
        }
        if (haus_ipv6_is_ula(addr->bytes)) return policy->allow_ipv6_ula;
        for (uint8_t i = 0; i < policy->ext_prefix_count; ++i) {
            if (haus_ipv6_prefix_match(addr->bytes, policy->ext_prefixes[i],
                                       policy->ext_prefix_lens[i])) {
                return (policy->allowed_caps & HAUS_NET_CAP_THREAD_EXT_BR) != 0U;
            }
        }
        return false;
    }
    return false;
}

static inline int haus_net_addr_format(const haus_net_addr_t *addr, char *buf, size_t cap) {
    if (!addr || !buf || cap < 8U) return -1;
    if (addr->family == HAUS_ADDR_IPV4) {
        return snprintf(buf, cap, "%u.%u.%u.%u", addr->bytes[0], addr->bytes[1], addr->bytes[2],
                        addr->bytes[3]);
    }
    if (addr->family == HAUS_ADDR_IPV6) {
        uint16_t w[8];
        for (size_t i = 0; i < 8U; ++i) {
            w[i] = (uint16_t)(((uint16_t)addr->bytes[i * 2U] << 8) | addr->bytes[i * 2U + 1U]);
        }
        if (haus_ipv6_is_link_local(addr->bytes) && addr->scope_id != 0U) {
            return snprintf(buf, cap, "%x:%x:%x:%x:%x:%x:%x:%x%%%lu", w[0], w[1], w[2], w[3], w[4],
                            w[5], w[6], w[7], (unsigned long)addr->scope_id);
        }
        return snprintf(buf, cap, "%x:%x:%x:%x:%x:%x:%x:%x", w[0], w[1], w[2], w[3], w[4], w[5],
                        w[6], w[7]);
    }
    return -1;
}
