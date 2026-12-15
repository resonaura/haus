/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the mDNS / DNS-SD codec: the C ABI build (src/mdns), the C++ API with the
 * embedded record and with the host profile, and the retired C11 code
 * (tests/reference/net/mdns.c). Two behaviours differ on purpose:
 *   - a name that runs off the packet after a compression pointer, without a root label, is
 *     malformed; the port must equal the C11 code with that check added (mdns/oracle.hpp);
 *   - TXT keys are found ignoring ASCII case (RFC 6763 §6.4); the port must return the first
 *     such key, which is the C11 answer whenever the C11 code found one at that position.
 * The host profile must agree with the embedded record on everything the record keeps and keep
 * the rest: whole names, whole keys and values, more items and addresses.
 */

#include "haus/host/mdns.hpp"
#include "haus/net/mdns.hpp"
#include "mdns/oracle.hpp"
#include "mdns/packets.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <span>
#include <string>
#include <vector>

namespace {

using mdnstest::Random;
namespace mdns = haus::mdns;

uint64_t gSeed = 0;
uint64_t gOps = 0;
uint64_t gParsed = 0, gRefused = 0, gNameFixes = 0, gCaseFixes = 0, gHostExtra = 0, gTruncated = 0;

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "mdns differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

bool sameAddr(const haus_net_addr_t &a, const haus_net_addr_t &b) {
    return a.family == b.family && std::memcmp(a.bytes, b.bytes, 16U) == 0 && a.scope_id == b.scope_id &&
           a.port == b.port;
}

bool same(const haus_mdns_service_t &a, const haus_mdns_service_t &b) {
    if (std::memcmp(a.service_name, b.service_name, sizeof a.service_name) != 0 ||
        std::memcmp(a.target_host, b.target_host, sizeof a.target_host) != 0 || a.port != b.port ||
        a.txt_count != b.txt_count || std::memcmp(a.txt, b.txt, sizeof a.txt) != 0 || a.addr_count != b.addr_count)
        return false;
    for (size_t i = 0; i < HAUS_MDNS_MAX_ADDRS; ++i)
        if (!sameAddr(a.addrs[i], b.addrs[i])) return false;
    return true;
}

/** Position of the TXT value `v` in `s`, or -1. */
int itemOf(const haus_mdns_service_t &s, const char *v) {
    for (int i = 0; i < static_cast<int>(HAUS_MDNS_MAX_TXT); ++i)
        if (s.txt[i].value == v) return i;
    return -1;
}

/** C string of at most `cap` bytes. */
std::string cstr(const char *s, size_t cap) { return std::string(s, strnlen(s, cap)); }

/** What the embedded record keeps of a host item: truncated, then cut at a NUL, as C reads it. */
std::string kept(const std::string &s, size_t cap) {
    const std::string t = s.substr(0, std::min(s.size(), cap - 1U));
    return t.substr(0, std::min(t.size(), strnlen(t.c_str(), t.size())));
}

void hostAgrees(const haus_mdns_service_t &e, mdns::HostService &h) {
    // The record holds the first 95 characters of each name.
    const std::string name(h.name()), target(h.target());
    check(cstr(e.service_name, 96) == name.substr(0, std::min<size_t>(name.size(), 95U)), "host service name");
    check(cstr(e.target_host, 96) == target.substr(0, std::min<size_t>(target.size(), 95U)), "host target");
    gTruncated += name.size() > 95U || target.size() > 95U;
    check(e.port == h.port(), "host port");
    check(e.txt_count == std::min<size_t>(h.txt().size(), HAUS_MDNS_MAX_TXT), "host TXT count");
    for (size_t i = 0; i < e.txt_count; ++i)
        check(cstr(e.txt[i].key, 24) == kept(h.txt()[i].key, 24) && cstr(e.txt[i].value, 64) == kept(h.txt()[i].value, 64),
              "host TXT item");
    // The host keeps more addresses; those the record has fill in the same port.
    const std::span<haus_net_addr_t> addrs = h.addrs();
    check(e.addr_count == std::min<size_t>(addrs.size(), HAUS_MDNS_MAX_ADDRS), "host address count");
    for (size_t i = 0; i < e.addr_count; ++i) check(sameAddr(e.addrs[i], addrs[i]), "host address");
    gHostExtra += h.txt().size() > HAUS_MDNS_MAX_TXT || addrs.size() > HAUS_MDNS_MAX_ADDRS;
}

void parseOp(Random &rng, mdnstest::Generator &gen) {
    const std::vector<uint8_t> pkt = gen.packet();
    const uint32_t scope = rng.chance(3) ? 0U : 1U + rng.below(8);
    haus_mdns_service_t a, c, f, r;
    const uint8_t fill = rng.byte();
    for (haus_mdns_service_t *s : {&a, &c, &f, &r}) std::memset(s, fill, sizeof *s);
    mdns::Embedded ec{c};
    mdns::HostService h(256U, 64U);
    const bool oa = haus_mdns_parse_packet(pkt.data(), pkt.size(), scope, &a);
    const bool oc = mdns::parsePacket(pkt, scope, ec);
    mdnstest::Fixed fixed;
    const bool of = fixed.parse(pkt.data(), pkt.size(), scope, &f);
    const bool orr = ref_mdns_parse_packet(pkt.data(), pkt.size(), scope, &r);
    check(oa == oc && same(a, c), "parse: C ABI and C++");
    check(oa == of && same(a, f), "parse: the C11 code with the name fix");
    if (fixed.changed == 0U) check(of == orr && same(f, r), "parse: the fixed loop equals the C11 loop");
    gNameFixes += fixed.changed > 0U && (of != orr || !same(f, r));
    const bool oh = mdns::parsePacket(pkt, scope, h);
    check(oh == oa, "parse: host result");
    if (pkt.size() >= 12U) hostAgrees(a, h);
    (oa ? gParsed : gRefused)++;

    // TXT lookups on records the parser set up: each key in a random case, prefixes and other keys.
    if (pkt.size() < 12U) return;
    for (int k = 0; k < 4 && a.txt_count > 0U; ++k) {
        std::string key = cstr(a.txt[rng.below(a.txt_count)].key, 24);
        for (char &ch : key)
            if (rng.chance(2)) ch = static_cast<char>(ch >= 'a' && ch <= 'z' ? ch - 32 : ch >= 'A' && ch <= 'Z' ? ch + 32 : ch);
        if (rng.chance(5) && !key.empty()) key.pop_back();
        if (rng.chance(8)) key += 'x';
        const char *got = haus_mdns_txt_find(&a, key.c_str());
        const char *want = nullptr;
        for (size_t i = 0; i < a.txt_count && want == nullptr; ++i) {
            const std::string have = cstr(a.txt[i].key, 24);
            bool eq = have.size() == key.size();
            for (size_t j = 0; eq && j < key.size(); ++j)
                eq = std::tolower(static_cast<unsigned char>(have[j])) == std::tolower(static_cast<unsigned char>(key[j]));
            if (eq) want = a.txt[i].value;
        }
        check(got == want && itemOf(c, mdns::txtFind(c, key)) == itemOf(a, got), "TXT lookup ignores ASCII case");
        const char *old = ref_mdns_txt_find(&a, key.c_str());
        if (old != nullptr) check(got != nullptr && got <= old, "a key the C11 code found is found at or before it");
        gCaseFixes += got != old;
        // Where the record keeps the host's keys unchanged, the host finds the same item.
        size_t at = 0;
        while (at < a.txt_count && a.txt[at].value != got) ++at;
        bool whole = got != nullptr;
        for (size_t j = 0; whole && j <= at; ++j)
            whole = h.txt()[j].key.size() < 24U && h.txt()[j].key.find('\0') == std::string::npos;
        if (whole) {
            const std::optional<std::string_view> hv = h.find(key);
            check(hv.has_value() && cstr(got, 64) == kept(std::string(*hv), 64), "host lookup");
        }
    }
    check(haus_mdns_txt_find(nullptr, "x") == nullptr && haus_mdns_txt_find(&a, nullptr) == nullptr, "lookup nulls");
    // A count past the table (a record never set up) is clamped instead of read past.
    a.txt_count = 200U;
    check(itemOf(a, haus_mdns_txt_find(&a, "no such key, ever")) == -1, "lookup clamps the count");
}

void nameOp(Random &rng, mdnstest::Generator &gen) {
    const std::vector<uint8_t> pkt = gen.packet();
    if (pkt.empty()) return;
    const size_t offset = rng.chance(10) ? rng.below(static_cast<uint32_t>(pkt.size() + 3U)) : rng.below(static_cast<uint32_t>(pkt.size()));
    const size_t cap = rng.chance(4) ? rng.below(4) : rng.chance(2) ? 96U : rng.below(300);
    std::vector<char> oa(cap + 1U), oc(cap + 1U), orr(cap + 1U);
    const char fillc = static_cast<char>(rng.byte());
    std::fill(oa.begin(), oa.end(), fillc);
    oc = oa;
    orr = oa;
    const bool none = rng.chance(10);
    const size_t ra = haus_dns_read_name(pkt.data(), pkt.size(), offset, none ? nullptr : oa.data(), cap);
    const size_t rc = mdns::readName(pkt, offset, none ? std::span<char>{} : std::span<char>{oc.data(), cap});
    mdnstest::Fixed fixed;
    const size_t rf = fixed.readName(pkt.data(), pkt.size(), offset, none ? nullptr : orr.data(), cap);
    check(ra == rc && oa == oc, "name: C ABI and C++");
    check(ra == rf && oa == orr, "name: the C11 code with the name fix");
    check(haus_dns_read_name(nullptr, pkt.size(), offset, oa.data(), cap) == 0U, "name: null packet");
}

void queryOp(Random &rng) {
    std::string fqdn;
    for (uint32_t i = rng.below(5); i > 0; --i) {
        const uint32_t len = rng.chance(8) ? rng.below(70) : rng.below(12);
        for (uint32_t k = 0; k < len; ++k) fqdn += rng.chance(20) ? '.' : static_cast<char>('a' + rng.below(26));
        if (i > 1U || rng.chance(3)) fqdn += '.';
    }
    const size_t cap = rng.chance(4) ? rng.below(40) : rng.below(400);
    const uint16_t qtype = static_cast<uint16_t>(rng.chance(2) ? HAUS_DNS_TYPE_PTR : rng.below(0x10000U));
    std::vector<uint8_t> oa(cap + 1U), oc(cap + 1U), orr(cap + 1U);
    std::fill(oa.begin(), oa.end(), rng.byte());
    oc = oa;
    orr = oa;
    const size_t ra = haus_mdns_build_query(fqdn.c_str(), qtype, oa.data(), cap);
    const size_t rc = mdns::buildQuery(fqdn, qtype, std::span<uint8_t>{oc.data(), cap});
    const size_t rr = ref_mdns_build_query(fqdn.c_str(), qtype, orr.data(), cap);
    check(ra == rc && ra == rr && oa == oc && oa == orr, "query");
    if (ra != 0U) {
        // A query reads back: its name is the input without a trailing dot.
        std::array<char, 300> back{};
        const size_t end = haus_dns_read_name(oa.data(), ra, 12U, back.data(), back.size());
        std::string want = fqdn;
        if (!want.empty() && want.back() == '.') want.pop_back();
        check(end + 4U == ra && std::string(back.data()) == want, "query reads back");
    }
    check(haus_mdns_build_query(nullptr, 1U, oa.data(), cap) == 0U && haus_mdns_build_query("a", 1U, nullptr, 64U) == 0U,
          "query nulls");
}

void txtOp(Random &rng) {
    std::vector<uint8_t> rdata(rng.below(300));
    for (uint8_t &v : rdata) v = rng.chance(8) ? '=' : rng.chance(4) ? static_cast<uint8_t>(rng.below(40)) : rng.byte();
    haus_mdns_service_t a, c, r;
    std::memset(&a, 0, sizeof a);
    a.txt_count = static_cast<uint8_t>(rng.chance(3) ? rng.below(HAUS_MDNS_MAX_TXT + 1U) : 0U);
    for (size_t i = 0; i < HAUS_MDNS_MAX_TXT; ++i) std::snprintf(a.txt[i].key, sizeof a.txt[i].key, "k%zu", i);
    c = a;
    r = a;
    mdns::Embedded ec{c};
    haus_mdns_parse_txt(rdata.data(), rdata.size(), &a);
    mdns::parseTxt(rdata, ec);
    ref_mdns_parse_txt(rdata.data(), rdata.size(), &r);
    check(same(a, c) && same(a, r), "TXT");
    haus_mdns_parse_txt(nullptr, 4U, &a); // refused, no crash
    haus_mdns_parse_txt(rdata.data(), rdata.size(), nullptr);
}

} // namespace

int main() {
    for (gSeed = 1; gSeed <= 400; ++gSeed) {
        Random rng{gSeed * 0x9e3779b97f4a7c15ULL + 3U};
        mdnstest::Generator gen(rng);
        for (int i = 0; i < 150; ++i, gOps += 4) {
            parseOp(rng, gen);
            nameOp(rng, gen);
            queryOp(rng);
            txtOp(rng);
        }
    }
    check(gParsed > 0U && gRefused > 0U && gNameFixes > 0U && gCaseFixes > 0U && gHostExtra > 0U && gTruncated > 0U,
          "every path was reached");
    std::printf("mdns differential passed: %llu operations; C ABI == C++ == host == C11 with the name fix (parse, "
                "names, queries, TXT); %llu parsed, %llu refused; %llu packets changed by the name fix, %llu "
                "lookups by case; host kept more in %llu packets, longer names in %llu\n",
                static_cast<unsigned long long>(gOps), static_cast<unsigned long long>(gParsed),
                static_cast<unsigned long long>(gRefused), static_cast<unsigned long long>(gNameFixes),
                static_cast<unsigned long long>(gCaseFixes), static_cast<unsigned long long>(gHostExtra),
                static_cast<unsigned long long>(gTruncated));
    return 0;
}
