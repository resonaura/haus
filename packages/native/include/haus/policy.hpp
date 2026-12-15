/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Local network policy of the shared native core (Phase 78 §5.2): which addresses and protocol
 * capabilities a hub may use, and address formatting. Constant-evaluable; no heap, exceptions
 * or RTTI in this header.
 */

#pragma once

#include "haus/policy.h"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <span>

namespace haus::net {

using V4 = std::span<const std::uint8_t, 4>;
using V6 = std::span<const std::uint8_t, 16>;

inline constexpr std::uint32_t kAllCaps = HAUS_NET_CAP_HTTP | HAUS_NET_CAP_HTTPS | HAUS_NET_CAP_MQTT |
                                          HAUS_NET_CAP_MQTTS | HAUS_NET_CAP_HAP | HAUS_NET_CAP_MATTER |
                                          HAUS_NET_CAP_MDNS | HAUS_NET_CAP_THREAD_EXT_BR;

constexpr haus_net_policy_t defaultPolicy() {
    haus_net_policy_t p{};
    p.allowed_caps = kAllCaps;
    p.allow_loopback = false;
    p.allow_ipv4_link_local = true;
    p.allow_ipv6_ula = true;
    p.allow_ipv6_link_local = true;
    return p;
}

/** Authorizes an external border router prefix of 16..128 bits; false when full. */
constexpr bool addPrefix(haus_net_policy_t &p, V6 prefix, std::uint8_t bits) {
    if (bits < 16U || bits > 128U || p.ext_prefix_count >= HAUS_POLICY_MAX_V6_PREFIXES) return false;
    std::ranges::copy(prefix, p.ext_prefixes[p.ext_prefix_count]);
    p.ext_prefix_lens[p.ext_prefix_count] = bits;
    ++p.ext_prefix_count;
    return true;
}

constexpr haus_net_addr_t ipv4(std::uint8_t a, std::uint8_t b, std::uint8_t c, std::uint8_t d, std::uint16_t port) {
    haus_net_addr_t out{};
    out.family = HAUS_ADDR_IPV4;
    out.bytes[0] = a;
    out.bytes[1] = b;
    out.bytes[2] = c;
    out.bytes[3] = d;
    out.port = port;
    return out;
}

constexpr haus_net_addr_t ipv6(V6 bytes, std::uint32_t scope, std::uint16_t port) {
    haus_net_addr_t out{};
    out.family = HAUS_ADDR_IPV6;
    std::ranges::copy(bytes, out.bytes);
    out.scope_id = scope;
    out.port = port;
    return out;
}

/** RFC 1918 private, optionally RFC 3927 link-local and loopback; never 0/8 or 224/3. */
constexpr bool privateV4(V4 ip, bool allowLinkLocal, bool allowLoopback) {
    if (ip[0] == 0U || ip[0] >= 224U) return false;
    if (ip[0] == 127U) return allowLoopback;
    if (ip[0] == 10U) return true;
    if (ip[0] == 172U && ip[1] >= 16U && ip[1] <= 31U) return true;
    if (ip[0] == 192U && ip[1] == 168U) return true;
    return allowLinkLocal && ip[0] == 169U && ip[1] == 254U;
}

/** The first `bits` bits are equal; more than 128 bits match nothing. */
constexpr bool prefixMatch(V6 addr, V6 prefix, std::uint8_t bits) {
    if (bits > 128U) return false;
    const std::size_t full = bits / 8U;
    const auto rem = static_cast<std::uint8_t>(bits % 8U);
    if (!std::equal(addr.begin(), addr.begin() + static_cast<std::ptrdiff_t>(full), prefix.begin())) return false;
    if (rem == 0U) return true;
    const auto mask = static_cast<std::uint8_t>(0xFFU << (8U - rem));
    return (addr[full] & mask) == (prefix[full] & mask);
}

constexpr bool unspecified(V6 a) {
    return std::ranges::all_of(a, [](std::uint8_t b) { return b == 0U; });
}

constexpr bool loopback(V6 a) {
    return std::all_of(a.begin(), a.begin() + 15, [](std::uint8_t b) { return b == 0U; }) && a[15] == 1U;
}

constexpr bool v4Mapped(V6 a) {
    return std::all_of(a.begin(), a.begin() + 10, [](std::uint8_t b) { return b == 0U; }) && a[10] == 0xFFU &&
           a[11] == 0xFFU;
}

constexpr bool linkLocal(V6 a) { return a[0] == 0xFEU && (a[1] & 0xC0U) == 0x80U; } // fe80::/10
constexpr bool ula(V6 a) { return (a[0] & 0xFEU) == 0xFCU; }                         // fc00::/7

/** True when the policy allows `cap` (0: none needed) towards `addr`. */
constexpr bool allowed(const haus_net_policy_t &p, const haus_net_addr_t &addr, std::uint32_t cap) {
    if (cap != 0U && (p.allowed_caps & cap) == 0U) return false;
    const V6 a(addr.bytes);
    if (addr.family == HAUS_ADDR_IPV4) return privateV4(a.first<4>(), p.allow_ipv4_link_local, p.allow_loopback);
    if (addr.family != HAUS_ADDR_IPV6) return false;
    if (unspecified(a) || a[0] == 0xFFU) return false; // multicast
    if (loopback(a)) return p.allow_loopback;
    if (v4Mapped(a)) return privateV4(a.last<4>(), p.allow_ipv4_link_local, p.allow_loopback);
    if (linkLocal(a)) return p.allow_ipv6_link_local && addr.scope_id != 0U;
    if (ula(a)) return p.allow_ipv6_ula;
    const std::uint8_t prefixes = std::min<std::uint8_t>(p.ext_prefix_count, HAUS_POLICY_MAX_V6_PREFIXES);
    for (std::uint8_t i = 0; i < prefixes; ++i)
        if (prefixMatch(a, V6(p.ext_prefixes[i]), p.ext_prefix_lens[i]))
            return (p.allowed_caps & HAUS_NET_CAP_THREAD_EXT_BR) != 0U;
    return false;
}

namespace detail {

/** Collects text up to its full length (an address needs at most 50 bytes). */
struct Text {
    std::array<char, 64> chars{};
    std::size_t size = 0U;

