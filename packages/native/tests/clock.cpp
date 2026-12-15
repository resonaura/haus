/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the C++23 clock against the C11 header code it replaced
 * (tests/reference/clock.c, linked under ref_* names): civil dates over ±3,000 years, time
 * zones and DST windows (valid and invalid), spring-forward gaps around real transitions,
 * schedule validation, and random clock histories (sync, drift past the maximum age, loss).
 */

#include "haus/clock.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>

extern "C" {
bool ref_tz_valid(const haus_tz_rule_t *tz);
void ref_clock_init(haus_clock_t *clk, uint64_t initial_mono_ms, const haus_tz_rule_t *tz);
bool ref_clock_advance_mono(haus_clock_t *clk, uint64_t next_mono_ms);
bool ref_clock_sync_wall(haus_clock_t *clk, int64_t utc_s);
void ref_clock_mark_ntp_lost(haus_clock_t *clk);
bool ref_clock_wall_trusted(const haus_clock_t *clk);
bool ref_clock_wall_utc(const haus_clock_t *clk, int64_t *out_utc_s);
bool ref_tz_is_dst_at(const haus_tz_rule_t *tz, int64_t utc_s);
void ref_utc_to_local(int64_t utc_s, const haus_tz_rule_t *tz, haus_local_time_t *out);
bool ref_clock_local_time(const haus_clock_t *clk, haus_local_time_t *out);
bool ref_schedule_time_valid(uint8_t hour, uint8_t minute, uint8_t weekdays_mask);
bool ref_is_dst_spring_gap(const haus_tz_rule_t *tz, uint32_t yyyymmdd, uint16_t target_min);
}

namespace {

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
    int64_t between(int64_t lo, int64_t hi) {
        return lo + static_cast<int64_t>(next() % static_cast<uint64_t>(hi - lo + 1));
    }
};

[[noreturn]] void fail(uint64_t seed, int step, const char *what) {
    std::fprintf(stderr, "clock differential FAILED: seed=%llu step=%d %s\n",
                 static_cast<unsigned long long>(seed), step, what);
    std::exit(1);
}

bool sameLocal(const haus_local_time_t &a, const haus_local_time_t &b) {
    return a.year == b.year && a.month == b.month && a.day == b.day && a.weekday == b.weekday &&
           a.hour == b.hour && a.minute == b.minute && a.second == b.second && a.is_dst == b.is_dst &&
           a.offset_min == b.offset_min && a.yyyymmdd == b.yyyymmdd;
}

bool sameTz(const haus_tz_rule_t &a, const haus_tz_rule_t &b) {
    return a.std_offset_min == b.std_offset_min && a.dst_offset_min == b.dst_offset_min &&
           a.dst_enabled == b.dst_enabled && a.dst_start_utc_s == b.dst_start_utc_s &&
           a.dst_end_utc_s == b.dst_end_utc_s;
}

bool sameClock(const haus_clock_t &a, const haus_clock_t &b) {
    return a.mono_ms == b.mono_ms && a.wall_base_utc_s == b.wall_base_utc_s &&
           a.wall_sync_mono_ms == b.wall_sync_mono_ms && a.ntp_max_age_ms == b.ntp_max_age_ms &&
           a.wall_synced == b.wall_synced && a.ntp_lost == b.ntp_lost && sameTz(a.tz, b.tz);
}

/** A zone with plausible offsets, sometimes out of range or with an inverted DST window. */
haus_tz_rule_t randomZone(Random &rng) {
    haus_tz_rule_t tz{};
    const auto offset = [&] {
        return static_cast<int16_t>(rng.below(10) == 0 ? rng.between(-1000, 1000) : rng.between(-48, 56) * 15);
    };
    tz.std_offset_min = offset();
    tz.dst_offset_min = rng.below(2) == 0 ? static_cast<int16_t>(tz.std_offset_min + 60) : offset();
    tz.dst_enabled = rng.below(4) != 0;
    tz.dst_start_utc_s = rng.between(HAUS_MIN_TRUSTED_UTC_S, HAUS_MAX_TRUSTED_UTC_S);
    tz.dst_end_utc_s = tz.dst_start_utc_s + rng.between(-86400, 240 * 86400);
    return tz;
}

