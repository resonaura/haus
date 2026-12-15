/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Network policy part of the protocols differential test: addresses and policies drawn around
 * every boundary the policy draws (RFC 1918 edges, link-local scopes, ULA, mapped IPv4,
 * border router prefixes of every length), checked on the C ABI build, the C++ API and the C11
 * reference.
 */

#pragma once

#include "haus/policy.h"
#include "haus/policy.hpp"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>

extern "C" {
void ref_net_policy_default(haus_net_policy_t *p);
bool ref_net_policy_add_v6_prefix(haus_net_policy_t *p, const uint8_t prefix[16], uint8_t prefix_len);
haus_net_addr_t ref_addr_ipv4(uint8_t a, uint8_t b, uint8_t c, uint8_t d, uint16_t port);
haus_net_addr_t ref_addr_ipv6(const uint8_t addr[16], uint32_t scope_id, uint16_t port);
bool ref_ipv4_is_private_or_ll(const uint8_t ip[4], bool allow_ll, bool allow_loopback);
bool ref_ipv6_prefix_match(const uint8_t addr[16], const uint8_t prefix[16], uint8_t bits);
bool ref_ipv6_is_unspecified(const uint8_t a[16]);
bool ref_ipv6_is_loopback(const uint8_t a[16]);
bool ref_ipv6_is_v4_mapped(const uint8_t a[16]);
bool ref_ipv6_is_link_local(const uint8_t a[16]);
bool ref_ipv6_is_ula(const uint8_t a[16]);
bool ref_net_policy_check(const haus_net_policy_t *policy, const haus_net_addr_t *addr, uint32_t required_cap);
int ref_net_addr_format(const haus_net_addr_t *addr, char *buf, size_t cap);
}

namespace prototest {

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
    bool chance(uint32_t oneIn) { return below(oneIn) == 0U; }
    uint8_t byte() { return static_cast<uint8_t>(next() >> 56U); }
};

inline uint64_t gSeed = 0;
inline const char *gPart = "";
inline int gStep = 0;
inline uint64_t gOps = 0;

[[noreturn]] inline void fail(const char *what) {
    std::fprintf(stderr, "protocols differential FAILED: %s seed=%llu step=%d %s\n", gPart,
                 static_cast<unsigned long long>(gSeed), gStep, what);
    std::exit(1);
}

inline void check(bool ok, const char *what) {
    if (!ok) fail(what);
}

inline bool same(const haus_net_addr_t &a, const haus_net_addr_t &b) {
    return a.family == b.family && std::memcmp(a.bytes, b.bytes, 16U) == 0 && a.scope_id == b.scope_id &&
           a.port == b.port;
}

inline bool same(const haus_net_policy_t &a, const haus_net_policy_t &b) {
    return a.allowed_caps == b.allowed_caps && a.allow_loopback == b.allow_loopback &&
           a.allow_ipv4_link_local == b.allow_ipv4_link_local && a.allow_ipv6_ula == b.allow_ipv6_ula &&
           a.allow_ipv6_link_local == b.allow_ipv6_link_local && a.ext_prefix_count == b.ext_prefix_count &&
           std::memcmp(a.ext_prefixes, b.ext_prefixes, sizeof a.ext_prefixes) == 0 &&
           std::memcmp(a.ext_prefix_lens, b.ext_prefix_lens, sizeof a.ext_prefix_lens) == 0;
}

inline void v4Bytes(Random &rng, uint8_t *out) {
    static constexpr uint8_t kFirst[] = {0, 1, 9, 10, 11, 126, 127, 128, 168, 169, 170, 171, 172, 173, 191, 192, 193, 223, 224, 255};
    static constexpr uint8_t kSecond[] = {0, 15, 16, 17, 30, 31, 32, 167, 168, 169, 253, 254, 255};
    for (int i = 0; i < 4; ++i) out[i] = rng.byte();
    if (!rng.chance(5)) out[0] = kFirst[rng.below(sizeof kFirst)];
    if (!rng.chance(4)) out[1] = kSecond[rng.below(sizeof kSecond)];
}