    constexpr void put(char c) { chars[size++] = c; }
    constexpr void decimal(std::uint32_t v) {
        char digits[10] = {};
        std::size_t n = 0;
        do digits[n++] = static_cast<char>('0' + v % 10U);
        while ((v /= 10U) != 0U);
        while (n > 0U) put(digits[--n]);
    }
    constexpr void hex(std::uint16_t v) { // lowercase, no leading zeros, like %x
        constexpr char kDigits[] = "0123456789abcdef";
        bool started = false;
        for (int shift = 12; shift >= 0; shift -= 4) {
            const auto nibble = static_cast<std::uint32_t>((v >> shift) & 0xFU);
            started = started || nibble != 0U || shift == 0;
            if (started) put(kDigits[nibble]);
        }
    }
};

} // namespace detail

/**
 * Writes the address (link-local IPv6 with its "%scope") into `buf`, truncated with a terminator
 * like snprintf. Returns the untruncated length, or -1 (unknown family, fewer than 8 bytes).
 */
constexpr int format(const haus_net_addr_t &addr, std::span<char> buf) {
    if (buf.size() < 8U) return -1;
    detail::Text text;
    if (addr.family == HAUS_ADDR_IPV4) {
        for (std::size_t i = 0; i < 4U; ++i) {
            if (i > 0U) text.put('.');
            text.decimal(addr.bytes[i]);
        }
    } else if (addr.family == HAUS_ADDR_IPV6) {
        for (std::size_t i = 0; i < 8U; ++i) {
            if (i > 0U) text.put(':');
            text.hex(static_cast<std::uint16_t>((addr.bytes[i * 2U] << 8U) | addr.bytes[i * 2U + 1U]));
        }
        if (linkLocal(V6(addr.bytes)) && addr.scope_id != 0U) {
            text.put('%');
            text.decimal(addr.scope_id);
        }
    } else {
        return -1;
    }
    const std::size_t kept = std::min(text.size, buf.size() - 1U);
    std::copy_n(text.chars.begin(), kept, buf.begin());
    buf[kept] = '\0';
    return static_cast<int>(text.size);
}

} // namespace haus::net
