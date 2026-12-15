/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The seeded generator of the net differential tests (xorshift64*). */

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <string_view>

namespace nettest {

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
    char byte() { return static_cast<char>(next() >> 56U); }
    char letter() { return static_cast<char>('a' + below(26)); }
    template <size_t N> std::string_view pick(const std::array<std::string_view, N> &pool) { return pool[below(N)]; }
};

} // namespace nettest
