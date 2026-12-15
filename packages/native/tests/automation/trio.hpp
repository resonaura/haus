/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The three engines of the rule-engine differential test (C ABI build, C11 oracle, host
 * profile) with their worlds, started on one clock and compared after every operation.
 */

#pragma once

#include "compare.hpp"

namespace autotest {

// Central Europe 2026: UTC+1, UTC+2 from 2026-03-29 01:00 UTC to 2026-10-25 01:00 UTC.
inline constexpr haus_tz_rule_t kZone{60, 120, true, 1774746000, 1792890000};

inline uint64_t gCommands = 0U;

class Trio {
  public:
    World abi{Impl::Abi};
    World ref{Impl::Ref};
    World host{Impl::Host};
    bool oracle = true; // false: the C11 engine runs but is not compared (queued mode)

    /** `utc` 0 leaves wall time untrusted. */
    Trio(haus_auto_engine_t &a, haus_auto_engine_t &r, autom::Host &h, uint64_t mono, int64_t utc) {
        abi.c = &a;
        ref.c = &r;
        host.host = &h;
        for (World *w : worlds()) {
            haus_clock_init(&w->clock, mono, &kZone);
            if (utc != 0) haus_clock_sync_wall(&w->clock, utc);
        }
        check(haus_auto_init(abi.c, &abi.clock, &abi.diag, ports(abi)) &&
                  ref_auto_init(ref.c, &ref.clock, &ref.diag, ports(ref)) &&
                  autom::init(h, &host.clock, &host.diag, ports(host)),
              "init");
    }
    Trio(const Trio &) = delete;
    Trio &operator=(const Trio &) = delete;

    std::array<World *, 3> worlds() { return {&abi, &ref, &host}; }

    /** Runs `op` on each world in turn; the results must agree. Returns that result. */
    template <typename Op> auto each(const char *what, Op op) {
        const auto a = op(abi);
        const auto r = op(ref);
        if ((oracle && r != a) || op(host) != a) fail(what);
        return a;
    }

    void advance(uint64_t ms) {
        for (World *w : worlds()) haus_clock_advance_mono(&w->clock, w->clock.mono_ms + ms);
    }

    void compare() {
        if (oracle) sameWorld(abi, ref);
        sameWorld(abi, host);
        gCommands += abi.calls.size();
        for (World *w : worlds()) w->calls.clear();
    }

  private:
    static haus_auto_ports_t ports(World &w) { return {&w, readState, dispatch}; }
};

} // namespace autotest