void civil(uint64_t seed) {
    Random rng{seed | 1U};
    for (int step = 0; step < 4000; ++step) {
        const haus_tz_rule_t tz = randomZone(rng);
        const haus_tz_rule_t *zone = rng.below(8) == 0 ? nullptr : &tz;
        int64_t utc = rng.below(2) == 0 ? rng.between(-100000000000LL, 100000000000LL)
                                        : rng.between(HAUS_MIN_TRUSTED_UTC_S, HAUS_MAX_TRUSTED_UTC_S);
        if (zone != nullptr && rng.below(3) == 0) utc = tz.dst_start_utc_s + rng.between(-7200, 7200);
        haus_local_time_t a{};
        haus_local_time_t b{};
        haus_utc_to_local(utc, zone, &a);
        ref_utc_to_local(utc, zone, &b);
        if (!sameLocal(a, b)) fail(seed, step, "civil time");
        if (haus_tz_is_dst_at(zone, utc) != ref_tz_is_dst_at(zone, utc)) fail(seed, step, "dst at");
        if (haus_tz_valid(zone) != (zone != nullptr && ref_tz_valid(zone))) fail(seed, step, "tz valid");
        // Spring gaps on the transition day (and a neighbour) over the whole day.
        haus_local_time_t at{};
        ref_utc_to_local(tz.dst_start_utc_s, &tz, &at);
        const uint32_t day = rng.below(4) == 0 ? at.yyyymmdd + 1U : at.yyyymmdd;
        for (uint16_t minute = 0; minute < 1500; minute = static_cast<uint16_t>(minute + 1 + rng.below(9)))
            if (haus_is_dst_spring_gap(zone, day, minute) != ref_is_dst_spring_gap(zone, day, minute))
                fail(seed, step, "spring gap");
    }
}

void history(uint64_t seed) {
    Random rng{seed | 1U};
    haus_tz_rule_t tz = randomZone(rng);
    const haus_tz_rule_t *zone = rng.below(5) == 0 ? nullptr : &tz;
    haus_clock_t a{};
    haus_clock_t b{};
    const uint64_t start = rng.below(1000000);
    haus_clock_init(&a, start, zone);
    ref_clock_init(&b, start, zone);
    uint64_t mono = start;
    for (int step = 0; step < 3000; ++step) {
        switch (rng.below(6)) {
        case 0:
        case 1: {
            const uint64_t gap = rng.below(5) == 0 ? rng.next() % (2 * HAUS_DEFAULT_NTP_MAX_AGE_MS) : rng.below(120000);
            const uint64_t next = rng.below(10) == 0 ? mono - rng.below(1000) : mono + gap;
            if (haus_clock_advance_mono(&a, next) != ref_clock_advance_mono(&b, next)) fail(seed, step, "advance");
            mono = b.mono_ms;
            break;
        }
        case 2: {
            const int64_t utc = rng.below(4) == 0 ? rng.between(0, 5000000000LL)
                                                  : rng.between(HAUS_MIN_TRUSTED_UTC_S, HAUS_MAX_TRUSTED_UTC_S);
            if (haus_clock_sync_wall(&a, utc) != ref_clock_sync_wall(&b, utc)) fail(seed, step, "sync");
            break;
        }
        case 3:
            if (rng.below(4) == 0) {
                haus_clock_mark_ntp_lost(&a);
                ref_clock_mark_ntp_lost(&b);
            }
            break;
        default: {
            int64_t utcA = 7;
            int64_t utcB = 7;
            haus_local_time_t localA{};
            haus_local_time_t localB{};
            const bool okA = haus_clock_wall_utc(&a, &utcA);
            if (okA != ref_clock_wall_utc(&b, &utcB) || utcA != utcB) fail(seed, step, "wall utc");
            const bool localOk = haus_clock_local_time(&a, &localA);
            if (localOk != ref_clock_local_time(&b, &localB) || (localOk && !sameLocal(localA, localB)))
                fail(seed, step, "local time");
            if (haus_clock_wall_trusted(&a) != ref_clock_wall_trusted(&b)) fail(seed, step, "trusted");
        }
        }
        if (!sameClock(a, b)) fail(seed, step, "clock state");
    }
}

