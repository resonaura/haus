/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Shared helpers of the bounded-resource differential test. */

#pragma once

#include <cstdint>
#include <cstdio>
#include <cstdlib>

namespace pooltest {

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
};

inline uint64_t gSeed = 0;
inline const char *gPart = "";
inline int gStep = 0;

[[noreturn]] inline void fail(const char *what) {
    std::fprintf(stderr, "pool differential FAILED: %s seed=%llu step=%d %s\n", gPart,
                 static_cast<unsigned long long>(gSeed), gStep, what);
    std::exit(1);
}

inline void check(bool ok, const char *what) {
    if (!ok) fail(what);
}

inline uint64_t gOps = 0;

} // namespace pooltest
