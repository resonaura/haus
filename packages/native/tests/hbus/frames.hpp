/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Framing part of the HBus differential test: CRC, COBS with every zero density and output
 * sizes around the exact need, session keys and tags for every domain value, and frames packed,
 * corrupted, re-sealed with a valid CRC but a wrong tag, oversized and unpacked under matching
 * and mismatching sessions. Output buffers are over-allocated and compared in full, so a write
 * past the stated capacity shows up too.
 */

#pragma once

#include "common.hpp"
#include "haus/bus/hbus.hpp"

#include <algorithm>
#include <array>
#include <cstring>
#include <span>
#include <vector>

namespace hbustest {

namespace hbus = haus::hbus;

inline uint64_t gOversizeRefused = 0;

inline void crcCobsCase(Random &rng) {
    const std::vector<uint8_t> data = rng.bytes(rng.chance(4) ? 250U + rng.below(260) : rng.below(300));
    check(haus_crc16_ccitt(data.data(), data.size()) == ref_crc16_ccitt(data.data(), data.size()) &&
              hbus::crc16(data) == ref_crc16_ccitt(data.data(), data.size()),
          "CRC");
    std::vector<uint8_t> probe(data.size() + 16U);
    const size_t need = ref_cobs_encode(data.data(), data.size(), probe.data(), probe.size());
    const size_t caps[] = {data.size() + 1U, data.size() + 2U, need > 0U ? need - 1U : 0U, need, need + 3U,
                           rng.below(static_cast<uint32_t>(data.size() + 8U))};
    const size_t cap = caps[rng.below(6)];
    std::vector<uint8_t> ea(cap + 8U);
    rng.fill(ea.data(), ea.size());
    std::vector<uint8_t> ec = ea;
    std::vector<uint8_t> er = ea;
    const size_t na = haus_cobs_encode(data.data(), data.size(), ea.data(), cap);
    const size_t nr = ref_cobs_encode(data.data(), data.size(), er.data(), cap);
    const size_t nc = hbus::cobsEncode(data, std::span<uint8_t>{ec}.first(cap));
    check(na == nr && na == nc && ea == er && ea == ec, "COBS encode");

    // Decode valid, damaged and random encodings into outputs around the needed size.
    std::vector<uint8_t> wire(probe.begin(), probe.begin() + static_cast<std::ptrdiff_t>(need));
    switch (rng.below(5)) {
    case 0: if (!wire.empty()) wire[rng.below(static_cast<uint32_t>(wire.size()))] = rng.byte(); break;
    case 1: if (!wire.empty()) wire[rng.below(static_cast<uint32_t>(wire.size()))] = 0U; break;
    case 2: wire.resize(rng.below(static_cast<uint32_t>(wire.size() + 1U))); break;
    case 3: wire = rng.bytes(rng.below(80)); break;
    default: break;
    }
    const size_t dcap = rng.chance(2) ? data.size() : rng.below(static_cast<uint32_t>(data.size() + 8U));
    std::vector<uint8_t> da(dcap + 8U);
    rng.fill(da.data(), da.size());
    std::vector<uint8_t> dc = da;
    std::vector<uint8_t> dr = da;
    const size_t ma = haus_cobs_decode(wire.data(), wire.size(), da.data(), dcap);
    const size_t mr = ref_cobs_decode(wire.data(), wire.size(), dr.data(), dcap);
    const size_t mc = hbus::cobsDecode(wire, std::span<uint8_t>{dc}.first(dcap));
    check(ma == mr && ma == mc && da == dr && da == dc, "COBS decode");
    gOps += 4U;
}

inline void keyCase(Random &rng) {
    std::array<uint8_t, 32> root{};
    switch (rng.below(8)) {
    case 0: break;
    case 1: root[rng.below(32)] = static_cast<uint8_t>(1U + rng.below(255)); break;
    default: rng.fill(root.data(), root.size()); break;
    }
    std::array<uint8_t, 16> host{};
    std::array<uint8_t, 16> cp{};
    rng.fill(host.data(), host.size());
    rng.fill(cp.data(), cp.size());
    const haus_trust_domain_t domain = rng.domain();
    const uint32_t he = rng.chance(8) ? 0U : static_cast<uint32_t>(rng.next());
    const uint32_t ce = rng.chance(8) ? 0U : static_cast<uint32_t>(rng.next());
    const uint32_t sid = static_cast<uint32_t>(rng.next());
    std::array<uint8_t, 40> ka{};
    rng.fill(ka.data(), ka.size());
    std::array<uint8_t, 40> kc = ka;
    std::array<uint8_t, 40> kr = ka;
    const bool a = haus_hbus_derive_session_key(domain, root.data(), host.data(), cp.data(), he, ce, sid, ka.data());
    const bool r = ref_hbus_derive_session_key(domain, root.data(), host.data(), cp.data(), he, ce, sid, kr.data());
    const bool c = hbus::deriveSessionKey(domain, root, host, cp, he, ce, sid, std::span<uint8_t, 32>{kc.data(), 32U});
    check(a == r && a == c && ka == kr && ka == kc, "session key");

    const std::vector<uint8_t> body = rng.bytes(rng.below(300));
    std::array<uint8_t, 24> ma{};
    rng.fill(ma.data(), ma.size());
    std::array<uint8_t, 24> mc = ma;
    std::array<uint8_t, 24> mr = ma;
    haus_hbus_compute_mac(ka.data(), domain, he, ce, body.data(), body.size(), ma.data());
    ref_hbus_compute_mac(ka.data(), domain, he, ce, body.data(), body.size(), mr.data());
    hbus::computeMac(std::span<const uint8_t, 32>{ka.data(), 32U}, domain, he, ce, body,
                     std::span<uint8_t, 16>{mc.data(), 16U});
    check(ma == mr && ma == mc, "tag");
    gOps += 2U;
}

/** A frame's session context: key, domain and epochs, or none. */
struct Context {
    std::array<uint8_t, 32> key{};
    haus_trust_domain_t domain = HAUS_DOMAIN_DEV;
    uint32_t host = 0U;
    uint32_t cp = 0U;
    bool present = false;
    const uint8_t *keyData() const { return present ? key.data() : nullptr; }
    hbus::Session session() const { return hbus::Session{key, domain, host, cp}; }
};

inline Context context(Random &rng) {
    Context c;
    c.present = !rng.chance(4);
    rng.fill(c.key.data(), c.key.size());
    c.domain = rng.domain();
    c.host = static_cast<uint32_t>(rng.below(4));
    c.cp = static_cast<uint32_t>(rng.below(4));
    return c;
}

/** The context a receiver uses: usually the sender's, sometimes off by one field. */
inline Context receiver(Random &rng, const Context &sender) {
    Context c = sender;
    switch (rng.below(8)) {
    case 0: c.present = !c.present; break;
    case 1: c.key[rng.below(32)] ^= 0x10U; break;
    case 2: c.domain = rng.domain(); break;
    case 3: c.host ^= 1U; break;
    case 4: c.cp ^= 1U; break;
    default: break;
    }
    return c;
}

inline haus_hbus_frame_t randomFrame(Random &rng) {
    haus_hbus_frame_t f{};
    rng.fill(reinterpret_cast<uint8_t *>(&f), sizeof f);
    f.authenticated = rng.chance(2);
    f.payload_len = static_cast<uint16_t>(rng.chance(6) ? 250U + rng.below(12) : rng.below(257));
    return f;
}

/** Re-seals a decoded raw frame after an edit: fresh CRC, fresh COBS. */
inline std::vector<uint8_t> reseal(Random &rng, std::vector<uint8_t> raw) {
    if (raw.size() < 2U) return raw;
    const size_t body = raw.size() - 2U;
    if (body > 0U) raw[rng.below(static_cast<uint32_t>(body))] ^= static_cast<uint8_t>(1U << rng.below(8));
    const uint16_t crc = ref_crc16_ccitt(raw.data(), body);
    raw[body] = static_cast<uint8_t>(crc & 0xffU);
    raw[body + 1U] = static_cast<uint8_t>(crc >> 8);
    std::vector<uint8_t> wire(raw.size() + 8U);
    wire.resize(ref_cobs_encode(raw.data(), raw.size(), wire.data(), wire.size()));
    return wire;
}

/** An unauthenticated raw frame of `bodyLen` bytes (header plus payload) with a valid CRC. */
inline std::vector<uint8_t> oversized(Random &rng, size_t bodyLen) {
    std::vector<uint8_t> raw = rng.bytes(bodyLen + 2U);
    raw[2] = static_cast<uint8_t>(raw[2] & ~HAUS_HBUS_FLAG_AUTH);
    const uint16_t crc = ref_crc16_ccitt(raw.data(), bodyLen);
    raw[bodyLen] = static_cast<uint8_t>(crc & 0xffU);
    raw[bodyLen + 1U] = static_cast<uint8_t>(crc >> 8);
    std::vector<uint8_t> wire(raw.size() + 8U);
    wire.resize(ref_cobs_encode(raw.data(), raw.size(), wire.data(), wire.size()));
    return wire;
}

inline void frameCase(Random &rng) {
    const haus_hbus_frame_t f = randomFrame(rng);
    const Context tx = context(rng);
    const size_t cap = rng.chance(3) ? rng.below(HAUS_HBUS_MAX_ENCODED + 4U) : HAUS_HBUS_MAX_ENCODED;
    std::vector<uint8_t> pa(HAUS_HBUS_MAX_ENCODED + 12U);
    rng.fill(pa.data(), pa.size());
    std::vector<uint8_t> pc = pa;
    std::vector<uint8_t> pr = pa;
    const size_t na = haus_hbus_pack_auth(&f, tx.keyData(), tx.domain, tx.host, tx.cp, pa.data(), cap);
    const size_t nr = ref_hbus_pack_auth(&f, tx.keyData(), tx.domain, tx.host, tx.cp, pr.data(), cap);
    const hbus::Session ts = tx.session();
    const size_t nc = hbus::pack(f, tx.present ? &ts : nullptr, std::span<uint8_t>{pc}.first(cap));
    check(na == nr && na == nc && pa == pr && pa == pc, "pack");
    if (!tx.present) {
        std::vector<uint8_t> pp(pa.size());
        check(haus_hbus_pack(&f, pp.data(), cap) == na && std::equal(pp.begin(), pp.begin() + static_cast<std::ptrdiff_t>(na), pa.begin()),
              "pack without a session");
    }

    std::vector<uint8_t> wire(pa.begin(), pa.begin() + static_cast<std::ptrdiff_t>(na));
    switch (rng.below(7)) {
    case 0: if (!wire.empty()) wire[rng.below(static_cast<uint32_t>(wire.size()))] ^= 0x01U; break;
    case 1: wire.resize(rng.below(static_cast<uint32_t>(wire.size() + 1U))); break;
    case 2: {
        std::vector<uint8_t> raw(HAUS_HBUS_MAX_RAW);
        raw.resize(ref_cobs_decode(wire.data(), wire.size(), raw.data(), raw.size()));
        wire = reseal(rng, raw);
        break;
    }
    case 3: wire = oversized(rng, HAUS_HBUS_HEADER_BYTES + 250U + rng.below(23)); break;
    case 4: wire = rng.bytes(rng.below(40)); break;
    default: break;
    }
    const Context rx = receiver(rng, tx);
    haus_hbus_frame_t before{};
    rng.fill(reinterpret_cast<uint8_t *>(&before), sizeof before);
    before.authenticated = false;
    haus_hbus_frame_t ua = before;
    haus_hbus_frame_t uc = before;
    haus_hbus_frame_t ur = before;
    const bool ra = haus_hbus_unpack_auth(wire.data(), wire.size(), rx.keyData(), rx.domain, rx.host, rx.cp, &ua);
    const bool rr = ref_hbus_unpack_auth(wire.data(), wire.size(), rx.keyData(), rx.domain, rx.host, rx.cp, &ur);
    const hbus::Session rs = rx.session();
    const bool rc = hbus::unpack(wire, rx.present ? &rs : nullptr, uc);
    check(ra == rc && std::memcmp(&ua, &uc, sizeof ua) == 0, "unpack: C ABI and C++ agree");
    if (rr && ur.payload_len > HAUS_HBUS_MAX_PAYLOAD) {
        // The C11 code accepted this and wrote past the payload; the port refuses it untouched.
        check(!ra && std::memcmp(&ua, &before, sizeof ua) == 0, "oversized payload refused");
        ++gOversizeRefused;
    } else {
        check(ra == rr && std::memcmp(&ua, &ur, sizeof ua) == 0, "unpack matches the C11 code");
    }
    if (!ra) check(std::memcmp(&ua, &before, sizeof ua) == 0, "a refused frame leaves the output alone");
    gOps += 2U;
}

inline void framesPart(uint64_t seed) {
    gPart = "frames";
    Random rng{seed * 0xd1b54a32d192ed03ULL + 11U};
    for (gStep = 0; gStep < 400; ++gStep) {
        crcCobsCase(rng);
        if (gStep % 4 == 0) keyCase(rng);
        frameCase(rng);
    }
}

} // namespace hbustest