/** Exact edges, each with the required answer, on both implementations. */
void boundaries() {
    const auto both = [](const char *what, bool port, bool oracle, bool expected) {
        if (port != expected || oracle != expected) {
            std::fprintf(stderr, "boundary %s: port=%d oracle=%d expected=%d\n", what, port, oracle, expected);
            fail(0, -2, "boundary");
        }
    };
    const haus_tz_rule_t tz{60, 120, true, 1774746000, 1792890000};
    both("dst start-1", haus_tz_is_dst_at(&tz, tz.dst_start_utc_s - 1), ref_tz_is_dst_at(&tz, tz.dst_start_utc_s - 1), false);
    both("dst start", haus_tz_is_dst_at(&tz, tz.dst_start_utc_s), ref_tz_is_dst_at(&tz, tz.dst_start_utc_s), true);
    both("dst end-1", haus_tz_is_dst_at(&tz, tz.dst_end_utc_s - 1), ref_tz_is_dst_at(&tz, tz.dst_end_utc_s - 1), true);
    both("dst end", haus_tz_is_dst_at(&tz, tz.dst_end_utc_s), ref_tz_is_dst_at(&tz, tz.dst_end_utc_s), false);
    const haus_tz_rule_t edge{840, -720, false, 0, 0};
    const haus_tz_rule_t over{841, 0, false, 0, 0};
    both("offset +14h", haus_tz_valid(&edge), ref_tz_valid(&edge), true);
    both("offset over +14h", haus_tz_valid(&over), ref_tz_valid(&over), false);
    const int64_t walls[] = {HAUS_MIN_TRUSTED_UTC_S - 1, HAUS_MIN_TRUSTED_UTC_S, HAUS_MAX_TRUSTED_UTC_S,
                             HAUS_MAX_TRUSTED_UTC_S + 1};
    const bool accepted[] = {false, true, true, false};
    for (int i = 0; i < 4; ++i) {
        haus_clock_t a{};
        haus_clock_t b{};
        haus_clock_init(&a, 0, &tz);
        ref_clock_init(&b, 0, &tz);
        both("sync window", haus_clock_sync_wall(&a, walls[i]), ref_clock_sync_wall(&b, walls[i]), accepted[i]);
    }
    for (uint64_t extra = 0; extra < 2; ++extra) {
        haus_clock_t a{};
        haus_clock_t b{};
        haus_clock_init(&a, 5000, &tz);
        ref_clock_init(&b, 5000, &tz);
        haus_clock_sync_wall(&a, HAUS_MIN_TRUSTED_UTC_S);
        ref_clock_sync_wall(&b, HAUS_MIN_TRUSTED_UTC_S);
        const uint64_t at = 5000 + HAUS_DEFAULT_NTP_MAX_AGE_MS + extra;
        haus_clock_advance_mono(&a, at);
        ref_clock_advance_mono(&b, at);
        both("sync age", haus_clock_wall_trusted(&a), ref_clock_wall_trusted(&b), extra == 0);
        if (!sameClock(a, b)) fail(0, -2, "boundary clock state");
    }
}

} // namespace

int main() {
    boundaries();
    for (unsigned hour = 0; hour < 30; ++hour)
        for (unsigned minute = 0; minute < 70; ++minute)
            for (unsigned mask = 0; mask < 256; ++mask) {
                const auto h = static_cast<uint8_t>(hour);
                const auto m = static_cast<uint8_t>(minute);
                const auto w = static_cast<uint8_t>(mask);
                if (haus_schedule_time_valid(h, m, w) != ref_schedule_time_valid(h, m, w))
                    fail(0, static_cast<int>(mask), "schedule validity");
            }
    if (haus_clock_wall_utc(nullptr, nullptr) || haus_clock_local_time(nullptr, nullptr) ||
        haus_is_dst_spring_gap(nullptr, 20260329U, 150))
        fail(0, -1, "null handling");
    for (uint64_t seed = 1; seed <= 200; ++seed) {
        civil(seed * 0xA24BAED4963EE407ULL);
        history(seed * 0x9FB21C651E98DF25ULL);
    }
    std::printf("clock differential passed: 800000 civil times and zones, 600000 clock events, "
                "537600 schedules, C++23 == C11\n");
    return 0;
}
