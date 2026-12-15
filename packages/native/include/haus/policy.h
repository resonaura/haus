/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Local network address and protocol capability policy (C ABI): RFC 1918/3927 IPv4, IPv6
 * link-local (with a mandatory scope id), ULA (fc00::/7) and explicitly authorized external
 * Thread Border Router OMR prefixes are allowed; public WAN addresses are denied.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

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
    uint32_t scope_id; // mandatory non-zero interface/zone id for IPv6 fe80::/10
    uint16_t port;
} haus_net_addr_t;

#define HAUS_POLICY_MAX_V6_PREFIXES 4U

typedef struct {
    uint32_t allowed_caps;
    bool allow_loopback; // false in production; true only for local loopback tests
    bool allow_ipv4_link_local;
    bool allow_ipv6_ula;
    bool allow_ipv6_link_local;
    uint8_t ext_prefix_count;
    uint8_t ext_prefixes[HAUS_POLICY_MAX_V6_PREFIXES][16];
    uint8_t ext_prefix_lens[HAUS_POLICY_MAX_V6_PREFIXES]; // e.g. 64 for a Thread OMR prefix
} haus_net_policy_t;

/** Every capability, IPv4 link-local, ULA and IPv6 link-local allowed; loopback denied. */
void haus_net_policy_default(haus_net_policy_t *p);
/** Authorizes an external border router prefix of 16..128 bits; false when full. */
bool haus_net_policy_add_v6_prefix(haus_net_policy_t *p, const uint8_t prefix[16], uint8_t prefix_len);

haus_net_addr_t haus_addr_ipv4(uint8_t a, uint8_t b, uint8_t c, uint8_t d, uint16_t port);
/** `addr` NULL gives the unspecified address. */
haus_net_addr_t haus_addr_ipv6(const uint8_t addr[16], uint32_t scope_id, uint16_t port);

bool haus_ipv4_is_private_or_ll(const uint8_t ip[4], bool allow_ll, bool allow_loopback);
/** `bits` above 128 match nothing. */
bool haus_ipv6_prefix_match(const uint8_t addr[16], const uint8_t prefix[16], uint8_t bits);
bool haus_ipv6_is_unspecified(const uint8_t a[16]);
bool haus_ipv6_is_loopback(const uint8_t a[16]);
bool haus_ipv6_is_v4_mapped(const uint8_t a[16]);
bool haus_ipv6_is_link_local(const uint8_t a[16]);
bool haus_ipv6_is_ula(const uint8_t a[16]);

/** True when the policy allows `required_cap` (0: none needed) towards `addr`. */
bool haus_net_policy_check(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t required_cap);
/**
 * Writes the address as text (link-local IPv6 with its "%scope"), truncated to `cap` bytes with
 * a terminator, like snprintf. Returns the untruncated length, or -1 (unknown family, `cap` < 8).
 */
int haus_net_addr_format(const haus_net_addr_t *addr, char *buf, size_t cap);

#ifdef __cplusplus
}
#endif
