/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The C11 behaviour with the port's name fix applied: what the port must produce. The C code
 * accepted a name that, after a compression pointer, ran off the end of the packet without a
 * root label. The fixed reader is the C11 reader plus that check, and the fixed packet parser
 * repeats the C11 packet loop over it, reusing the C11 TXT parser and address constructors. When
 * the fix changes no name, the fixed parser must reproduce the C11 parser exactly; the test
 * checks that, so the copy of the loop is itself verified.
 */

#pragma once

#include "haus/net/mdns.h"

#include <cstddef>
#include <cstdint>
#include <cstring>

extern "C" {
size_t ref_mdns_build_query(const char *service_fqdn, uint16_t qtype, uint8_t *out, size_t cap);
size_t ref_dns_read_name(const uint8_t *pkt, size_t pkt_len, size_t offset, char *out, size_t out_cap);
void ref_mdns_parse_txt(const uint8_t *rdata, size_t rdlen, haus_mdns_service_t *svc);
bool ref_mdns_parse_packet(const uint8_t *pkt, size_t pkt_len, uint32_t rx_scope_id, haus_mdns_service_t *out);
const char *ref_mdns_txt_find(const haus_mdns_service_t *svc, const char *key);
haus_net_addr_t ref_addr_ipv4(uint8_t a, uint8_t b, uint8_t c, uint8_t d, uint16_t port);
haus_net_addr_t ref_addr_ipv6(const uint8_t addr[16], uint32_t scope_id, uint16_t port);
bool ref_ipv6_is_link_local(const uint8_t a[16]);
}

namespace mdnstest {

/** Whether the name at `offset`, followed as the C code follows it, reaches a root label. */
inline bool rooted(const uint8_t *pkt, size_t len, size_t offset) {
    size_t pos = offset;
    unsigned jumps = 0U;
    while (pos < len) {
        const uint8_t l = pkt[pos];
        if (l == 0U) return true;
        if ((l & 0xC0U) == 0xC0U) {
            if (pos + 1U >= len || ++jumps > 16U) return false;
            const size_t target = (static_cast<size_t>(l & 0x3FU) << 8U) | pkt[pos + 1U];
            if (target >= len) return false;
            pos = target;
            continue;
        }
        if ((l & 0xC0U) != 0U || pos + 1U + l > len) return false;
        pos += 1U + l;
    }
    return false;
}

struct Fixed {
    unsigned changed = 0U; // names the fix refused

    size_t readName(const uint8_t *pkt, size_t len, size_t offset, char *out, size_t cap) {
        const size_t r = ref_dns_read_name(pkt, len, offset, out, cap);
        if (r != 0U && !rooted(pkt, len, offset)) {
            ++changed;
            return 0U;
        }
        return r;
    }

    static uint16_t be16(const uint8_t *p) { return static_cast<uint16_t>((p[0] << 8U) | p[1]); }

    bool parse(const uint8_t *pkt, size_t len, uint32_t scope, haus_mdns_service_t *out) {
        if (len < 12U) return false;
        std::memset(out, 0, sizeof *out);
        const uint16_t qd = be16(pkt + 4);
        const uint32_t total = static_cast<uint32_t>(be16(pkt + 6)) + be16(pkt + 8) + be16(pkt + 10);
        if (total == 0U || total > 64U) return false;
        size_t pos = 12U;
        for (uint16_t q = 0; q < qd; ++q) {
            pos = readName(pkt, len, pos, nullptr, 0U);
            if (pos == 0U || pos + 4U > len) return false;
            pos += 4U;
        }
        bool any = false;
        for (uint32_t r = 0; r < total && pos < len; ++r) {
            char owner[96];
            pos = readName(pkt, len, pos, owner, sizeof owner);
            if (pos == 0U || pos + 10U > len) return false;
            const uint16_t type = be16(pkt + pos);
            const uint16_t rdlen = be16(pkt + pos + 8);
            pos += 10U;
            if (pos + rdlen > len) return false;
            const uint8_t *rdata = pkt + pos;
            if (type == HAUS_DNS_TYPE_PTR && out->service_name[0] == '\0') {
                if (readName(pkt, len, pos, out->service_name, sizeof out->service_name) > 0U) any = true;
            } else if (type == HAUS_DNS_TYPE_SRV && rdlen >= 6U) {
                out->port = be16(rdata + 4);
                if (readName(pkt, len, pos + 6U, out->target_host, sizeof out->target_host) > 0U) any = true;
            } else if (type == HAUS_DNS_TYPE_TXT) {
                ref_mdns_parse_txt(rdata, rdlen, out);
                any = true;
            } else if (type == HAUS_DNS_TYPE_A && rdlen == 4U && out->addr_count < HAUS_MDNS_MAX_ADDRS) {
                out->addrs[out->addr_count++] = ref_addr_ipv4(rdata[0], rdata[1], rdata[2], rdata[3], out->port);
                any = true;
            } else if (type == HAUS_DNS_TYPE_AAAA && rdlen == 16U && out->addr_count < HAUS_MDNS_MAX_ADDRS) {
                const uint32_t sc = ref_ipv6_is_link_local(rdata) ? scope : 0U;
                out->addrs[out->addr_count++] = ref_addr_ipv6(rdata, sc, out->port);
                any = true;
            }
            pos += rdlen;
        }
        for (uint8_t i = 0; i < out->addr_count; ++i)
            if (out->addrs[i].port == 0U) out->addrs[i].port = out->port;
        return any;
    }
};

} // namespace mdnstest
