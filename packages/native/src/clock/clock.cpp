/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the clock (haus/clock.h) over the constexpr C++23 code in haus/clock.hpp. */

#include "haus/clock.hpp"

namespace clk = haus::clock;

namespace {

constexpr bool date(clk::Utc utc, std::uint32_t yyyymmdd, std::uint8_t weekday, std::uint8_t hour,
                    std::uint8_t minute, std::uint8_t second, const haus_tz_rule_t *tz = nullptr) {
    const auto t = clk::toLocal(utc, tz);
    return t.yyyymmdd == yyyymmdd && t.weekday == weekday && t.hour == hour && t.minute == minute &&
           t.second == second;
}

// Central Europe 2026: UTC+1, UTC+2 from 2026-03-29 01:00 UTC to 2026-10-25 01:00 UTC.
constexpr haus_tz_rule_t kBerlin{60, 120, true, 1774746000, 1792890000};

static_assert(date(0, 19700101U, 4, 0, 0, 0), "epoch is a Thursday");
static_assert(date(-1, 19691231U, 3, 23, 59, 59), "floor division before the epoch");
static_assert(date(951782400, 20000229U, 2, 0, 0, 0), "leap day of a century leap year");
static_assert(date(HAUS_MIN_TRUSTED_UTC_S, 20260101U, 4, 0, 0, 0));
static_assert(date(1774746000 - 1, 20260329U, 0, 1, 59, 59, &kBerlin), "last second of winter time");
static_assert(date(1774746000, 20260329U, 0, 3, 0, 0, &kBerlin), "clocks jump to 03:00");
static_assert(clk::springGap(&kBerlin, 20260329U, 120) && clk::springGap(&kBerlin, 20260329U, 179));
static_assert(!clk::springGap(&kBerlin, 20260329U, 180) && !clk::springGap(&kBerlin, 20260329U, 119));
static_assert(!clk::springGap(&kBerlin, 20260330U, 150), "the gap exists on the transition day only");
static_assert(!clk::tzValid(haus_tz_rule_t{900, 0, false, 0, 0}), "offsets stop at UTC+14");
static_assert([] {
    haus_clock_t c{};
    clk::init(c, 1000, &kBerlin);
    const bool untrusted = !clk::wallUtc(c) && !clk::sync(c, HAUS_MIN_TRUSTED_UTC_S - 1);
    clk::sync(c, HAUS_MIN_TRUSTED_UTC_S);
    clk::advance(c, 1000 + 2500);
    const bool tracks = clk::wallUtc(c) == HAUS_MIN_TRUSTED_UTC_S + 2;
    clk::advance(c, 1000 + HAUS_DEFAULT_NTP_MAX_AGE_MS + 1);
    return untrusted && tracks && !clk::wallTrusted(c) && !clk::advance(c, 999);
}(), "wall time is trusted only between a plausible sync and its maximum age");

} // namespace

extern "C" bool haus_tz_valid(const haus_tz_rule_t *tz) { return tz != nullptr && clk::tzValid(*tz); }

extern "C" void haus_clock_init(haus_clock_t *c, uint64_t initial_mono_ms, const haus_tz_rule_t *tz) {
    if (c != nullptr) clk::init(*c, initial_mono_ms, tz);
}

extern "C" bool haus_clock_advance_mono(haus_clock_t *c, uint64_t next_mono_ms) {
    return c != nullptr && clk::advance(*c, next_mono_ms);
}

extern "C" bool haus_clock_sync_wall(haus_clock_t *c, int64_t utc_s) {
    return c != nullptr && clk::sync(*c, utc_s);
}

extern "C" void haus_clock_mark_ntp_lost(haus_clock_t *c) {
    if (c != nullptr) c->ntp_lost = true;
}

extern "C" bool haus_clock_wall_trusted(const haus_clock_t *c) {
    return c != nullptr && clk::wallTrusted(*c);
}

extern "C" bool haus_clock_wall_utc(const haus_clock_t *c, int64_t *out_utc_s) {
    if (c == nullptr || out_utc_s == nullptr) return false;
    const auto utc = clk::wallUtc(*c);
    if (utc) *out_utc_s = *utc;
    return utc.has_value();
}

extern "C" bool haus_tz_is_dst_at(const haus_tz_rule_t *tz, int64_t utc_s) {
    return clk::isDstAt(tz, utc_s);
}

extern "C" void haus_utc_to_local(int64_t utc_s, const haus_tz_rule_t *tz, haus_local_time_t *out) {
    if (out != nullptr) *out = clk::toLocal(utc_s, tz);
}

extern "C" bool haus_clock_local_time(const haus_clock_t *c, haus_local_time_t *out) {
    if (c == nullptr || out == nullptr) return false;
    const auto local = clk::localTime(*c);
    if (local) *out = *local;
    return local.has_value();
}

extern "C" bool haus_schedule_time_valid(uint8_t hour, uint8_t minute, uint8_t weekdays_mask) {
    return clk::scheduleValid(hour, minute, weekdays_mask);
}

extern "C" bool haus_is_dst_spring_gap(const haus_tz_rule_t *tz, uint32_t yyyymmdd, uint16_t target_min) {
    return clk::springGap(tz, yyyymmdd, target_min);
}