/** IPv6 bytes around every class boundary, or derived from a known prefix. */
inline void v6Bytes(Random &rng, uint8_t *out, const uint8_t *near) {
    for (int i = 0; i < 16; ++i) out[i] = rng.chance(3) ? 0U : rng.byte();
    switch (rng.below(10)) {
    case 0: // ::, ::1, ::2, and near-loopback ::xx01
        std::memset(out, 0, 16);
        out[15] = static_cast<uint8_t>(rng.below(3));
        if (rng.chance(3)) out[14] = rng.byte();
        break;
    case 1: // mapped or nearly mapped IPv4
        std::memset(out, 0, 12);
        out[10] = rng.chance(4) ? 0xFEU : 0xFFU;
        out[11] = 0xFFU;
        if (rng.chance(6)) out[rng.below(10)] = 1U;
        v4Bytes(rng, out + 12);
        break;
    case 2: out[0] = 0xFEU; out[1] = static_cast<uint8_t>(0x80U + rng.below(0x80)); break; // fe80..feff
    case 3: out[0] = static_cast<uint8_t>(0xFBU + rng.below(4)); break;                    // fb..fe: ULA edges
    case 4: out[0] = 0xFFU; break;                                                          // multicast
    case 5:
    case 6: // shares a random number of leading bits with a policy prefix
        if (near != nullptr) {
            std::memcpy(out, near, 16);
            out[rng.below(16)] ^= static_cast<uint8_t>(1U << rng.below(8));
        }
        break;
    default: break;
    }
}

inline haus_net_addr_t address(Random &rng, const uint8_t *near) {
    haus_net_addr_t a{};
    const uint32_t kind = rng.below(20);
    a.family = static_cast<uint8_t>(kind < 9U ? uint32_t{HAUS_ADDR_IPV4} : kind < 19U ? uint32_t{HAUS_ADDR_IPV6} : rng.below(8));
    if (a.family == HAUS_ADDR_IPV4) v4Bytes(rng, a.bytes);
    else v6Bytes(rng, a.bytes, near);
    if (a.family == HAUS_ADDR_IPV4 && rng.chance(8)) a.bytes[5] = 9U; // bytes past IPv4 are ignored
    a.scope_id = rng.chance(3) ? 0U : rng.chance(5) ? UINT32_MAX : rng.below(64);
    a.port = rng.chance(10) ? 0U : static_cast<uint16_t>(rng.next());
    return a;
}

inline haus_net_policy_t policy(Random &rng) {
    haus_net_policy_t p{};
    ref_net_policy_default(&p);
    if (rng.chance(2)) p.allowed_caps = static_cast<uint32_t>(rng.next()) & 0x1FFU;
    p.allow_loopback = rng.chance(3);
    p.allow_ipv4_link_local = !rng.chance(3);
    p.allow_ipv6_ula = !rng.chance(3);
    p.allow_ipv6_link_local = !rng.chance(3);
    for (uint32_t n = rng.below(6); n > 0U; --n) {
        uint8_t prefix[16];
        v6Bytes(rng, prefix, nullptr);
        if (!rng.chance(4)) prefix[0] = static_cast<uint8_t>(0x20U + rng.below(4)); // else any class, ff00::/8 too
        ref_net_policy_add_v6_prefix(&p, prefix, static_cast<uint8_t>(16U + rng.below(113)));
    }
    return p;
}

inline uint32_t capability(Random &rng) {
    return rng.chance(4) ? 0U : rng.chance(2) ? 1U << rng.below(9) : static_cast<uint32_t>(rng.next()) & 0x1FFU;
}

