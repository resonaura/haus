/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the mDNS / DNS-SD codec (haus/net/mdns.h) over haus/net/mdns.hpp. */

#include "haus/net/mdns.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace {

namespace mdns = haus::mdns;

/** A response written at compile time: header, then records. */
struct Writer {
    std::array<std::uint8_t, 320> b{};
    std::size_t n = 0U;
    constexpr void u8(unsigned v) { b[n++] = static_cast<std::uint8_t>(v); }
    constexpr void u16(unsigned v) {
        u8(v >> 8U);
        u8(v & 0xFFU);
    }
    constexpr void label(std::string_view s) {
        u8(static_cast<unsigned>(s.size()));
        for (const char c : s) u8(static_cast<unsigned char>(c));
    }
    constexpr void pointer(std::size_t at) { u16(0xC000U | static_cast<unsigned>(at)); }
    /** Owner name, type, class IN, TTL 120 and the rdata length to fill in later; returns its offset. */
    constexpr std::size_t record(unsigned type) {
        u16(type);
        u16(HAUS_DNS_CLASS_IN);
        u16(0U);
        u16(120U);
        u16(0U);
        return n - 2U;
    }
    constexpr void close(std::size_t lengthAt) {
        const std::size_t len = n - lengthAt - 2U;
        b[lengthAt] = static_cast<std::uint8_t>(len >> 8U);
        b[lengthAt + 1U] = static_cast<std::uint8_t>(len & 0xFFU);
    }
    constexpr mdns::Packet packet() const { return std::span{b}.first(n); }
};

constexpr bool text(std::span<const char> s, std::string_view want) {
    std::size_t i = 0;
    for (; i < s.size() && s[i] != '\0'; ++i)
        if (i >= want.size() || s[i] != want[i]) return false;
    return i == want.size();
}

/** One answer of each kind, sharing names through compression pointers. */
constexpr Writer response() {
    Writer w;
    for (const unsigned v : {0U, 0U, 0x84U, 0U, 0U, 0U, 0U, 6U, 0U, 0U, 0U, 0U}) w.u8(v); // response, 6 answers
    const std::size_t service = w.n;                                                      // _hap._tcp.local
    w.label("_hap");
    w.label("_tcp");
    w.label("local");
    w.u8(0U);
    std::size_t len = w.record(HAUS_DNS_TYPE_PTR);
    const std::size_t instance = w.n; // Lamp._hap._tcp.local
    w.label("Lamp");
    w.pointer(service);
    w.close(len);
    w.pointer(instance);
    len = w.record(HAUS_DNS_TYPE_A);
    for (const unsigned v : {192U, 168U, 1U, 60U}) w.u8(v);
    w.close(len);
    w.pointer(instance);
    len = w.record(HAUS_DNS_TYPE_SRV);
    w.u16(0U);
    w.u16(0U);
    w.u16(5540U);
    w.label("lamp");
    w.pointer(service + 10U); // "local"
    w.close(len);
    w.pointer(instance);
    len = w.record(HAUS_DNS_TYPE_TXT);
    for (const std::string_view item : {"c#=2", "CI=5", "", "=x", "flag", "sf="}) w.label(item);
    w.close(len);
    w.pointer(instance);
    len = w.record(HAUS_DNS_TYPE_AAAA);
    for (const unsigned v : {0xFEU, 0x80U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 0U, 1U}) w.u8(v);
    w.close(len);
    w.pointer(instance);
    len = w.record(0x0BU); // WKS: ignored
    w.u8(1U);
    w.close(len);
    return w;
}

