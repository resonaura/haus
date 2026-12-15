/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * mDNS response generator of the mDNS differential test: well-formed records of every kind the
 * parser reads, names shared through compression pointers, and the faults a hostile sender can
 * put in: pointer loops and chains, pointers past the packet or forward, reserved label types,
 * label overruns, names that end without a root label, wrong record lengths, wrong counts,
 * flipped bytes and truncation.
 */

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <string_view>
#include <vector>

namespace mdnstest {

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

class Generator {
  public:
    explicit Generator(Random &rng) : rng_(rng) {}

    std::vector<uint8_t> packet() {
        b_.clear();
        names_.clear();
        tails_.clear();
        const uint32_t questions = rng_.chance(3) ? rng_.below(3) : 0U;
        const uint32_t records = rng_.chance(10) ? rng_.below(70) : 1U + rng_.below(10);
        uint32_t counts[3] = {records, 0U, 0U};
        if (rng_.chance(3)) {
            counts[1] = rng_.below(counts[0] + 1U);
            counts[0] -= counts[1];
            counts[2] = rng_.below(counts[0] + 1U);
            counts[0] -= counts[2];
        }
        for (int i = 0; i < 4; ++i) u8(rng_.byte());
        u16(questions);
        for (const uint32_t c : counts) u16(rng_.chance(15) ? rng_.below(0x10000U) : c);
        for (uint32_t q = 0; q < questions; ++q) {
            name();
            u16(HAUS_DNS_TYPE_PTR);
            u16(HAUS_DNS_CLASS_IN);
        }
        const uint32_t written = rng_.chance(8) ? rng_.below(records + 3U) : records;
        for (uint32_t r = 0; r < written; ++r) record();
        finish();
        corrupt();
        return b_;
    }

  private:
    void u8(uint32_t v) { b_.push_back(static_cast<uint8_t>(v)); }
    void u16(uint32_t v) {
        u8(v >> 8U);
        u8(v & 0xFFU);
    }
    void pointer(size_t target) { u16(0xC000U | static_cast<uint32_t>(target & 0x3FFFU)); }

    void label() {
        static constexpr std::array<std::string_view, 9> pool = {"_hap", "_tcp", "local", "Lamp", "_matterc", "_udp",
                                                                 "LOCAL", "a", "x.y"};
        if (rng_.chance(4)) {
            const uint32_t len = rng_.chance(10) ? rng_.below(64) : 1U + rng_.below(12);
            u8(len);
            for (uint32_t i = 0; i < len; ++i) u8(rng_.chance(3) ? rng_.byte() : 'a' + rng_.below(26));
            return;
        }
        const std::string_view s = pool[rng_.below(pool.size())];
        u8(static_cast<uint32_t>(s.size()));
        for (const char c : s) u8(static_cast<unsigned char>(c));
    }

    /** A name: labels, then a root label, a pointer to an earlier name, or a fault. */
    void name() {
        const size_t start = b_.size();
        const uint32_t labels = rng_.chance(5) ? 0U : 1U + rng_.below(3);
        for (uint32_t i = 0; i < labels; ++i) label();
        // One name in ten carries a fault; the rest end in a root label or point to an earlier name.
        switch (rng_.chance(10) ? rng_.below(7) : 7U + rng_.below(13)) {
        case 0: pointer(start); break;                                   // a loop
        case 1: pointer(b_.size() + 2U + rng_.below(8)); break;          // forward
        case 2: pointer(0x3000U + rng_.below(0x1000)); break;            // past the packet
        case 3: u8(0x40U | rng_.below(0x40)); break;                     // reserved
        case 4: u8(0x80U | rng_.below(0x40)); break;                     // reserved
        case 5: u8(20U + rng_.below(40)); break;                         // overruns unless more follows
        case 6:                                                          // ends without a root label
            tails_.push_back(b_.size());
            pointer(0U);
            break;
        case 7:
        case 8:
        case 9:
        case 10:
            if (!names_.empty()) {
                pointer(names_[rng_.below(static_cast<uint32_t>(names_.size()))]);
                break;
            }
            [[fallthrough]];
        default: u8(0U); break;
        }
        names_.push_back(start);
    }

