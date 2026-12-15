/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the local network policy (haus/policy.h) over haus/policy.hpp. */

#include "haus/policy.hpp"

#include <initializer_list>
#include <string_view>

namespace {

namespace net = haus::net;

constexpr haus_net_addr_t v6(std::initializer_list<std::uint8_t> head, std::uint32_t scope = 0U) {
    std::uint8_t bytes[16] = {};
    std::size_t i = 0;
    for (const std::uint8_t b : head) bytes[i++] = b;
    return net::ipv6(net::V6(bytes), scope, 80U);
}

constexpr haus_net_addr_t mapped(std::uint8_t a, std::uint8_t b) {
    return v6({0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, a, b, 1, 2});
}

static_assert([] {
    const haus_net_policy_t p = net::defaultPolicy();
    const auto ok = [&](const haus_net_addr_t &a) { return net::allowed(p, a, HAUS_NET_CAP_HTTP); };
    return ok(net::ipv4(10, 0, 0, 1, 80)) && ok(net::ipv4(172, 16, 0, 1, 80)) && ok(net::ipv4(172, 31, 9, 9, 80)) &&
           !ok(net::ipv4(172, 32, 0, 1, 80)) && !ok(net::ipv4(172, 15, 0, 1, 80)) &&
           ok(net::ipv4(192, 168, 1, 1, 80)) && ok(net::ipv4(169, 254, 1, 1, 80)) &&
           !ok(net::ipv4(127, 0, 0, 1, 80)) && !ok(net::ipv4(8, 8, 8, 8, 80)) && !ok(net::ipv4(0, 1, 2, 3, 80)) &&
           !ok(net::ipv4(224, 0, 0, 251, 80)) && ok(v6({0xFE, 0x80}, 3U)) && !ok(v6({0xFE, 0x80})) &&
           ok(v6({0xFE, 0xBF}, 1U)) && ok(v6({0xFD, 0x12})) && ok(v6({0xFC})) && !ok(v6({0x20, 0x01})) &&
           !ok(v6({0xFF, 0x02})) && !ok(v6({})) && !ok(v6({0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1})) &&
           ok(mapped(192, 168)) && !ok(mapped(8, 8));
}(), "default policy: private IPv4, scoped link-local, ULA and mapped private IPv4 only");

static_assert([] {
    haus_net_policy_t p = net::defaultPolicy();
    const std::uint8_t omr[16] = {0x20, 0x01, 0x0D, 0xB8, 0xAB, 0xCD};
    const haus_net_addr_t inside = v6({0x20, 0x01, 0x0D, 0xB8, 0xAB, 0xCD, 0, 0, 1});
    const haus_net_addr_t outside = v6({0x20, 0x01, 0x0D, 0xB8, 0xAB, 0xCE});
    if (net::allowed(p, inside, 0U) || !net::addPrefix(p, net::V6(omr), 64U)) return false;
    if (!net::allowed(p, inside, 0U) || net::allowed(p, outside, 0U)) return false;
    p.allowed_caps &= ~static_cast<std::uint32_t>(HAUS_NET_CAP_THREAD_EXT_BR);
    if (net::allowed(p, inside, 0U)) return false;
    for (int i = 0; i < 3; ++i) net::addPrefix(p, net::V6(omr), 48U);
    return !net::addPrefix(p, net::V6(omr), 64U) && !net::addPrefix(p, net::V6(omr), 15U) &&
           net::prefixMatch(net::V6(inside.bytes), net::V6(omr), 47U) &&
           !net::prefixMatch(net::V6(outside.bytes), net::V6(omr), 47U) &&
           !net::prefixMatch(net::V6(inside.bytes), net::V6(inside.bytes), 129U);
}(), "external border router prefixes need the Thread capability and match by bit length");

constexpr bool formats(const haus_net_addr_t &a, std::size_t cap, std::string_view want, int length) {
    char buf[64] = {};
    return net::format(a, std::span<char>(buf, cap)) == length && std::string_view(buf) == want;
}

static_assert(formats(net::ipv4(192, 168, 0, 10, 80), 64U, "192.168.0.10", 12));
static_assert(formats(net::ipv4(192, 168, 0, 10, 80), 8U, "192.168", 12), "truncated like snprintf");
static_assert(formats(v6({0xFE, 0x80, 0, 0, 0, 0, 0, 0, 0x0A, 0xBC}, 4294967295U), 64U,
                      "fe80:0:0:0:abc:0:0:0%4294967295", 31));
static_assert(formats(v6({0xFD, 0x00}, 7U), 64U, "fd00:0:0:0:0:0:0:0", 18), "scope only for link-local");
static_assert([] {
    char buf[8] = {};
    haus_net_addr_t none{};
    return net::format(none, buf) == -1 && net::format(net::ipv4(10, 0, 0, 1, 1), std::span<char>(buf, 7U)) == -1;
}());

} // namespace

extern "C" void haus_net_policy_default(haus_net_policy_t *p) {
    if (p != nullptr) *p = net::defaultPolicy();
}

extern "C" bool haus_net_policy_add_v6_prefix(haus_net_policy_t *p, const uint8_t prefix[16], uint8_t prefix_len) {
    return p != nullptr && prefix != nullptr && net::addPrefix(*p, net::V6(prefix, 16U), prefix_len);
}

extern "C" haus_net_addr_t haus_addr_ipv4(uint8_t a, uint8_t b, uint8_t c, uint8_t d, uint16_t port) {
    return net::ipv4(a, b, c, d, port);
}

extern "C" haus_net_addr_t haus_addr_ipv6(const uint8_t addr[16], uint32_t scope_id, uint16_t port) {
    static constexpr std::uint8_t kUnspecified[16] = {};
    return net::ipv6(net::V6(addr != nullptr ? addr : kUnspecified, 16U), scope_id, port);
}

extern "C" bool haus_ipv4_is_private_or_ll(const uint8_t ip[4], bool allow_ll, bool allow_loopback) {
    return ip != nullptr && net::privateV4(net::V4(ip, 4U), allow_ll, allow_loopback);
}

extern "C" bool haus_ipv6_prefix_match(const uint8_t addr[16], const uint8_t prefix[16], uint8_t bits) {
    return addr != nullptr && prefix != nullptr && net::prefixMatch(net::V6(addr, 16U), net::V6(prefix, 16U), bits);
}

extern "C" bool haus_ipv6_is_unspecified(const uint8_t a[16]) {
    return a != nullptr && net::unspecified(net::V6(a, 16U));
}

extern "C" bool haus_ipv6_is_loopback(const uint8_t a[16]) { return a != nullptr && net::loopback(net::V6(a, 16U)); }

extern "C" bool haus_ipv6_is_v4_mapped(const uint8_t a[16]) { return a != nullptr && net::v4Mapped(net::V6(a, 16U)); }

extern "C" bool haus_ipv6_is_link_local(const uint8_t a[16]) {
    return a != nullptr && net::linkLocal(net::V6(a, 16U));
}

extern "C" bool haus_ipv6_is_ula(const uint8_t a[16]) { return a != nullptr && net::ula(net::V6(a, 16U)); }

extern "C" bool haus_net_policy_check(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                      uint32_t required_cap) {
    return policy != nullptr && addr != nullptr && net::allowed(*policy, *addr, required_cap);
}

extern "C" int haus_net_addr_format(const haus_net_addr_t *addr, char *buf, size_t cap) {
    if (addr == nullptr || buf == nullptr) return -1;
    return net::format(*addr, std::span<char>(buf, cap));
}