static_assert([] {
    std::array<std::uint8_t, 64> q{};
    constexpr std::array<std::uint8_t, 33> want = {0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 4, '_', 'h', 'a', 'p',
                                                   4, '_', 't', 'c', 'p', 5, 'l', 'o', 'c', 'a', 'l', 0, 0, 12, 0, 1};
    if (mdns::buildQuery("_hap._tcp.local", HAUS_DNS_TYPE_PTR, q) != want.size()) return false;
    for (std::size_t i = 0; i < want.size(); ++i)
        if (q[i] != want[i]) return false;
    std::array<std::uint8_t, 64> dotted{};
    std::array<std::uint8_t, 31> small{};
    const std::array<std::uint8_t, 33> exact{};
    std::array<std::uint8_t, 33> fits = exact;
    return mdns::buildQuery("_hap._tcp.local.", HAUS_DNS_TYPE_PTR, dotted) == want.size() &&
           mdns::buildQuery("_hap._tcp.local", HAUS_DNS_TYPE_PTR, fits) == want.size() &&
           mdns::buildQuery("_hap._tcp.local", HAUS_DNS_TYPE_PTR, std::span{fits}.first(32)) == 0U &&
           mdns::buildQuery("a", 1U, small) == 0U && mdns::buildQuery("a..b", 1U, q) == 0U &&
           mdns::buildQuery(".a", 1U, q) == 0U &&
           mdns::buildQuery("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", 1U, q) == 0U; // 64
}(), "queries: exact bytes, a trailing dot, the exact capacity, and malformed names refused");

static_assert([] {
    constexpr Writer w = response();
    const mdns::Packet p = w.packet();
    std::array<char, 96> name{};
    std::array<char, 8> small{};
    // 12: the service name; 33: the instance, through a pointer.
    if (mdns::readName(p, 12U, name) != 29U || !text(name, "_hap._tcp.local")) return false;
    if (mdns::readName(p, 39U, name) != 46U || !text(name, "Lamp._hap._tcp.local")) return false;
    if (mdns::readName(p, 39U, small) != 46U || !text(small, "Lamp._h")) return false;
    return mdns::readName(p, p.size(), name) == 0U && mdns::readName(p, 39U, {}) == 46U;
}(), "names: plain, compressed, truncated to the buffer, and out of range");

static_assert([] {
    std::array<char, 32> name{};
    // A pointer to itself; a chain of 17 pointers; a reserved label type; a label past the end.
    constexpr std::array<std::uint8_t, 2> loop = {0xC0, 0x00};
    std::array<std::uint8_t, 36> chain{};
    for (std::size_t i = 0; i < 17U; ++i) {
        chain[2U * i] = 0xC0U;
        chain[2U * i + 1U] = static_cast<std::uint8_t>(2U * i + 2U);
    }
    std::array<std::uint8_t, 36> sixteen = chain;
    sixteen[32] = 0U; // the 17th pointer becomes the root label
    constexpr std::array<std::uint8_t, 3> reserved = {0x41, 'a', 0};
    constexpr std::array<std::uint8_t, 3> past = {3, 'a', 'b'};
    // Rooted only by following a pointer: the name after it runs off the packet.
    constexpr std::array<std::uint8_t, 6> unrooted = {0xC0, 0x02, 3, 'a', 'b', 'c'};
    constexpr std::array<std::uint8_t, 7> rooted = {0xC0, 0x02, 3, 'a', 'b', 'c', 0};
    return mdns::readName(loop, 0U, name) == 0U && mdns::readName(chain, 0U, name) == 0U &&
           mdns::readName(sixteen, 0U, name) == 2U && mdns::readName(reserved, 0U, name) == 0U &&
           mdns::readName(past, 0U, name) == 0U && mdns::readName(unrooted, 0U, name) == 0U &&
           mdns::readName(rooted, 0U, name) == 2U && text(name, "abc");
}(), "pointer loops, more than 16 pointers, reserved types, overruns and unrooted names fail");