    void txt() {
        const uint32_t items = rng_.below(12);
        for (uint32_t i = 0; i < items; ++i) {
            static constexpr std::array<std::string_view, 8> pool = {"ci=17", "CI=5",       "sf=1", "", "=x",
                                                                     "flag",  "DT=322", "id=AA:BB:CC:DD:EE:FF"};
            if (rng_.chance(3)) {
                const std::string_view s = pool[rng_.below(pool.size())];
                u8(static_cast<uint32_t>(s.size()));
                for (const char c : s) u8(static_cast<unsigned char>(c));
                continue;
            }
            // Long keys and values cross the 23 and 63 byte limits; '=' and NUL anywhere.
            const uint32_t len = rng_.chance(4) ? rng_.below(256) : rng_.below(40);
            u8(len);
            for (uint32_t k = 0; k < len; ++k) {
                const uint32_t pick = rng_.below(20);
                u8(pick == 0 ? '=' : pick == 1 ? 0U : pick == 2 ? rng_.byte() : 'a' + rng_.below(26));
            }
        }
        if (rng_.chance(10)) u8(30U); // an item longer than the rest of the record
    }

    void record() {
        name();
        static constexpr std::array<uint32_t, 8> types = {HAUS_DNS_TYPE_PTR, HAUS_DNS_TYPE_SRV, HAUS_DNS_TYPE_TXT,
                                                          HAUS_DNS_TYPE_A,   HAUS_DNS_TYPE_AAAA, HAUS_DNS_TYPE_A,
                                                          HAUS_DNS_TYPE_AAAA, 0x0BU};
        const uint32_t type = rng_.chance(12) ? rng_.below(0x10000U) : types[rng_.below(types.size())];
        u16(type);
        u16(rng_.chance(4) ? 0x8001U : HAUS_DNS_CLASS_IN);
        u16(0U);
        u16(rng_.chance(5) ? 0U : 120U);
        const size_t lengthAt = b_.size();
        u16(0U);
        const size_t start = b_.size();
        switch (type) {
        case HAUS_DNS_TYPE_PTR: name(); break;
        case HAUS_DNS_TYPE_SRV:
            if (rng_.chance(10)) {
                for (uint32_t i = rng_.below(6); i > 0; --i) u8(rng_.byte());
                break;
            }
            u16(rng_.below(3));
            u16(rng_.below(3));
            u16(rng_.chance(5) ? 0U : rng_.chance(2) ? 5540U : rng_.below(0x10000U));
            name();
            break;
        case HAUS_DNS_TYPE_TXT: txt(); break;
        case HAUS_DNS_TYPE_A:
            for (uint32_t i = rng_.chance(10) ? 3U + rng_.below(3) : 4U; i > 0; --i) u8(rng_.byte());
            break;
        case HAUS_DNS_TYPE_AAAA: {
            static constexpr std::array<uint8_t, 6> second = {0x80, 0xBF, 0xC0, 0x7F, 0x00, 0x81};
            const uint32_t len = rng_.chance(10) ? 15U + rng_.below(3) : 16U;
            for (uint32_t i = 0; i < len; ++i) {
                uint8_t v = rng_.byte();
                if (i == 0 && !rng_.chance(3)) v = 0xFEU;
                if (i == 1 && !rng_.chance(3)) v = second[rng_.below(second.size())];
                u8(v);
            }
            break;
        }
        default:
            for (uint32_t i = rng_.below(8); i > 0; --i) u8(rng_.byte());
        }
        size_t length = b_.size() - start;
        if (rng_.chance(40)) length = rng_.chance(2) ? length + 1U + rng_.below(20) : rng_.below(static_cast<uint32_t>(length + 1U));
        b_[lengthAt] = static_cast<uint8_t>(length >> 8U);
        b_[lengthAt + 1U] = static_cast<uint8_t>(length & 0xFFU);
    }

    /** Labels without a root label at the very end, for the pointers that wanted one. */
    void finish() {
        if (tails_.empty()) return;
        const size_t tail = b_.size();
        for (uint32_t i = 1U + rng_.below(2); i > 0; --i) label();
        for (const size_t at : tails_) {
            b_[at] = static_cast<uint8_t>(0xC0U | (tail >> 8U));
            b_[at + 1U] = static_cast<uint8_t>(tail & 0xFFU);
        }
    }

    void corrupt() {
        if (rng_.chance(10))
            for (uint32_t i = 1U + rng_.below(3); i > 0 && !b_.empty(); --i)
                b_[rng_.below(static_cast<uint32_t>(b_.size()))] ^= static_cast<uint8_t>(1U << rng_.below(8));
        if (rng_.chance(12) && !b_.empty()) b_.resize(rng_.below(static_cast<uint32_t>(b_.size() + 1U)));
        if (rng_.chance(20))
            for (uint32_t i = rng_.below(8); i > 0; --i) b_.push_back(rng_.byte());
    }

    Random &rng_;
    std::vector<uint8_t> b_;
    std::vector<size_t> names_;
    std::vector<size_t> tails_;
};

} // namespace mdnstest
