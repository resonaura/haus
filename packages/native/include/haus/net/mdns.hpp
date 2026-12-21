/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * mDNS / DNS-SD of the native core: constexpr over spans, heap-free. The parser writes into a
 * Sink, so the embedded record (haus_mdns_service_t, 8 TXT items, 4 addresses) and the host
 * profile (haus/host/mdns.hpp, runtime limits) share one algorithm.
 */

#pragma once

#include "haus/net/mdns.h"
#include "haus/policy.hpp"

#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

namespace haus::mdns {

using Packet = std::span<const std::uint8_t>;
using Bytes = std::span<const std::uint8_t>;

inline constexpr unsigned kMaxJumps = 16U;
inline constexpr std::uint32_t kMaxRecords = 64U;
inline constexpr std::size_t kHeader = 12U;

constexpr std::uint16_t be16(Packet p, std::size_t at) {
    return static_cast<std::uint16_t>((static_cast<std::uint16_t>(p[at]) << 8U) | p[at + 1U]);
}

/** Writes a query; on failure returns 0 and may leave a partial header and labels in `out`. */
constexpr std::size_t buildQuery(std::string_view fqdn, std::uint16_t qtype, std::span<std::uint8_t> out) {
    const std::size_t cap = out.size();
    if (cap < 32U) return 0U;
    for (std::size_t i = 0; i < kHeader; ++i) out[i] = 0U;
    out[5] = 1U; // QDCOUNT
    std::size_t pos = kHeader;
    std::string_view cur = fqdn;
    while (!cur.empty()) {
        const std::size_t dot = cur.find('.');
        const std::size_t len = dot == std::string_view::npos ? cur.size() : dot;
        if (len == 0U || len > 63U || pos + 1U + len + 5U > cap) return 0U;
        out[pos++] = static_cast<std::uint8_t>(len);
        for (std::size_t i = 0; i < len; ++i) out[pos + i] = static_cast<std::uint8_t>(cur[i]);
        pos += len;
        if (dot == std::string_view::npos) break;
        cur.remove_prefix(dot + 1U);
    }
    if (pos + 5U > cap) return 0U;
    out[pos++] = 0U;
    out[pos++] = static_cast<std::uint8_t>(qtype >> 8U);
    out[pos++] = static_cast<std::uint8_t>(qtype & 0xFFU);
    out[pos++] = 0U;
    out[pos++] = static_cast<std::uint8_t>(HAUS_DNS_CLASS_IN);
    return pos;
}

/**
 * Reads the name at `offset` as dotted text into `out` (truncated, NUL-terminated once the name
 * ends); returns the offset after the name where it started, or 0 when it is malformed: a label
 * past the packet, a reserved label type, a pointer past the packet, more than 16 pointers, or no
 * root label before the packet ends. Text of a malformed name may be left in `out` unterminated.
 */
constexpr std::size_t readName(Packet pkt, std::size_t offset, std::span<char> out) {
    if (!out.empty()) out[0] = '\0';
    if (offset >= pkt.size()) return 0U;
    std::size_t pos = offset;
    std::size_t endAfter = 0U;
    std::size_t outPos = 0U;
    unsigned jumps = 0U;
    bool rooted = false;
    while (pos < pkt.size()) {
        const std::uint8_t len = pkt[pos];
        if (len == 0U) {
            if (endAfter == 0U) endAfter = pos + 1U;
            rooted = true;
            break;
        }
        if ((len & 0xC0U) == 0xC0U) {
            if (pos + 1U >= pkt.size() || ++jumps > kMaxJumps) {
                if (!out.empty()) out[0] = '\0';
                return 0U;
            }
            const std::size_t target = (static_cast<std::size_t>(len & 0x3FU) << 8U) | pkt[pos + 1U];
            if (target >= pkt.size()) {
                if (!out.empty()) out[0] = '\0';
                return 0U;
            }
            if (endAfter == 0U) endAfter = pos + 2U;
            pos = target;
            continue;
        }
        if ((len & 0xC0U) != 0U || pos + 1U + len > pkt.size()) {
            if (!out.empty()) out[0] = '\0';
            return 0U;
        }
        ++pos;
        if (out.size() > 1U) {
            if (outPos > 0U && outPos + 1U < out.size()) out[outPos++] = '.';
            for (std::size_t i = 0; i < len && outPos + 1U < out.size(); ++i)
                out[outPos++] = static_cast<char>(pkt[pos + i]);
        }
        pos += len;
    }
    if (!out.empty()) out[rooted ? outPos : 0U] = '\0';
    return rooted ? endAfter : 0U;
}

/** Where a parsed packet goes. Names are read into the sink's own buffers. */
template <class S>
concept Sink = requires(S &s, const S &c, Bytes text, const haus_net_addr_t &addr, std::uint16_t port) {
    s.clear();
    { s.serviceName() } -> std::same_as<std::span<char>>;
    { s.targetHost() } -> std::same_as<std::span<char>>;
    s.setPort(port);
    { c.port() } -> std::same_as<std::uint16_t>;
    { c.txtFull() } -> std::same_as<bool>;
    s.addTxt(text, text);
    { c.addrsFull() } -> std::same_as<bool>;
    s.addAddr(addr);
    { s.addrs() } -> std::same_as<std::span<haus_net_addr_t>>;
};

/** Appends the key=value items of TXT rdata; empty items and empty keys are skipped. */
template <Sink S> constexpr void parseTxt(Bytes rdata, S &svc) {
    std::size_t pos = 0U;
    while (pos < rdata.size() && !svc.txtFull()) {
        const std::size_t itemLen = rdata[pos++];
        if (pos + itemLen > rdata.size()) break;
        const Bytes item = rdata.subspan(pos, itemLen);
        pos += itemLen;
        if (itemLen == 0U) continue;
        std::size_t keyLen = itemLen;
        for (std::size_t i = 0; i < itemLen; ++i)
            if (item[i] == '=') {
                keyLen = i;
                break;
            }
        if (keyLen == 0U) continue;
        svc.addTxt(item.first(keyLen), keyLen < itemLen ? item.subspan(keyLen + 1U) : Bytes{});
    }
}

/** Parses a response; true when it carried a PTR or SRV name, a TXT record or an address. */
template <Sink S> constexpr bool parsePacket(Packet pkt, std::uint32_t scope, S &out) {
    if (pkt.size() < kHeader) return false;
    out.clear();
    const std::uint16_t questions = be16(pkt, 4U);
    const std::uint32_t records =
        static_cast<std::uint32_t>(be16(pkt, 6U)) + be16(pkt, 8U) + be16(pkt, 10U); // answers, authority, additional
    if (records == 0U || records > kMaxRecords) return false;

    std::size_t pos = kHeader;
    for (std::uint32_t q = 0; q < questions; ++q) {
        pos = readName(pkt, pos, {});
        if (pos == 0U || pos + 4U > pkt.size()) return false;
        pos += 4U;
    }

    bool any = false;
    for (std::uint32_t r = 0; r < records && pos < pkt.size(); ++r) {
        std::array<char, 96> owner{};
        pos = readName(pkt, pos, owner);
        if (pos == 0U || pos + 10U > pkt.size()) return false;
        const std::uint16_t type = be16(pkt, pos);
        const std::size_t length = be16(pkt, pos + 8U);
        pos += 10U;
        if (pos + length > pkt.size()) return false;
        const Bytes rdata = pkt.subspan(pos, length);
        if (type == HAUS_DNS_TYPE_PTR && out.serviceName()[0] == '\0') {
            if (readName(pkt, pos, out.serviceName()) > 0U) any = true;
        } else if (type == HAUS_DNS_TYPE_SRV && length >= 6U) {
            out.setPort(be16(rdata, 4U));
            if (readName(pkt, pos + 6U, out.targetHost()) > 0U) any = true;
        } else if (type == HAUS_DNS_TYPE_TXT) {
            parseTxt(rdata, out);
            any = true;
        } else if (type == HAUS_DNS_TYPE_A && length == 4U && !out.addrsFull()) {
            out.addAddr(net::ipv4(rdata[0], rdata[1], rdata[2], rdata[3], out.port()));
            any = true;
        } else if (type == HAUS_DNS_TYPE_AAAA && length == 16U && !out.addrsFull()) {
            const net::V6 bytes = rdata.first<16>();
            out.addAddr(net::ipv6(bytes, net::linkLocal(bytes) ? scope : 0U, out.port()));
            any = true;
        }
        pos += length;
    }
    for (haus_net_addr_t &addr : out.addrs())
        if (addr.port == 0U) addr.port = out.port();
    return any;
}

namespace detail {

constexpr char lower(char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c; }

/** C strings (up to `cap` bytes of `a`) equal ignoring ASCII case. */
constexpr bool equalsIgnoringCase(const char *a, std::size_t cap, std::string_view b) {
    std::size_t i = 0;
    for (; i < cap && a[i] != '\0'; ++i)
        if (i >= b.size() || lower(a[i]) != lower(b[i])) return false;
    return i == b.size();
}

/** Copies what fits of `from` into the zeroed `to`, keeping its NUL. */
template <std::size_t N> constexpr void copy(Bytes from, char (&to)[N]) {
    const std::size_t n = from.size() < N ? from.size() : N - 1U;
    for (std::size_t i = 0; i < n; ++i) to[i] = static_cast<char>(from[i]);
}

} // namespace detail

/** The embedded record: what does not fit is dropped, as the C ABI always did. */
class Embedded {
  public:
    constexpr explicit Embedded(haus_mdns_service_t &s) : s_(s) {}
    constexpr void clear() { s_ = haus_mdns_service_t{}; }
    constexpr std::span<char> serviceName() { return s_.service_name; }
    constexpr std::span<char> targetHost() { return s_.target_host; }
    constexpr void setPort(std::uint16_t port) { s_.port = port; }
    constexpr std::uint16_t port() const { return s_.port; }
    constexpr bool txtFull() const { return s_.txt_count >= HAUS_MDNS_MAX_TXT; }
    constexpr void addTxt(Bytes key, Bytes value) {
        haus_mdns_txt_kv_t &kv = s_.txt[s_.txt_count++];
        kv = haus_mdns_txt_kv_t{};
        detail::copy(key, kv.key);
        detail::copy(value, kv.value);
    }
    constexpr bool addrsFull() const { return s_.addr_count >= HAUS_MDNS_MAX_ADDRS; }
    constexpr void addAddr(const haus_net_addr_t &addr) { s_.addrs[s_.addr_count++] = addr; }
    constexpr std::span<haus_net_addr_t> addrs() { return std::span{s_.addrs}.first(s_.addr_count); }

  private:
    haus_mdns_service_t &s_;
};

static_assert(Sink<Embedded>);

/** Value of the first TXT key equal to `key` ignoring ASCII case, or nullptr. */
constexpr const char *txtFind(const haus_mdns_service_t &svc, std::string_view key) {
    const std::size_t count = svc.txt_count < HAUS_MDNS_MAX_TXT ? svc.txt_count : HAUS_MDNS_MAX_TXT;
    for (std::size_t i = 0; i < count; ++i)
        if (detail::equalsIgnoringCase(svc.txt[i].key, sizeof svc.txt[i].key, key)) return svc.txt[i].value;
    return nullptr;
}

} // namespace haus::mdns