static_assert([] {
    constexpr Writer w = response();
    haus_mdns_service_t s{};
    mdns::Embedded e{s};
    if (!mdns::parsePacket(w.packet(), 7U, e)) return false;
    if (!text(s.service_name, "Lamp._hap._tcp.local") || !text(s.target_host, "lamp.local") || s.port != 5540U)
        return false;
    // Items: c#=2, CI=5, flag, sf=; the empty item and the empty key are skipped.
    if (s.txt_count != 4U || !text(s.txt[0].key, "c#") || !text(s.txt[0].value, "2") || !text(s.txt[2].key, "flag") ||
        s.txt[2].value[0] != '\0' || !text(s.txt[3].key, "sf") || s.txt[3].value[0] != '\0')
        return false;
    // The A record came before the SRV: its port is filled in afterwards. fe80::1 takes the zone.
    if (s.addr_count != 2U || s.addrs[0].family != HAUS_ADDR_IPV4 || s.addrs[0].bytes[3] != 60U ||
        s.addrs[0].port != 5540U || s.addrs[1].family != HAUS_ADDR_IPV6 || s.addrs[1].scope_id != 7U ||
        s.addrs[1].port != 5540U)
        return false;
    const char *ci = mdns::txtFind(s, "ci");
    return ci != nullptr && text(std::span{ci, 2}, "5") && mdns::txtFind(s, "C#") == s.txt[0].value &&
           mdns::txtFind(s, "c") == nullptr && mdns::txtFind(s, "flags") == nullptr;
}(), "a response with PTR, SRV, TXT, A and AAAA; TXT keys are found ignoring case");

static_assert([] {
    Writer w = response();
    haus_mdns_service_t s{};
    mdns::Embedded e{s};
    w.b[7] = 0U; // no records
    if (mdns::parsePacket(w.packet(), 1U, e)) return false;
    w.b[7] = 65U; // more than 64
    if (mdns::parsePacket(w.packet(), 1U, e)) return false;
    w.b[7] = 6U;
    w.b[5] = 1U; // a question that is not there: the PTR answer is read as one, and the rest fails
    if (mdns::parsePacket(w.packet(), 1U, e)) return false;
    w.b[5] = 0U;
    s.port = 99U;
    return !mdns::parsePacket(w.packet().first(11), 1U, e) && s.port == 99U &&
           !mdns::parsePacket(w.packet().first(w.n - 1U), 1U, e);
}(), "record counts, questions and truncation are checked; a short packet leaves the record alone");

constexpr std::span<const std::uint8_t> bytes(const std::uint8_t *p, std::size_t n) {
    return p != nullptr ? std::span<const std::uint8_t>{p, n} : std::span<const std::uint8_t>{};
}

} // namespace

extern "C" {

size_t haus_mdns_build_query(const char *service_fqdn, uint16_t qtype, uint8_t *out, size_t cap) {
    if (service_fqdn == nullptr || out == nullptr) return 0U;
    return mdns::buildQuery(service_fqdn, qtype, std::span<uint8_t>{out, cap});
}

size_t haus_dns_read_name(const uint8_t *pkt, size_t pkt_len, size_t offset, char *out, size_t out_cap) {
    if (pkt == nullptr) return 0U;
    return mdns::readName(bytes(pkt, pkt_len), offset, out != nullptr ? std::span<char>{out, out_cap} : std::span<char>{});
}

void haus_mdns_parse_txt(const uint8_t *rdata, size_t rdlen, haus_mdns_service_t *svc) {
    if (svc == nullptr) return; // a null rdata reads as empty
    mdns::Embedded e{*svc};
    mdns::parseTxt(bytes(rdata, rdlen), e);
}

bool haus_mdns_parse_packet(const uint8_t *pkt, size_t pkt_len, uint32_t rx_scope_id, haus_mdns_service_t *out) {
    if (pkt == nullptr || out == nullptr) return false;
    mdns::Embedded e{*out};
    return mdns::parsePacket(bytes(pkt, pkt_len), rx_scope_id, e);
}

const char *haus_mdns_txt_find(const haus_mdns_service_t *svc, const char *key) {
    if (svc == nullptr || key == nullptr) return nullptr;
    return mdns::txtFind(*svc, std::string_view{key, std::strlen(key)});
}

} // extern "C"