/** Policy checks, predicates, constructors, prefixes and formatting. */
inline void policyPart(uint64_t seed) {
    gSeed = seed;
    gPart = "policy";
    Random rng{seed | 1U};
    namespace net = haus::net;
    for (gStep = 0; gStep < 2000; ++gStep, ++gOps) {
        const haus_net_policy_t p = policy(rng);
        const uint8_t *near = p.ext_prefix_count > 0U ? p.ext_prefixes[rng.below(p.ext_prefix_count)] : nullptr;
        const haus_net_addr_t a = address(rng, near);
        const uint32_t cap = capability(rng);
        const bool c = haus_net_policy_check(&p, &a, cap);
        check(c == ref_net_policy_check(&p, &a, cap) && c == net::allowed(p, a, cap), "policy check");

        check(haus_ipv4_is_private_or_ll(a.bytes, p.allow_ipv4_link_local, p.allow_loopback) ==
                  ref_ipv4_is_private_or_ll(a.bytes, p.allow_ipv4_link_local, p.allow_loopback),
              "private IPv4");
        check(haus_ipv6_is_unspecified(a.bytes) == ref_ipv6_is_unspecified(a.bytes), "unspecified");
        check(haus_ipv6_is_loopback(a.bytes) == ref_ipv6_is_loopback(a.bytes), "loopback");
        check(haus_ipv6_is_v4_mapped(a.bytes) == ref_ipv6_is_v4_mapped(a.bytes), "mapped");
        check(haus_ipv6_is_link_local(a.bytes) == ref_ipv6_is_link_local(a.bytes), "link-local");
        check(haus_ipv6_is_ula(a.bytes) == ref_ipv6_is_ula(a.bytes), "ULA");
        uint8_t other[16];
        v6Bytes(rng, other, a.bytes);
        const auto bits = static_cast<uint8_t>(rng.below(129));
        check(haus_ipv6_prefix_match(a.bytes, other, bits) == ref_ipv6_prefix_match(a.bytes, other, bits), "prefix");

        const haus_net_addr_t v4a = haus_addr_ipv4(a.bytes[0], a.bytes[1], a.bytes[2], a.bytes[3], a.port);
        check(same(v4a, ref_addr_ipv4(a.bytes[0], a.bytes[1], a.bytes[2], a.bytes[3], a.port)), "IPv4 constructor");
        const uint8_t *source = rng.chance(10) ? nullptr : a.bytes;
        check(same(haus_addr_ipv6(source, a.scope_id, a.port), ref_addr_ipv6(source, a.scope_id, a.port)),
              "IPv6 constructor");

        char ba[64], br[64];
        std::memset(ba, '#', sizeof ba);
        std::memset(br, '#', sizeof br);
        const size_t cap2 = rng.chance(3) ? rng.below(12) : rng.below(60);
        check(haus_net_addr_format(&a, ba, cap2) == ref_net_addr_format(&a, br, cap2) &&
                  std::memcmp(ba, br, sizeof ba) == 0,
              "format");

        haus_net_policy_t da, dr;
        std::memset(&da, 0xA5, sizeof da);
        std::memset(&dr, 0x5A, sizeof dr);
        haus_net_policy_default(&da);
        ref_net_policy_default(&dr);
        for (uint32_t n = rng.below(7); n > 0U; --n) {
            const auto len = static_cast<uint8_t>(rng.chance(4) ? rng.below(256) : 16U + rng.below(113));
            check(haus_net_policy_add_v6_prefix(&da, a.bytes, len) == ref_net_policy_add_v6_prefix(&dr, a.bytes, len),
                  "add prefix");
        }
        check(same(da, dr), "policy fields");
    }
    check(!haus_net_policy_check(nullptr, nullptr, 0U) && haus_net_addr_format(nullptr, nullptr, 9U) == -1 &&
              !haus_net_policy_add_v6_prefix(nullptr, nullptr, 64U) && !haus_ipv6_is_ula(nullptr),
          "null arguments");
}

} // namespace prototest
